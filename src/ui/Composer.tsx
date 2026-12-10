import {
  defaultTextareaKeyBindings,
  SyntaxStyle,
  type KeyBinding,
  type KeyEvent,
  type PasteEvent,
  type TextareaRenderable,
} from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createEffect, createMemo, For, onCleanup, Show } from "solid-js"
import type { CompletionItem, EffortLevel, FileCompletionItem } from "../commands.ts"
import { ORB_FRAMES, type PersonaPalette } from "../theme.ts"
import type { AgentPhase, Mode, Scope } from "../types.ts"

/** Thresholds for collapsing large pasted payloads into atomic pills (matches Claude Code / Codex). */
export const PASTE_COLLAPSE_LINES = 5
export const PASTE_COLLAPSE_CHARS = 300

interface PastePillData {
  fullText: string
  label: string
  lineCount: number
  charCount: number
}

export function shouldCollapsePaste(text: string): boolean {
  if (!text) return false
  if (text.length >= PASTE_COLLAPSE_CHARS) return true
  const lines = text.split("\n").length
  return lines >= PASTE_COLLAPSE_LINES
}

export function formatPastePillLabel(index: number, text: string): string {
  const lines = text.split("\n").length
  if (lines >= PASTE_COLLAPSE_LINES) {
    return `[Pasted text #${index} +${lines} lines]`
  }
  return `[Pasted text #${index} · ${text.length} chars]`
}

/**
 * Expand any virtual paste extmarks in the textarea back into the full pasted
 * payload while leaving normal typed text untouched. Returns both the expanded
 * payload to send to the agent and the compact display string with pills intact.
 */
export function expandComposerPastedText(
  textarea: TextareaRenderable,
  pasteTypeId: number | null,
): { expanded: string; display: string; pasteCount: number } {
  const plain = textarea.plainText
  if (pasteTypeId === null) {
    return { expanded: plain, display: plain, pasteCount: 0 }
  }
  const marks = textarea.extmarks
    .getAllForTypeId(pasteTypeId)
    .filter((m) => m.data && typeof (m.data as PastePillData).fullText === "string")
    .sort((a, b) => a.start - b.start)

  if (marks.length === 0) {
    return { expanded: plain, display: plain, pasteCount: 0 }
  }

  let out = ""
  let prevIdx = 0
  let pasteCount = 0
  for (const m of marks) {
    const startIdx = textarea.editBuffer.cellOffsetToStringIndex(m.start)
    const endIdx = textarea.editBuffer.cellOffsetToStringIndex(m.end)
    if (startIdx < prevIdx || endIdx < startIdx || endIdx > plain.length) continue
    out += plain.slice(prevIdx, startIdx) + (m.data as PastePillData).fullText
    prevIdx = endIdx
    pasteCount++
  }
  out += plain.slice(prevIdx)
  return { expanded: out, display: plain, pasteCount }
}

const OVERRIDDEN_BINDING_KEYS = new Set([
  "return:0:0:0:0",
  "kpenter:0:0:0:0",
  "return:0:1:0:0",
  "kpenter:0:1:0:0",
  "return:0:0:1:0",
  "kpenter:0:0:1:0",
  "linefeed:0:0:0:0",
  "j:1:0:0:0",
])

function bindingKey(b: KeyBinding): string {
  return `${b.name}:${b.ctrl ? 1 : 0}:${b.shift ? 1 : 0}:${b.meta ? 1 : 0}:${b.super ? 1 : 0}`
}

/**
 * Textarea keybindings preserving all standard OpenTUI editing/navigation bindings
 * while remapping Enter -> submit and Shift+Enter / Alt+Enter / Ctrl+J -> newline.
 */
export const COMPOSER_KEY_BINDINGS: KeyBinding[] = [
  ...defaultTextareaKeyBindings.filter((b) => !OVERRIDDEN_BINDING_KEYS.has(bindingKey(b))),
  { name: "return", action: "submit" },
  { name: "kpenter", action: "submit" },
  { name: "return", shift: true, action: "newline" },
  { name: "kpenter", shift: true, action: "newline" },
  { name: "return", meta: true, action: "newline" },
  { name: "kpenter", meta: true, action: "newline" },
  { name: "linefeed", action: "newline" },
  { name: "j", ctrl: true, action: "newline" },
]

export interface ComposerHandle {
  setText(text: string): void
  getText(): string
  focus(): void
  clear(): void
}

export interface ComposerProps {
  theme: PersonaPalette
  width: number
  disabled?: boolean
  initialValue?: string
  placeholder?: string
  /** Slash command completion items; when non-empty, popover renders in slash mode. */
  slashItems?: CompletionItem[]
  /** @file completion items; rendered when non-empty and slashItems is empty. */
  fileItems?: FileCompletionItem[]
  /** Highlighted row index inside the active completion popover. */
  completionIndex?: number
  /** Current mode badge in the status footer and prompt gutter styling. */
  mode: Mode
  /** Current effort level badge (hidden when "auto"). */
  effort?: EffortLevel
  /** Ultra mode indicator (hidden when false). */
  ultra?: boolean
  /** Path scope indicator (shown when "expanded"). */
  scope?: Scope
  /** Current agent phase (controls busy spinner / offline badge / prompt accent). */
  phase?: AgentPhase
  /** Live status note or transient toast (e.g. "Copied!", "Press Ctrl+C again to exit"). */
  statusNote?: string
  /** Optional orb spinner frame index when busy; falls back to ORB_FRAMES[0]. */
  orbFrame?: number
  /** Project directory name shown on the right side of the status footer. */
  projectName?: string
  /** Optional git branch shown beside projectName when space allows. */
  gitBranch?: string
  /** Imperative handle callback for App.tsx (Tab completion, @file insertion, history recall, Ctrl+C clear). */
  ref?: (handle: ComposerHandle) => void
  /** Fired whenever textarea content changes. */
  onChange?: (text: string) => void
  /** Fired on Enter when autocomplete is closed and composer is enabled. `displayText` keeps collapsed paste pills when present. */
  onSubmit?: (text: string, displayText?: string) => void
  /** Fired when Enter is pressed while an autocomplete popover is open. */
  onAcceptCompletion?: () => void
  /** Fired when Up/Down navigates inside an open autocomplete popover. */
  onCompletionMove?: (delta: -1 | 1) => void
  /** Fired when Tab is pressed while an autocomplete popover is open. */
  onCompletionTab?: () => void
  /** Fired when Escape is pressed while an autocomplete popover is open. */
  onCompletionDismiss?: () => void
  /** Fired when Up is pressed on the first row and no popover is open. */
  onHistoryPrev?: () => void
  /** Fired when Down is pressed on the last row and no popover is open. */
  onHistoryNext?: () => void
}

const MAX_POPOVER_ROWS = 6

function isBusyPhase(phase: AgentPhase | undefined): boolean {
  return (
    phase === "thinking" ||
    phase === "tool" ||
    phase === "streaming" ||
    phase === "learning" ||
    phase === "connecting"
  )
}

function fitFooterText(text: string, maxChars: number): string {
  if (maxChars <= 0) return ""
  if (text.length <= maxChars) return text
  if (maxChars === 1) return "…"
  return `${text.slice(0, maxChars - 1)}…`
}

export function Composer(props: ComposerProps) {
  const renderer = useRenderer()
  let textareaRef: TextareaRenderable | undefined
  let pasteTypeId: number | null = null
  let pasteSeq = 0

  const composerSyntaxStyle = createMemo(() => {
    const style = SyntaxStyle.fromStyles(
      {
        "paste.pill": {
          fg: props.theme.prismCyan,
          bg: props.theme.bgElevated,
          bold: true,
        },
      },
      renderer.nativeScene,
    )
    onCleanup(() => {
      try {
        style.destroy()
      } catch {
        // ignore cleanup race
      }
    })
    return style
  })

  const slashList = createMemo(() => (props.slashItems ?? []).slice(0, MAX_POPOVER_ROWS))
  const fileList = createMemo(() =>
    slashList().length > 0 ? [] : (props.fileItems ?? []).slice(0, MAX_POPOVER_ROWS),
  )
  const popoverMode = createMemo<"slash" | "file" | null>(() => {
    if (slashList().length > 0) return "slash"
    if (fileList().length > 0) return "file"
    return null
  })
  const popoverCount = createMemo(() =>
    popoverMode() === "slash" ? slashList().length : fileList().length,
  )
  const activeIndex = createMemo(() => {
    const count = popoverCount()
    if (count <= 0) return 0
    const raw = props.completionIndex ?? 0
    return ((raw % count) + count) % count
  })

  const notifyChange = () => {
    if (!textareaRef || textareaRef.isDestroyed) return
    props.onChange?.(textareaRef.plainText)
  }

  const handle: ComposerHandle = {
    setText(text: string) {
      if (!textareaRef || textareaRef.isDestroyed) return
      textareaRef.extmarks.clear()
      pasteSeq = 0
      textareaRef.setText(text)
      textareaRef.gotoBufferEnd()
      props.onChange?.(textareaRef.plainText)
    },
    getText() {
      if (!textareaRef || textareaRef.isDestroyed) return ""
      return textareaRef.plainText
    },
    focus() {
      if (!textareaRef || textareaRef.isDestroyed) return
      textareaRef.focus()
    },
    clear() {
      if (!textareaRef || textareaRef.isDestroyed) return
      textareaRef.extmarks.clear()
      pasteSeq = 0
      textareaRef.clear()
      props.onChange?.("")
    },
  }

  const handlePaste = (event: PasteEvent) => {
    if (props.disabled || !textareaRef || textareaRef.isDestroyed) return
    const rawText = new TextDecoder().decode(event.bytes)
    const normalized = rawText.replace(/\r\n?/g, "\n")
    if (!shouldCollapsePaste(normalized)) return

    event.preventDefault()

    // Replace any active selection before inserting the pill
    if (textareaRef.hasSelection()) {
      textareaRef.deleteSelection()
    }

    if (pasteTypeId === null) {
      pasteTypeId = textareaRef.extmarks.registerType("paste")
    }

    pasteSeq += 1
    const label = formatPastePillLabel(pasteSeq, normalized)
    const lineCount = normalized.split("\n").length
    const start = textareaRef.cursorOffset
    textareaRef.insertText(label)
    const end = textareaRef.cursorOffset

    const styleId = composerSyntaxStyle().getStyleId("paste.pill") ?? undefined
    textareaRef.extmarks.create({
      start,
      end,
      virtual: true,
      styleId,
      typeId: pasteTypeId,
      data: {
        fullText: normalized,
        label,
        lineCount,
        charCount: normalized.length,
      } satisfies PastePillData,
    })

    // Ensure a trailing space if user pastes directly at end so typing continues cleanly outside the pill
    notifyChange()
  }

  // Keep focus in sync when modals open/close
  createEffect(() => {
    const disabled = Boolean(props.disabled)
    if (!textareaRef || textareaRef.isDestroyed) return
    if (disabled) {
      if (textareaRef.focused) textareaRef.blur()
    } else if (!textareaRef.focused) {
      textareaRef.focus()
    }
  })

  const handleKeyDown = (key: KeyEvent) => {
    if (props.disabled) {
      key.preventDefault()
      return
    }

    const mode = popoverMode()
    if (mode !== null) {
      if (key.name === "up" && !key.ctrl && !key.meta && !key.shift) {
        if (props.onCompletionMove) {
          key.preventDefault()
          props.onCompletionMove(-1)
        }
        return
      }
      if (key.name === "down" && !key.ctrl && !key.meta && !key.shift) {
        if (props.onCompletionMove) {
          key.preventDefault()
          props.onCompletionMove(1)
        }
        return
      }
      if (key.name === "tab" && !key.ctrl && !key.meta && !key.shift) {
        if (props.onCompletionTab) {
          key.preventDefault()
          props.onCompletionTab()
        }
        return
      }
      if (key.name === "escape") {
        if (props.onCompletionDismiss) {
          key.preventDefault()
          props.onCompletionDismiss()
        }
        return
      }
      if (
        (key.name === "return" || key.name === "kpenter") &&
        !key.shift &&
        !key.meta &&
        !key.ctrl
      ) {
        key.preventDefault()
        if (props.onAcceptCompletion) {
          props.onAcceptCompletion()
        } else {
          submitCurrent()
        }
        return
      }
      return
    }

    // History navigation when cursor is at the boundary row and no completion menu is open
    if (!textareaRef || textareaRef.isDestroyed) return
    if (key.name === "up" && !key.shift && !key.ctrl && !key.meta && props.onHistoryPrev) {
      const cursor = textareaRef.logicalCursor
      if (cursor.row === 0) {
        key.preventDefault()
        props.onHistoryPrev()
      }
      return
    }
    if (key.name === "down" && !key.shift && !key.ctrl && !key.meta && props.onHistoryNext) {
      const cursor = textareaRef.logicalCursor
      const lastRow = Math.max(0, textareaRef.lineCount - 1)
      if (cursor.row >= lastRow) {
        key.preventDefault()
        props.onHistoryNext()
      }
    }
  }

  const submitCurrent = () => {
    if (!textareaRef || textareaRef.isDestroyed) {
      props.onSubmit?.("")
      return
    }
    const { expanded, display, pasteCount } = expandComposerPastedText(textareaRef, pasteTypeId)
    props.onSubmit?.(expanded, pasteCount > 0 ? display : undefined)
  }

  const handleSubmit = () => {
    if (props.disabled) return
    if (popoverMode() !== null) {
      if (props.onAcceptCompletion) {
        props.onAcceptCompletion()
        return
      }
    }
    submitCurrent()
  }

  const promptColor = createMemo(() => {
    const p = props.phase
    if (p === "offline" || isBusyPhase(p)) return props.theme.warn
    return props.mode === "plan" ? props.theme.prismCyan : props.theme.prismViolet
  })

  const slashCmdColWidth = createMemo(() => {
    const w = Math.max(40, props.width || 80)
    return Math.min(28, Math.max(16, Math.floor(w * 0.36)))
  })

  const showSlashArgs = createMemo(() => slashCmdColWidth() >= 18)

  const orbGlyph = createMemo(() => {
    const idx = Math.abs(Math.floor(props.orbFrame ?? 0)) % ORB_FRAMES.length
    return ORB_FRAMES[idx] ?? "◐"
  })

  // Right-side footer string progressively condensed so footer never wraps onto 2 lines
  // and leaves room for the left mode/status badges.
  const rightFooterText = createMemo(() => {
    const w = props.width || 80
    if (w < 68) return ""

    const project = (props.projectName || "").trim()
    const branch = (props.gitBranch || "").trim()

    if (w >= 110) {
      const proj = project ? (branch ? `${project} (${branch})` : project) : branch ? `(${branch})` : ""
      const tail = "Shift+Tab mode · /help"
      const maxProj = Math.max(8, Math.floor(w * 0.45) - tail.length - 3)
      const fittedProj = proj ? fitFooterText(proj, maxProj) : ""
      return [fittedProj, tail].filter(Boolean).join(" · ")
    }
    if (w >= 86) {
      const tail = "Shift+Tab · /help"
      const maxProj = Math.max(8, Math.floor(w * 0.44) - tail.length - 3)
      const fullProj = project ? (branch ? `${project} (${branch})` : project) : ""
      const chosenProj =
        fullProj && fullProj.length <= maxProj
          ? fullProj
          : project
            ? fitFooterText(project, maxProj)
            : ""
      return [chosenProj, tail].filter(Boolean).join(" · ")
    }
    if (w >= 80) {
      const tail = "Shift+Tab · /help"
      if (w <= 82 && (props.ultra || props.scope === "expanded")) {
        return tail
      }
      const maxProj = Math.max(6, Math.floor(w * 0.42) - tail.length - 3)
      const fittedProj = project ? fitFooterText(project, maxProj) : ""
      return [fittedProj, tail].filter(Boolean).join(" · ")
    }
    // 68..79 cols: compact project + /help
    const tail = "/help"
    const maxProj = Math.max(8, Math.floor(w * 0.34) - tail.length - 3)
    const fittedProj = project ? fitFooterText(project, maxProj) : ""
    return [fittedProj, tail].filter(Boolean).join(" · ")
  })

  const busy = createMemo(() => isBusyPhase(props.phase))
  const offline = createMemo(() => props.phase === "offline")
  const effort = createMemo<EffortLevel>(() => props.effort ?? "auto")
  const showFooterHint = createMemo(() => (props.width || 80) >= 48)

  return (
    <box flexDirection="column" flexShrink={0} width="100%">
      {/* Compact autocomplete popover directly above the composer */}
      <Show when={popoverMode() !== null}>
        <box
          flexDirection="column"
          flexShrink={0}
          width="100%"
          backgroundColor={props.theme.bgElevated}
          border={["left"]}
          borderColor={props.theme.prismViolet}
          paddingLeft={1}
          paddingRight={1}
        >
          <Show when={popoverMode() === "slash"}>
            <For each={slashList()}>
              {(item, idx) => {
                const active = () => idx() === activeIndex()
                return (
                  <box flexDirection="row" gap={1} width="100%" height={1}>
                    <text
                      width={slashCmdColWidth()}
                      flexShrink={0}
                      wrapMode="none"
                      truncate
                    >
                      <span style={{ fg: active() ? props.theme.prismCyan : props.theme.textDim }}>
                        {active() ? "▸ " : "  "}
                      </span>
                      <span
                        style={{
                          fg: active() ? props.theme.prismViolet : props.theme.text,
                          bold: active(),
                        }}
                      >
                        {item.command}
                      </span>
                      <Show when={showSlashArgs() && item.argsHint}>
                        <span style={{ fg: props.theme.textDim }}> {item.argsHint}</span>
                      </Show>
                    </text>
                    <text
                      flexGrow={1}
                      fg={active() ? props.theme.textSoft : props.theme.textMuted}
                      wrapMode="none"
                      truncate
                    >
                      {item.description}
                    </text>
                  </box>
                )
              }}
            </For>
          </Show>

          <Show when={popoverMode() === "file"}>
            <For each={fileList()}>
              {(item, idx) => {
                const active = () => idx() === activeIndex()
                return (
                  <box flexDirection="row" width="100%" height={1}>
                    <text flexGrow={1} wrapMode="none" truncate>
                      <span style={{ fg: active() ? props.theme.prismCyan : props.theme.textDim }}>
                        {active() ? "▸ " : "  "}
                      </span>
                      <span
                        style={{
                          fg: active()
                            ? props.theme.prismViolet
                            : item.isDir
                              ? props.theme.prismCyan
                              : props.theme.text,
                          bold: active(),
                        }}
                      >
                        @{item.path}
                      </span>
                    </text>
                  </box>
                )
              }}
            </For>
          </Show>

          <Show when={showFooterHint()}>
            <text fg={props.theme.textDim} wrapMode="none" truncate height={1}>
              ↑↓ navigate · Tab complete · Enter run · Esc dismiss
            </text>
          </Show>
        </box>
      </Show>

      {/* Borderless hairline multiline composer */}
      <box
        flexDirection="row"
        alignItems="flex-start"
        flexShrink={0}
        width="100%"
        backgroundColor={props.theme.bgComposer}
        border={["top", "bottom"]}
        borderColor={props.disabled ? props.theme.border : props.theme.borderStrong}
        paddingLeft={1}
        paddingRight={1}
      >
        <text fg={promptColor()} attributes={1} wrapMode="none" flexShrink={0}>
          {"❯ "}
        </text>
        <textarea
          ref={(el) => {
            textareaRef = el
            if (el) props.ref?.(handle)
          }}
          flexGrow={1}
          minHeight={1}
          maxHeight={6}
          wrapMode="word"
          focused={!props.disabled}
          initialValue={props.initialValue}
          placeholder={
            props.placeholder ??
            ((props.width || 80) < 76
              ? "Ask Persona… (/ commands · @ files)"
              : "Ask Persona anything… (/ commands · @ files · Shift+Enter newline)")
          }
          placeholderColor={props.theme.textDim}
          textColor={props.theme.text}
          focusedTextColor={props.theme.text}
          backgroundColor="transparent"
          focusedBackgroundColor="transparent"
          syntaxStyle={composerSyntaxStyle()}
          keyBindings={COMPOSER_KEY_BINDINGS}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onContentChange={notifyChange}
          onSubmit={handleSubmit}
        />
      </box>

      {/* Quiet 1-row responsive status footer */}
      <box
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        height={1}
        flexShrink={0}
        width="100%"
        paddingLeft={1}
        paddingRight={1}
        gap={1}
      >
        <text wrapMode="none" truncate flexShrink={1}>
          <span
            style={{
              fg: props.mode === "plan" ? props.theme.prismCyan : props.theme.prismViolet,
              bold: true,
            }}
          >
            {props.mode === "plan" ? "PLAN" : "EXECUTE"}
          </span>
          <Show when={effort() !== "auto"}>
            <span style={{ fg: props.theme.prismCyan }}> · effort:{effort()}</span>
          </Show>
          <Show when={Boolean(props.ultra)}>
            <span style={{ fg: props.theme.prismAmber, bold: true }}> · ULTRA</span>
          </Show>
          <Show when={props.scope === "expanded"}>
            <span style={{ fg: props.theme.warn }}> · expanded</span>
          </Show>
          <Show when={offline()}>
            <span style={{ fg: props.theme.bad }}> · offline</span>
          </Show>
          <Show when={!offline() && busy()}>
            <span style={{ fg: props.theme.prismCyan }}>
              {" "}
              · {orbGlyph()} {props.statusNote || props.phase}
            </span>
          </Show>
          <Show when={!offline() && !busy() && Boolean(props.statusNote)}>
            <span style={{ fg: props.theme.textMuted }}> · {props.statusNote}</span>
          </Show>
        </text>

        <Show when={rightFooterText().length > 0}>
          <text fg={props.theme.textDim} wrapMode="none" truncate flexShrink={0}>
            {rightFooterText()}
          </text>
        </Show>
      </box>
    </box>
  )
}
