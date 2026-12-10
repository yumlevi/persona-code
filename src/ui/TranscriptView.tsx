import { createMemo, For, Show } from "solid-js"
import type { ScrollBoxRenderable, SyntaxStyle } from "@opentui/core"
import type { EffortLevel } from "../commands.ts"
import { formatDuration, phaseColor, type PersonaPalette } from "../theme.ts"
import type { AgentPhase, ChatItem, Mode, Scope, ToolActivity } from "../types.ts"
import {
  createMarkdownBlockRenderer,
  getMarkdownTableOptions,
  sanitizeMarkdown,
  truncateSingleLine,
} from "./MarkdownView.tsx"
import { countPatchStats } from "./diffUtils.ts"

export type TranscriptEntry =
  | { kind: "message"; id: string; item: ChatItem }
  | { kind: "tool"; id: string; item: ChatItem; tool: ToolActivity }
  | { kind: "tool-group"; id: string; items: ChatItem[]; tools: ToolActivity[] }

export interface TranscriptViewProps {
  messages: ChatItem[]
  theme: PersonaPalette
  username: string
  agentName: string
  projectName: string
  projectCwd: string
  gitBranch?: string
  mode: Mode
  scope: Scope
  effort: EffortLevel
  ultra: boolean
  phase: AgentPhase
  orbGlyph: string
  statusNote: string
  showThinking: boolean
  expandTools: boolean
  contentWidth: number
  markdownStyle: SyntaxStyle
  markdownBlockRenderer: ReturnType<typeof createMarkdownBlockRenderer>
  scrollRef?: (el: ScrollBoxRenderable) => void
}

const READ_ONLY_TOOL_NAMES = new Set([
  "read_file",
  "read_many_files",
  "list_dir",
  "grep",
  "glob",
  "git_status",
  "git_diff",
  "bg_list",
  "bg_tail",
  "view_image",
])

function isCollapsibleReadOnlyTool(item: ChatItem): boolean {
  if (item.role !== "tool" || !item.tool) return false
  const tool = item.tool
  const isRO = tool.isReadOnly === true || (tool.isReadOnly === undefined && READ_ONLY_TOOL_NAMES.has(tool.name))
  if (!isRO) return false
  if (tool.status === "error" || tool.status === "denied" || tool.status === "awaiting") return false
  return true
}

/**
 * Group consecutive completed/running read-only tool calls (2+) into a single
 * collapsible `tool-group` entry while preserving individual edits, writes,
 * patches, commands, errors, and non-tool messages as standalone entries.
 */
export function groupTranscriptMessages(messages: ChatItem[]): TranscriptEntry[] {
  const entries: TranscriptEntry[] = []
  let i = 0

  while (i < messages.length) {
    const item = messages[i]!
    if (isCollapsibleReadOnlyTool(item)) {
      const run: ChatItem[] = [item]
      let j = i + 1
      while (j < messages.length && isCollapsibleReadOnlyTool(messages[j]!)) {
        run.push(messages[j]!)
        j++
      }

      if (run.length >= 2) {
        entries.push({
          kind: "tool-group",
          id: `group:${run[0]!.id}:${run[run.length - 1]!.id}`,
          items: run,
          tools: run.map((m) => m.tool!),
        })
      } else {
        entries.push({
          kind: "tool",
          id: item.id,
          item,
          tool: item.tool!,
        })
      }
      i = j
      continue
    }

    if (item.role === "tool" && item.tool) {
      entries.push({
        kind: "tool",
        id: item.id,
        item,
        tool: item.tool,
      })
    } else {
      entries.push({
        kind: "message",
        id: item.id,
        item,
      })
    }
    i++
  }

  return entries
}

function plural(n: number, singular: string, pluralWord: string): string {
  return `${n} ${n === 1 ? singular : pluralWord}`
}

/**
 * Produce a concise Claude-Code-style summary for a grouped sequence of read-only tool calls.
 * Examples:
 * - "Explored 5 files (3 reads, 2 searches)"
 * - "Read 4 files"
 * - "Searched 3 patterns"
 * - "Checked 2 directories"
 * - "Exploring 3 files…" (when any tool is still running/pending)
 */
export function summarizeToolGroup(tools: ToolActivity[]): string {
  if (tools.length === 0) return "Explored 0 items"

  let reads = 0
  let searches = 0
  let dirs = 0
  let gitChecks = 0
  let other = 0
  let active = false

  for (const t of tools) {
    if (t.status === "running" || t.status === "pending") active = true
    switch (t.name) {
      case "read_file":
      case "read_many_files":
      case "view_image":
        reads++
        break
      case "grep":
      case "glob":
        searches++
        break
      case "list_dir":
        dirs++
        break
      case "git_status":
      case "git_diff":
        gitChecks++
        break
      default:
        other++
        break
    }
  }

  const total = tools.length
  const activeBuckets =
    (reads > 0 ? 1 : 0) +
    (searches > 0 ? 1 : 0) +
    (dirs > 0 ? 1 : 0) +
    (gitChecks > 0 ? 1 : 0) +
    (other > 0 ? 1 : 0)

  if (activeBuckets === 1) {
    if (reads > 0) {
      return active ? `Reading ${plural(reads, "file", "files")}…` : `Read ${plural(reads, "file", "files")}`
    }
    if (searches > 0) {
      return active
        ? `Searching ${plural(searches, "pattern", "patterns")}…`
        : `Searched ${plural(searches, "pattern", "patterns")}`
    }
    if (dirs > 0) {
      return active
        ? `Checking ${plural(dirs, "directory", "directories")}…`
        : `Checked ${plural(dirs, "directory", "directories")}`
    }
    if (gitChecks > 0) {
      return active
        ? `Checking ${plural(gitChecks, "git status", "git checks")}…`
        : `Checked ${plural(gitChecks, "git item", "git checks")}`
    }
    return active ? `Exploring ${plural(total, "item", "items")}…` : `Explored ${plural(total, "item", "items")}`
  }

  const parts: string[] = []
  if (reads > 0) parts.push(plural(reads, "read", "reads"))
  if (searches > 0) parts.push(plural(searches, "search", "searches"))
  if (dirs > 0) parts.push(plural(dirs, "dir", "dirs"))
  if (gitChecks > 0) parts.push(`${gitChecks} git`)
  if (other > 0) parts.push(plural(other, "check", "checks"))

  if (active) {
    return `Exploring ${plural(total, "file", "files")}…`
  }
  return `Explored ${plural(total, "file", "files")} (${parts.join(", ")})`
}

function toolVerbAndTarget(tool: ToolActivity): { verb: string; target: string } {
  const raw = (tool.summary || "").trim()
  const defaultVerb = (() => {
    switch (tool.name) {
      case "read_file":
      case "read_many_files":
        return "Read"
      case "edit_file":
        return "Edit"
      case "write_file":
        return "Write"
      case "patch_file":
        return "Patch"
      case "grep":
        return "Search"
      case "glob":
        return "Glob"
      case "list_dir":
        return "List"
      case "exec":
        return "Bash"
      case "powershell_exec":
        return "PowerShell"
      case "git_status":
      case "git_diff":
        return "Git"
      case "run_tests":
        return "Test"
      case "view_image":
        return "Image"
      case "bg_list":
      case "bg_tail":
      case "bg_kill":
        return "Jobs"
      default:
        return tool.name
    }
  })()

  if (!raw) return { verb: defaultVerb, target: "" }

  // If summary already starts with the verb (e.g. "Read src/App.tsx" or "Bash bun test")
  const firstSpace = raw.indexOf(" ")
  if (firstSpace > 0) {
    const head = raw.slice(0, firstSpace)
    const rest = raw.slice(firstSpace + 1).trim()
    if (head.toLowerCase() === defaultVerb.toLowerCase() || head === tool.name) {
      return { verb: defaultVerb, target: rest }
    }
  }

  return { verb: defaultVerb, target: raw }
}

function toolDot(tool: ToolActivity, orbGlyph: string, theme: PersonaPalette): { glyph: string; color: string } {
  switch (tool.status) {
    case "done":
      return { glyph: "⏺", color: theme.ok }
    case "running":
    case "pending":
      return { glyph: orbGlyph || "●", color: theme.prismAmber }
    case "awaiting":
      return { glyph: "?", color: theme.warn }
    case "denied":
      return { glyph: "✕", color: theme.warn }
    case "error":
      return { glyph: "✕", color: theme.bad }
  }
}

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

function formatAssistantMeta(meta?: ChatItem["meta"]): string {
  if (!meta) return ""
  const parts: string[] = []
  if (typeof meta.tokensIn === "number" && meta.tokensIn > 0) {
    parts.push(`${formatTokenCount(meta.tokensIn)} in`)
  }
  if (typeof meta.tokensOut === "number" && meta.tokensOut > 0) {
    parts.push(`${formatTokenCount(meta.tokensOut)} out`)
  }
  if (typeof meta.iterations === "number" && meta.iterations > 1) {
    parts.push(`${meta.iterations} turns`)
  }
  return parts.join(" · ")
}

function getDiffStats(tool: ToolActivity): { added: number; removed: number } | null {
  if (typeof tool.linesAdded === "number" || typeof tool.linesRemoved === "number") {
    const added = tool.linesAdded ?? 0
    const removed = tool.linesRemoved ?? 0
    if (added > 0 || removed > 0) return { added, removed }
  }
  if (tool.diff) {
    const stats = countPatchStats(tool.diff)
    if (stats.added > 0 || stats.removed > 0) return stats
  }
  return null
}

function previewLines(output: string | undefined, maxLines: number, maxWidth: number): string[] {
  if (!output) return []
  const cleaned = output
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
  if (cleaned.length === 0) return []
  return cleaned.slice(0, maxLines).map((l) => truncateSingleLine(l, Math.max(24, maxWidth)))
}

function totalGroupDurationMs(tools: ToolActivity[]): number | undefined {
  let sum = 0
  let hasAny = false
  for (const t of tools) {
    if (typeof t.durationMs === "number") {
      sum += t.durationMs
      hasAny = true
    }
  }
  return hasAny ? sum : undefined
}

function shortenPath(cwd: string, maxChars: number): string {
  if (cwd.length <= maxChars) return cwd
  const home = process.env.HOME || process.env.USERPROFILE || ""
  const withTilde = home && cwd.startsWith(home) ? `~${cwd.slice(home.length)}` : cwd
  if (withTilde.length <= maxChars) return withTilde
  return `…${withTilde.slice(-(maxChars - 1))}`
}

export function TranscriptView(props: TranscriptViewProps) {
  const entries = createMemo(() => groupTranscriptMessages(props.messages))
  const innerWidth = createMemo(() => Math.max(40, props.contentWidth - 4))
  const diffViewMode = createMemo<"split" | "unified">(() => (props.contentWidth >= 116 ? "split" : "unified"))
  const tableOptions = createMemo(() => getMarkdownTableOptions(props.theme, innerWidth()))

  const showLiveActivity = createMemo(() => {
    const activePhase = props.phase === "thinking" || props.phase === "tool" || props.phase === "streaming"
    if (!activePhase) return false
    const last = props.messages[props.messages.length - 1]
    if (last && last.role === "assistant" && last.streaming && last.text.trim().length > 0) {
      return false
    }
    return true
  })

  return (
    <scrollbox
      ref={props.scrollRef}
      flexGrow={1}
      minHeight={0}
      stickyScroll
      stickyStart="bottom"
      scrollY
      paddingLeft={2}
      paddingRight={2}
      paddingTop={1}
      paddingBottom={1}
    >
      <box flexDirection="column" gap={1}>
        <Show when={props.messages.length === 0}>
          <box flexDirection="column" marginTop={1} marginBottom={1}>
            <text fg={props.theme.textSoft} wrapMode="none" truncate>
              <span style={{ fg: props.theme.prismViolet, bold: true }}>◉ Persona Code</span>
              <span style={{ fg: props.theme.textDim }}> v0.2.0 · </span>
              <span style={{ fg: props.theme.textSoft }}>{props.agentName}</span>
            </text>
            <text fg={props.theme.textMuted} wrapMode="none" truncate>
              <span style={{ fg: props.theme.textSoft }}>{props.projectName}</span>
              <span style={{ fg: props.theme.textDim }}> · {shortenPath(props.projectCwd, Math.max(24, innerWidth() - 24))}</span>
              <Show when={props.gitBranch}>
                <span style={{ fg: props.theme.prismCyan }}> ({props.gitBranch})</span>
              </Show>
            </text>
            <text fg={props.theme.textDim} wrapMode="word" marginTop={1}>
              Shift+Tab plan/execute · / commands · @ files · Ctrl+O expand tools · PgUp/PgDn scroll
            </text>
          </box>
        </Show>

        <For each={entries()}>
          {(entry) => {
            if (entry.kind === "tool-group") {
              const isRunning = () => entry.tools.some((t) => t.status === "running" || t.status === "pending")
              const summary = () => summarizeToolGroup(entry.tools)
              const duration = () => totalGroupDurationMs(entry.tools)
              const dotGlyph = () => (isRunning() ? props.orbGlyph || "●" : "⏺")
              const dotColor = () => (isRunning() ? props.theme.prismCyan : props.theme.ok)

              return (
                <box flexDirection="column">
                  <box flexDirection="row" justifyContent="space-between" width="100%">
                    <text fg={props.theme.textMuted} wrapMode="none" truncate flexShrink={1}>
                      <span style={{ fg: dotColor() }}>{dotGlyph()} </span>
                      <span style={{ fg: props.theme.textSoft }}>{summary()}</span>
                      <Show when={!props.expandTools}>
                        <span style={{ fg: props.theme.textDim }}>
                          {innerWidth() >= 86 ? "  Ctrl+O to expand" : "  ^O"}
                        </span>
                      </Show>
                    </text>
                    <Show when={duration() !== undefined}>
                      <text fg={props.theme.textDim} wrapMode="none" flexShrink={0} marginLeft={1}>
                        {formatDuration(duration()!)}
                      </text>
                    </Show>
                  </box>

                  <Show when={props.expandTools}>
                    <box flexDirection="column">
                      <For each={entry.tools}>
                        {(tool) => {
                          const label = toolVerbAndTarget(tool)
                          return (
                            <box flexDirection="row" justifyContent="space-between" width="100%" paddingLeft={2}>
                              <text fg={props.theme.textMuted} wrapMode="none" truncate flexShrink={1}>
                                <span style={{ fg: props.theme.textDim }}>⎿ </span>
                                <span style={{ fg: props.theme.textSoft, bold: true }}>{label.verb}</span>
                                <Show when={label.target.length > 0}>
                                  <span style={{ fg: props.theme.textMuted }}> {truncateSingleLine(label.target, Math.max(20, innerWidth() - 18))}</span>
                                </Show>
                              </text>
                              <Show when={typeof tool.durationMs === "number"}>
                                <text fg={props.theme.textDim} wrapMode="none" flexShrink={0} marginLeft={1}>
                                  {formatDuration(tool.durationMs!)}
                                </text>
                              </Show>
                            </box>
                          )
                        }}
                      </For>
                    </box>
                  </Show>
                </box>
              )
            }

            if (entry.kind === "tool") {
              const tool = entry.tool
              const dot = () => toolDot(tool, props.orbGlyph, props.theme)
              const label = () => toolVerbAndTarget(tool)
              const stats = () => getDiffStats(tool)
              const isRO = tool.isReadOnly === true || (tool.isReadOnly === undefined && READ_ONLY_TOOL_NAMES.has(tool.name))
              const showDiff = () => Boolean(tool.diff && tool.status === "done")
              const isErrorOrDenied = () => tool.status === "error" || tool.status === "denied"
              const outputColor = () => (tool.status === "error" ? props.theme.bad : tool.status === "denied" ? props.theme.warn : props.theme.textDim)
              const outputLines = () => {
                if (showDiff() && !isErrorOrDenied() && !props.expandTools) return []
                if (isErrorOrDenied()) return previewLines(tool.outputPreview, 2, innerWidth() - 6)
                if (isRO) {
                  return props.expandTools ? previewLines(tool.outputPreview, 4, innerWidth() - 6) : []
                }
                return previewLines(tool.outputPreview, props.expandTools ? 6 : 1, innerWidth() - 6)
              }

              return (
                <box flexDirection="column">
                  <box flexDirection="row" justifyContent="space-between" width="100%">
                    <text fg={props.theme.textSoft} wrapMode="none" truncate flexShrink={1}>
                      <span style={{ fg: dot().color }}>{dot().glyph} </span>
                      <span style={{ fg: props.theme.text, bold: true }}>{label().verb}</span>
                      <Show when={label().target.length > 0}>
                        <span style={{ fg: props.theme.textSoft }}> {truncateSingleLine(label().target, Math.max(20, innerWidth() - 22))}</span>
                      </Show>
                    </text>

                    <box flexDirection="row" flexShrink={0} marginLeft={1}>
                      <Show when={stats()}>
                        {(st) => (
                          <text wrapMode="none">
                            <Show when={st().added > 0}>
                              <span style={{ fg: props.theme.diffAddFg }}>+{st().added}</span>
                            </Show>
                            <Show when={st().added > 0 && st().removed > 0}>
                              <span> </span>
                            </Show>
                            <Show when={st().removed > 0}>
                              <span style={{ fg: props.theme.diffRemoveFg }}>-{st().removed}</span>
                            </Show>
                            <Show when={typeof tool.durationMs === "number"}>
                              <span style={{ fg: props.theme.textDim }}>  {formatDuration(tool.durationMs!)}</span>
                            </Show>
                          </text>
                        )}
                      </Show>
                      <Show when={!stats() && typeof tool.durationMs === "number"}>
                        <text fg={props.theme.textDim} wrapMode="none">
                          {formatDuration(tool.durationMs!)}
                        </text>
                      </Show>
                    </box>
                  </box>

                  <Show when={showDiff()}>
                    <box flexDirection="column" paddingLeft={2} marginTop={0}>
                      <diff
                        diff={tool.diff!}
                        view={diffViewMode()}
                        fg={props.theme.textSoft}
                        showLineNumbers={true}
                        wrapMode="char"
                        addedBg={props.theme.diffAddBg}
                        removedBg={props.theme.diffRemoveBg}
                        contextBg={props.theme.diffContextBg}
                        addedContentBg={props.theme.diffAddBg}
                        removedContentBg={props.theme.diffRemoveBg}
                        contextContentBg={props.theme.diffContextBg}
                        addedSignColor={props.theme.diffAddFg}
                        removedSignColor={props.theme.diffRemoveFg}
                        lineNumberFg={props.theme.textDim}
                        lineNumberBg={props.theme.bgCard}
                        addedLineNumberBg={props.theme.diffAddBg}
                        removedLineNumberBg={props.theme.diffRemoveBg}
                      />
                    </box>
                  </Show>

                  <Show when={outputLines().length > 0}>
                    <box flexDirection="column" paddingLeft={2}>
                      <For each={outputLines()}>
                        {(line, idx) => (
                          <text fg={outputColor()} wrapMode="none" truncate>
                            <span style={{ fg: props.theme.textDim }}>{idx() === 0 ? "⎿ " : "  "}</span>
                            {line}
                          </text>
                        )}
                      </For>
                    </box>
                  </Show>
                </box>
              )
            }

            // Regular message entries: user, assistant, system, recall
            const msg = entry.item

            if (msg.role === "user") {
              return (
                <box
                  flexDirection="column"
                  border={["left"]}
                  borderColor={props.theme.prismViolet}
                  backgroundColor={props.theme.bgCard}
                  paddingLeft={1}
                  paddingRight={1}
                >
                  <text fg={props.theme.text} wrapMode="word">
                    <span style={{ fg: props.theme.prismViolet, bold: true }}>❯ </span>
                    {msg.text}
                  </text>
                </box>
              )
            }

            if (msg.role === "assistant") {
              const sanitized = () => sanitizeMarkdown(msg.text)
              const hasProse = () => sanitized().trim().length > 0
              const hasThinking = () => Boolean(msg.thinking && msg.thinking.trim().length > 0)
              const thinkingPreview = () => {
                const raw = (msg.thinking || "").trim()
                if (msg.streaming && raw.length > 800) {
                  return `…${raw.slice(-800)}`
                }
                return raw
              }
              const metaText = () => (!msg.streaming ? formatAssistantMeta(msg.meta) : "")

              return (
                <box flexDirection="column">
                  <Show when={hasProse() || hasThinking() || msg.streaming}>
                    <box flexDirection="row" justifyContent="space-between" width="100%" height={1}>
                      <text fg={props.theme.textMuted} wrapMode="none" truncate flexShrink={1}>
                        <span style={{ fg: msg.streaming ? props.theme.prismCyan : props.theme.accent }}>
                          {msg.streaming ? props.orbGlyph || "◉" : "◉"}{" "}
                        </span>
                        <span style={{ fg: props.theme.textMuted }}>{props.agentName}</span>
                      </text>
                      <Show when={metaText().length > 0}>
                        <text fg={props.theme.textDim} wrapMode="none" flexShrink={0} marginLeft={1}>
                          {metaText()}
                        </text>
                      </Show>
                    </box>
                  </Show>

                  <Show when={hasThinking() && props.showThinking}>
                    <box flexDirection="column" marginBottom={hasProse() ? 1 : 0}>
                      <text fg={props.theme.textDim} wrapMode="none" truncate>
                        ◇ thought
                      </text>
                      <text fg={props.theme.textDim} wrapMode="word">
                        <span style={{ fg: props.theme.textDim, italic: true }}>{thinkingPreview()}</span>
                      </text>
                    </box>
                  </Show>

                  <Show when={hasThinking() && !props.showThinking && msg.streaming && !hasProse()}>
                    <text fg={props.theme.prismCyan} wrapMode="none" truncate>
                      ◇ Thinking…
                    </text>
                  </Show>

                  <Show when={hasProse()}>
                    <markdown
                      content={sanitized()}
                      syntaxStyle={props.markdownStyle}
                      fg={props.theme.textSoft}
                      conceal={true}
                      streaming={Boolean(msg.streaming)}
                      tableOptions={tableOptions()}
                      renderBlock={props.markdownBlockRenderer}
                    />
                  </Show>
                </box>
              )
            }

            // System or recall notes: quiet dim indented note, no box or border
            return (
              <box flexDirection="column" paddingLeft={1}>
                <text fg={props.theme.textMuted} wrapMode="word">
                  <span style={{ fg: props.theme.textDim }}>· </span>
                  {msg.text}
                </text>
              </box>
            )
          }}
        </For>

        <Show when={showLiveActivity()}>
          <box flexDirection="row" width="100%">
            <text fg={phaseColor(props.phase, props.theme)} wrapMode="none" truncate>
              <span>{props.orbGlyph || "◐"} </span>
              <span>{props.statusNote || "Working…"}</span>
            </text>
          </box>
        </Show>
      </box>
    </scrollbox>
  )
}
