import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { testRender } from "@opentui/solid"
import { LocalToolExecutor, isDangerousToolCall, needsApproval } from "../src/tools.ts"
import { gatherProjectContext, generateSessionId, getCachedProjectSummary, ProjectContextTracker } from "../src/context.ts"
import { getAtFileCompletions, getSlashCompletions, normalizeEffortArg } from "../src/commands.ts"
import { compareSemver, currentAssetKey } from "../src/updater.ts"
import { createMarkdownBlockRenderer, createMarkdownSyntaxStyle, getMarkdownTableOptions } from "../src/ui/MarkdownView.tsx"
import { ApprovalOverlay, EffortOverlay, SessionPickerOverlay } from "../src/ui/Overlays.tsx"
import { buildUnifiedDiff, countPatchStats, isValidSingleFileUnifiedDiff } from "../src/ui/diffUtils.ts"
import { groupTranscriptMessages, summarizeToolGroup, TranscriptView } from "../src/ui/TranscriptView.tsx"
import { Composer, formatPastePillLabel, shouldCollapsePaste } from "../src/ui/Composer.tsx"
import { PasteEvent, type TextareaRenderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { parsePlanSentinels } from "../src/theme.ts"
import { LoginView } from "../src/ui/LoginView.tsx"
import { LUMINA_THEME, OLED_THEME } from "../src/theme.ts"
import type { ChatItem } from "../src/types.ts"

describe("LocalToolExecutor", () => {
  let tmpDir: string
  let exec: LocalToolExecutor

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "persona-code-test-"))
    exec = new LocalToolExecutor(tmpDir, "strict")
  })

  afterAll(() => {
    exec.cleanup()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  test("write_file, read_file, edit_file, grep, glob, list_dir", async () => {
    const w = await exec.execute("write_file", {
      path: "hello.ts",
      content: "export const greeting = 'hello world'\nexport const num = 42\n",
    })
    expect(w.success).toBe(true)

    const r = await exec.execute("read_file", { path: "hello.ts", offset: 0, limit: 1 })
    expect(r.content).toBe("export const greeting = 'hello world'")
    expect(r.totalLines).toBe(3)

    const e = await exec.execute("edit_file", {
      path: "hello.ts",
      old_text: "hello world",
      new_text: "hello persona",
    })
    expect(e.success).toBe(true)

    const g = await exec.execute("grep", { pattern: "persona" })
    expect(g.count).toBe(1)

    const gl = await exec.execute("glob", { pattern: "*.ts" })
    expect(gl.files).toEqual(["hello.ts"])

    const ld = await exec.execute("list_dir", {})
    expect(ld.count).toBe(1)
  })

  test("strict scope blocks outside project writes", async () => {
    const outside = path.join(os.tmpdir(), `outside-${Date.now()}.txt`)
    const res = await exec.execute("write_file", { path: outside, content: "nope" })
    expect(String(res.error || "")).toContain("outside project root")
  })

  test("exec foreground and background processes", async () => {
    const fg = await exec.execute("exec", { command: "echo persona-ok" })
    expect(fg.exitCode).toBe(0)
    expect(String(fg.output || "").trim()).toBe("persona-ok")

    const bg = await exec.execute("exec", {
      command: "echo line1 && sleep 2 && echo line2",
      background: true,
    })
    expect(typeof bg.id).toBe("number")

    const list = await exec.execute("bg_list", {})
    expect(Number(list.count)).toBeGreaterThanOrEqual(1)

    const tail = await exec.execute("bg_tail", { id: bg.id, lines: 10 })
    expect(String(tail.output || "")).toContain("line1")

    const killed = await exec.execute("bg_kill", { id: bg.id })
    expect(killed.killed).toBe(true)
  })

  test("approval & dangerous command classification", () => {
    expect(isDangerousToolCall("exec", { command: "rm -rf /tmp/foo" })).toBe(true)
    expect(isDangerousToolCall("exec", { command: "git status" })).toBe(false)
    expect(needsApproval("read_file", { path: "a" }, "ask", new Set())).toBe(false)
    expect(needsApproval("edit_file", { path: "a" }, "ask", new Set())).toBe(true)
    expect(needsApproval("edit_file", { path: "a" }, "auto-edits", new Set())).toBe(false)
    expect(needsApproval("exec", { command: "ls" }, "yolo", new Set())).toBe(false)
  })
})

describe("Context & Plan Sentinels", () => {
  test("gatherProjectContext populates cross-platform fields", () => {
    const pc = gatherProjectContext(process.cwd(), "execute", "strict")
    expect(pc.source).toBe("spore-code")
    expect(pc.localTools).toContain("read_file")
    expect(pc.localTools).toContain("view_image")
    expect(["darwin", "linux", "windows"]).toContain(pc.os)
    expect(generateSessionId("alice", "/tmp/my-app")).toMatch(/^cli:alice@my-app-/)
  })

  test("parsePlanSentinels parses QUESTIONS and markers", () => {
    const q = parsePlanSentinels(
      'QUESTIONS:\n```json\n[{"text":"Runtime?","type":"single","options":["Bun","Node"]}]\n```',
    )
    expect(q.questions?.length).toBe(1)
    expect(q.questions?.[0].options).toEqual(["Bun", "Node"])

    expect(parsePlanSentinels("NO_INTERVIEW_NEEDED: stack already fixed").noInterviewNeeded).toBe(
      "stack already fixed",
    )
    expect(parsePlanSentinels("...\nPLAN_READY").planReady).toBe(true)
  })

  test("ProjectContextTracker sends deltas after seed and full snapshot after compaction", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "persona-ctx-"))
    try {
      const tracker = new ProjectContextTracker()
      const seed = gatherProjectContext(dir, "execute", "strict")
      tracker.seedFromSessionStart("cli:alice@test-1", seed)

      // Unchanged turn with delta support -> empty delta
      const t2 = tracker.nextForTurn({
        sessionId: "cli:alice@test-1",
        cwd: dir,
        mode: "execute",
        scope: "strict",
        supportsDelta: true,
      })
      expect(t2.isFull).toBe(false)
      expect(Object.keys(t2.payload)).toEqual([])

      // Mode switch -> only mode sent in delta
      const t3 = tracker.nextForTurn({
        sessionId: "cli:alice@test-1",
        cwd: dir,
        mode: "plan",
        scope: "strict",
        supportsDelta: true,
      })
      expect(t3.isFull).toBe(false)
      expect(t3.payload).toEqual({ mode: "plan" })

      // After compaction -> full refresh sent with tree/localTools/etc.
      tracker.markFullRefreshNeeded()
      const t4 = tracker.nextForTurn({
        sessionId: "cli:alice@test-1",
        cwd: dir,
        mode: "plan",
        scope: "strict",
        supportsDelta: true,
      })
      expect(t4.isFull).toBe(true)
      expect(t4.payload.cwd).toBe(path.resolve(dir))
      expect(Array.isArray(t4.payload.tree)).toBe(true)
      expect(Array.isArray(t4.payload.localTools)).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test("updater semver comparison & asset key detection", () => {
    expect(compareSemver("0.1.1", "0.1.0")).toBe(1)
    expect(compareSemver("0.1.0", "0.1.0")).toBe(0)
    expect(compareSemver("0.1.0", "0.2.0")).toBe(-1)
    expect(compareSemver("v1.0.0", "0.9.9")).toBe(1)
    expect(currentAssetKey()).toMatch(/^(darwin|linux|win32)-(x64|arm64)$/)
  })

  test("slash command completion & /effort argument parsing", () => {
    expect(getSlashCompletions("hello")).toEqual([])
    expect(getSlashCompletions("/").length).toBeGreaterThan(10)
    expect(getSlashCompletions("/ef")[0]?.insertText).toBe("/effort")
    expect(getSlashCompletions("/ul")[0]?.insertText).toBe("/ultra")
    expect(getSlashCompletions("/effort h").map((c) => c.insertText)).toEqual(["/effort high"])
    expect(getSlashCompletions("/ultra ").map((c) => c.insertText)).toEqual([
      "/ultra on",
      "/ultra off",
      "/ultra status",
    ])
    expect(normalizeEffortArg("med")).toBe("medium")
    expect(normalizeEffortArg("xhigh")).toBe("max")
    expect(normalizeEffortArg("default")).toBe("auto")
    expect(normalizeEffortArg("bogus")).toBe(null)
  })
})

describe("OpenTUI Solid rendering", () => {
  test("LoginView renders Persona Code branding cleanly and fits 68x20", async () => {
    const setup = await testRender(
      () => (
        <LoginView
          theme={LUMINA_THEME}
          initialServerUrl="https://persona.example.com"
          initialUsername="alice"
          onSuccess={() => {}}
          onQuit={() => {}}
        />
      ),
      { width: 68, height: 20 },
    )
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("Persona Code")
    expect(frame).toContain("Server URL")
    expect(frame).toContain("https://persona.example.com")
    expect(frame).toContain("╰")
    expect(frame).toContain("╯")
    setup.renderer.destroy()
  })

  test("Markdown view conceals syntax and EffortOverlay renders all rows without clipping", async () => {
    function Harness() {
      const renderer = useRenderer()
      const style = createMarkdownSyntaxStyle(LUMINA_THEME, renderer)
      const blockRenderer = createMarkdownBlockRenderer(LUMINA_THEME, renderer)
      const tableOpts = getMarkdownTableOptions(LUMINA_THEME, 76)
      return (
        <box flexDirection="column" width="100%" height="100%">
          <markdown
            content={"## Title\n\nCheck **bold** and `code`.\n\n```ts\nconst x = 1\n```"}
            syntaxStyle={style}
            fg={LUMINA_THEME.textSoft}
            conceal={true}
            tableOptions={tableOpts}
            renderBlock={blockRenderer}
          />
          <EffortOverlay
            theme={LUMINA_THEME}
            effort="high"
            ultra={true}
            onSelectEffort={() => {}}
            onToggleUltra={() => {}}
            onClose={() => {}}
          />
        </box>
      )
    }

    const setup = await testRender(() => <Harness />, { width: 80, height: 28 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).not.toContain("**bold**")
    expect(frame).toContain("Check bold and code.")
    expect(frame).toContain("const x = 1")
    expect(frame).toContain("Off")
    expect(frame).toContain("Ultra Mode")
    setup.renderer.destroy()
  })

  test("@file completion, unified diff builder, and tool grouping", () => {
    const files = ["src/App.tsx", "src/ui/Composer.tsx", "src/ui/TranscriptView.tsx", "package.json"]
    const match = getAtFileCompletions("inspect @comp", files)
    expect(match).not.toBeNull()
    expect(match?.items[0]?.path).toBe("src/ui/Composer.tsx")

    const diff = buildUnifiedDiff("src/demo.ts", "const a = 1\nconst b = 2\n", "const a = 1\nconst b = 3\nconst c = 4\n")
    expect(diff.added).toBe(2)
    expect(diff.removed).toBe(1)
    expect(diff.patch).toContain("--- a/src/demo.ts")
    expect(diff.patch).toContain("+++ b/src/demo.ts")
    expect(countPatchStats(diff.patch)).toEqual({ added: 2, removed: 1 })

    const cached = getCachedProjectSummary(process.cwd())
    expect(cached.localTools).toContain("read_file")

    const toolMsgs: ChatItem[] = [
      { id: "t1", role: "tool", text: "", ts: 1, tool: { id: "1", name: "read_file", summary: "Read src/a.ts", status: "done", startedAt: 1, isReadOnly: true, durationMs: 10 } },
      { id: "t2", role: "tool", text: "", ts: 2, tool: { id: "2", name: "grep", summary: "Search /foo/", status: "done", startedAt: 2, isReadOnly: true, durationMs: 12 } },
      { id: "t3", role: "tool", text: "", ts: 3, tool: { id: "3", name: "edit_file", summary: "Edit src/a.ts", status: "done", startedAt: 3, isReadOnly: false, diff: diff.patch, linesAdded: 2, linesRemoved: 1 } },
    ]
    const grouped = groupTranscriptMessages(toolMsgs)
    expect(grouped.map((g) => g.kind)).toEqual(["tool-group", "tool"])
    expect(summarizeToolGroup(grouped[0]!.kind === "tool-group" ? grouped[0]!.tools : [])).toContain("Explored 2 files")
  })

  test("TranscriptView + Composer render cleanly at 80x24 with collapsed tools, diff, and 1-row footer", async () => {
    const diff = buildUnifiedDiff("src/demo.ts", "const a = 1\n", "const a = 2\n")
    const messages: ChatItem[] = [
      { id: "u1", role: "user", text: "Fix the bug in demo.ts", ts: 1 },
      { id: "t1", role: "tool", text: "", ts: 2, tool: { id: "1", name: "read_file", summary: "Read src/demo.ts", status: "done", startedAt: 2, isReadOnly: true, durationMs: 8 } },
      { id: "t2", role: "tool", text: "", ts: 3, tool: { id: "2", name: "grep", summary: "Search /demo/", status: "done", startedAt: 3, isReadOnly: true, durationMs: 11 } },
      { id: "t3", role: "tool", text: "", ts: 4, tool: { id: "3", name: "edit_file", summary: "Edit src/demo.ts", status: "done", startedAt: 4, isReadOnly: false, diff: diff.patch, linesAdded: 1, linesRemoved: 1, durationMs: 15 } },
      { id: "a1", role: "assistant", text: "Updated `a` from `1` to `2`.", ts: 5 },
    ]

    function Harness() {
      const renderer = useRenderer()
      const style = createMarkdownSyntaxStyle(OLED_THEME, renderer)
      const blockRenderer = createMarkdownBlockRenderer(OLED_THEME, renderer)
      return (
        <box flexDirection="column" width="100%" height="100%" backgroundColor={OLED_THEME.bg}>
          <TranscriptView
            messages={messages}
            theme={OLED_THEME}
            username="alice"
            agentName="Persona"
            projectName="persona-code"
            projectCwd="/workspace/persona-code"
            gitBranch="main"
            mode="execute"
            scope="strict"
            effort="high"
            ultra={true}
            phase="idle"
            orbGlyph="◉"
            statusNote="Ready"
            showThinking={false}
            expandTools={false}
            contentWidth={80}
            markdownStyle={style}
            markdownBlockRenderer={blockRenderer}
          />
          <Composer
            theme={OLED_THEME}
            width={80}
            mode="execute"
            effort="high"
            ultra={true}
            scope="strict"
            phase="idle"
            statusNote="Ready"
            projectName="persona-code"
            gitBranch="main"
          />
        </box>
      )
    }

    const setup = await testRender(() => <Harness />, { width: 80, height: 24 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("Explored 2 files")
    expect(frame).toContain("Edit src/demo.ts")
    expect(frame).toContain("+1")
    expect(frame).toContain("EXECUTE")
    expect(frame).toContain("ULTRA")
    setup.renderer.destroy()
  })

  test("ApprovalOverlay keeps action buttons visible at 80x24 with 40-line payload and SessionPicker slices cleanly", async () => {
    const longDetail = Array.from({ length: 40 }, (_, i) => `line ${i + 1}: echo hello world`).join("\n")
    const setup = await testRender(
      () => (
        <box width="100%" height="100%" justifyContent="center" alignItems="center">
          <ApprovalOverlay
            theme={LUMINA_THEME}
            approval={{
              id: "req-1",
              name: "exec",
              summary: "Bash long script",
              detail: longDetail,
              dangerous: true,
              resolve: () => {},
            }}
          />
        </box>
      ),
      { width: 80, height: 24 },
    )
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("Allow once")
    expect(frame).toContain("Deny")
    expect(frame).not.toContain("Always allow")
    setup.renderer.destroy()

    const sessions = Array.from({ length: 18 }, (_, i) => ({
      key: `cli:alice@proj-${i + 1}`,
      project: `proj-${i + 1}`,
      cwd: `/tmp/proj-${i + 1}`,
      messageCount: i + 1,
      active: false,
      created: Date.now() - (i + 5) * 60_000,
      updated: Date.now() - i * 60_000,
    }))
    const setup2 = await testRender(
      () => (
        <box width="100%" height="100%" justifyContent="center" alignItems="center">
          <SessionPickerOverlay
            theme={LUMINA_THEME}
            sessions={sessions}
            currentSessionId="cli:alice@proj-1"
            onNew={() => {}}
            onSelect={() => {}}
            onClose={() => {}}
          />
        </box>
      ),
      { width: 80, height: 24 },
    )
    await setup2.renderOnce()
    const frame2 = setup2.captureCharFrame()
    expect(frame2).toContain("Sessions")
    expect(frame2).toContain("Esc close")
    setup2.renderer.destroy()
  })

  test("isValidSingleFileUnifiedDiff rejects malformed or multi-file patches and accepts valid ones", () => {
    const valid = buildUnifiedDiff("src/foo.ts", "const a = 1\nconst b = 2\n", "const a = 1\nconst b = 3\n").patch
    expect(isValidSingleFileUnifiedDiff(valid)).toBe(true)
    expect(isValidSingleFileUnifiedDiff("@@ -1,2 +1,2 @@\n-foo\n+bar\n")).toBe(false)
    expect(isValidSingleFileUnifiedDiff("--- a/x.ts\n+++ b/x.ts\n@@ -1,5 +1,5 @@\n-a\n+b\n")).toBe(false)
    const multi = `${valid}--- a/bar.ts\n+++ b/bar.ts\n@@ -1,1 +1,1 @@\n-x\n+y\n`
    expect(isValidSingleFileUnifiedDiff(multi)).toBe(false)
  })

  test("Composer collapses large pastes into atomic pills and expands full payload on submit", async () => {
    expect(shouldCollapsePaste("short text")).toBe(false)
    expect(shouldCollapsePaste("a\nb\nc\nd\ne")).toBe(true)
    expect(shouldCollapsePaste("x".repeat(300))).toBe(true)
    expect(formatPastePillLabel(1, "a\nb\nc\nd\ne")).toBe("[Pasted text #1 +5 lines]")
    expect(formatPastePillLabel(2, "x".repeat(350))).toBe("[Pasted text #2 · 350 chars]")

    let submittedFull = ""
    let submittedDisplay: string | undefined
    const setup = await testRender(
      () => (
        <box width="100%" height="100%" flexDirection="column" justifyContent="flex-end">
          <Composer
            theme={LUMINA_THEME}
            width={80}
            mode="execute"
            onSubmit={(full, display) => {
              submittedFull = full
              submittedDisplay = display
            }}
          />
        </box>
      ),
      { width: 80, height: 10 },
    )
    await setup.renderOnce()

    const ta = setup.renderer.currentFocusedRenderable as TextareaRenderable
    expect(ta).toBeTruthy()
    ta.insertText("Explain this: ")

    const bigPayload = Array.from({ length: 12 }, (_, i) => `const line${i + 1} = ${i + 1}`).join("\n")
    ta.ctx._internalKeyInput.emit("paste", new PasteEvent(new TextEncoder().encode(bigPayload)))
    await setup.renderOnce()

    const frame = setup.captureCharFrame()
    expect(frame).toContain("[Pasted text #1 +12 lines]")
    expect(frame).not.toContain("const line12 = 12")

    // Submit expands the full pasted text while keeping the pill in displayText
    ta.submit()
    expect(submittedFull).toBe(`Explain this: ${bigPayload}`)
    expect(submittedDisplay).toBe("Explain this: [Pasted text #1 +12 lines]")

    // Atomic single Backspace deletes the whole pill at once
    ta.deleteCharBackward()
    await setup.renderOnce()
    expect(ta.plainText).toBe("Explain this: ")

    // Small paste stays inline (not collapsed)
    ta.ctx._internalKeyInput.emit("paste", new PasteEvent(new TextEncoder().encode("foo\nbar")))
    await setup.renderOnce()
    expect(ta.plainText).toBe("Explain this: foo\nbar")

    setup.renderer.destroy()
  })
})
