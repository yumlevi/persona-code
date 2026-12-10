import { createMemo, createSignal, For, Show, type JSX } from "solid-js"
import type { ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { EFFORT_LEVELS, type EffortLevel } from "../commands.ts"
import type { AskUserFrame, PendingApproval, PlanQuestion, RoutingPreset, SessionSummary } from "../types.ts"
import type { PersonaPalette } from "../theme.ts"

export interface ModalFrameProps {
  theme: PersonaPalette
  borderColor?: string
  width?: number
  maxWidth?: `${number}%` | number
  maxHeight?: `${number}%` | number
  gap?: number
  header: JSX.Element
  footer: JSX.Element
  children: JSX.Element
  scrollable?: boolean
}

export function ModalFrame(props: ModalFrameProps) {
  const dims = useTerminalDimensions()
  const modalWidth = () => {
    const target = props.width ?? 68
    return Math.max(36, Math.min(target, dims().width - 4))
  }

  return (
    <box
      flexDirection="column"
      width={modalWidth()}
      maxWidth={props.maxWidth ?? "94%"}
      maxHeight={props.maxHeight ?? "86%"}
      backgroundColor={props.theme.bgElevated}
      border
      borderStyle="rounded"
      borderColor={props.borderColor ?? props.theme.borderStrong}
      paddingLeft={2}
      paddingRight={2}
      paddingTop={1}
      paddingBottom={1}
      gap={props.gap ?? 1}
    >
      <box flexDirection="column" flexShrink={0}>
        {props.header}
      </box>

      <Show
        when={props.scrollable}
        fallback={
          <box flexDirection="column" flexShrink={1} minHeight={0}>
            {props.children}
          </box>
        }
      >
        <scrollbox flexGrow={1} minHeight={0}>
          <box flexDirection="column">{props.children}</box>
        </scrollbox>
      </Show>

      <box flexDirection="column" flexShrink={0}>
        {props.footer}
      </box>
    </box>
  )
}

function isUnifiedDiff(text: string): boolean {
  return (
    /(^|\n)---\s/.test(text) &&
    /(^|\n)\+\+\+\s/.test(text) &&
    /(^|\n)@@\s/.test(text)
  )
}

function diffLineColor(line: string, theme: PersonaPalette): string {
  if (line.startsWith("+++") || line.startsWith("---")) return theme.textMuted
  if (line.startsWith("@@")) return theme.prismCyan
  if (line.startsWith("+")) return theme.ok
  if (line.startsWith("-")) return theme.bad
  return theme.textSoft
}

function computeWindow(cursor: number, total: number, maxRows: number) {
  if (total <= maxRows) {
    return { start: 0, end: total, above: 0, below: 0 }
  }
  const half = Math.floor(maxRows / 2)
  let start = Math.max(0, cursor - half)
  let end = start + maxRows
  if (end > total) {
    end = total
    start = Math.max(0, end - maxRows)
  }
  return {
    start,
    end,
    above: start,
    below: total - end,
  }
}

export function ApprovalOverlay(props: {
  theme: PersonaPalette
  approval: PendingApproval
}) {
  const dims = useTerminalDimensions()
  let detailScrollRef: ScrollBoxRenderable | undefined

  const lines = createMemo(() => props.approval.detail.split("\n"))
  const diffMode = createMemo(() => isUnifiedDiff(props.approval.detail))
  const detailHeight = createMemo(() => {
    // Keep room for modal borders (2), padding (2), header (1), gaps (2), footer (1), detail box border (2) = 10 rows
    const avail = Math.max(2, Math.min(10, Math.floor(dims().height * 0.86) - 10))
    return Math.max(2, Math.min(avail, lines().length))
  })
  const scrollableDetail = createMemo(() => lines().length > detailHeight())

  useKeyboard((key) => {
    if (key.ctrl || key.meta) return
    if (key.name === "y" || key.name === "return" || key.name === "kpenter") {
      props.approval.resolve(true, false)
    } else if (key.name === "a" && !props.approval.dangerous) {
      props.approval.resolve(true, true)
    } else if (key.name === "n" || key.name === "escape") {
      props.approval.resolve(false, false)
    } else if (scrollableDetail()) {
      if (key.name === "up" || key.name === "k") {
        detailScrollRef?.scrollBy(-1)
      } else if (key.name === "down" || key.name === "j") {
        detailScrollRef?.scrollBy(1)
      } else if (key.name === "pageup") {
        detailScrollRef?.scrollBy(-Math.max(2, detailHeight() - 1))
      } else if (key.name === "pagedown") {
        detailScrollRef?.scrollBy(Math.max(2, detailHeight() - 1))
      }
    }
  })

  return (
    <ModalFrame
      theme={props.theme}
      borderColor={props.approval.dangerous ? props.theme.bad : props.theme.warn}
      header={
        <box flexDirection="row" justifyContent="space-between" gap={1}>
          <text wrapMode="none" truncate flexShrink={1}>
            <span style={{ fg: props.approval.dangerous ? props.theme.bad : props.theme.warn, bold: true }}>
              {props.approval.dangerous ? "⚠ DANGEROUS TOOL APPROVAL" : "◆ Tool Permission"}
            </span>
            <span style={{ fg: props.theme.textMuted }}> · {props.approval.name}</span>
            <Show when={props.approval.origin}>
              <span style={{ fg: props.theme.prismViolet }}> ({props.approval.origin})</span>
            </Show>
          </text>
          <text fg={props.theme.textDim} wrapMode="none" flexShrink={0}>
            {scrollableDetail() ? `${lines().length} lines · ↑/↓ scroll` : "waiting"}
          </text>
        </box>
      }
      footer={
        <text wrapMode="none" truncate>
          <span style={{ fg: props.theme.ok, bold: true }}>[y/Enter]</span>
          <span style={{ fg: props.theme.textSoft }}> Allow once  </span>
          <Show when={!props.approval.dangerous}>
            <span style={{ fg: props.theme.prismCyan, bold: true }}>[a]</span>
            <span style={{ fg: props.theme.textSoft }}> Allow {props.approval.name}  </span>
          </Show>
          <span style={{ fg: props.theme.bad, bold: true }}>[n/Esc]</span>
          <span style={{ fg: props.theme.textSoft }}> Deny</span>
        </text>
      }
    >
      <box
        backgroundColor={props.theme.bgComposer}
        border
        borderColor={props.theme.border}
        paddingLeft={1}
        paddingRight={1}
        flexDirection="column"
        height={detailHeight() + 2}
        maxHeight={12}
        minHeight={4}
      >
        <scrollbox
          ref={(el) => {
            detailScrollRef = el
          }}
          flexGrow={1}
          minHeight={2}
          maxHeight={10}
        >
          <Show
            when={diffMode()}
            fallback={
              <text fg={props.theme.textSoft} wrapMode="word">
                {props.approval.detail}
              </text>
            }
          >
            <box flexDirection="column">
              <For each={lines()}>
                {(line) => (
                  <text fg={diffLineColor(line, props.theme)} wrapMode="word">
                    {line || " "}
                  </text>
                )}
              </For>
            </box>
          </Show>
        </scrollbox>
      </box>
    </ModalFrame>
  )
}

export function AskUserOverlay(props: {
  theme: PersonaPalette
  question: AskUserFrame
  onAnswer: (answer: string) => void
  onCancel: () => void
}) {
  const dims = useTerminalDimensions()
  const [cursor, setCursor] = createSignal(0)
  const [selected, setSelected] = createSignal<Set<number>>(new Set())
  const [freeText, setFreeText] = createSignal("")

  const options = () => props.question.options || []
  const isOpen = () => props.question.mode === "open" || options().length === 0
  const isMulti = () => props.question.mode === "multi" || Boolean(props.question.multi)

  const maxVisibleRows = () => {
    const innerW = Math.max(30, Math.min(68, dims().width - 4) - 6)
    const qLines = Math.max(1, Math.ceil((props.question.question?.length || 1) / innerW))
    const maxModalRows = Math.floor(dims().height * 0.86)
    // Reserve borders(2) + padding(2) + title(1) + gaps(2) + footer(1) + scroll indicators(2) + qLines
    return Math.max(3, Math.min(10, maxModalRows - (10 + qLines)))
  }
  const windowSlice = createMemo(() => computeWindow(cursor(), options().length, maxVisibleRows()))

  useKeyboard((key) => {
    if (key.ctrl || key.meta) return
    if (key.name === "escape") {
      props.onCancel()
      return
    }
    if (isOpen()) return
    const len = options().length
    if (!len) return
    if (key.name === "up" || key.name === "k") {
      setCursor((cursor() - 1 + len) % len)
    } else if (key.name === "down" || key.name === "j") {
      setCursor((cursor() + 1) % len)
    } else if (key.name === "space" && isMulti()) {
      const next = new Set(selected())
      if (next.has(cursor())) next.delete(cursor())
      else next.add(cursor())
      setSelected(next)
    } else if (key.name === "return") {
      if (isMulti()) {
        const picked = [...selected()]
          .sort((a, b) => a - b)
          .map((i) => options()[i]?.label)
          .filter(Boolean)
        if (picked.length === 0 && options()[cursor()]) {
          picked.push(options()[cursor()].label)
        }
        props.onAnswer(picked.join(", "))
      } else {
        const opt = options()[cursor()]
        if (opt) props.onAnswer(opt.label)
      }
    }
  })

  return (
    <ModalFrame
      theme={props.theme}
      borderColor={props.theme.prismViolet}
      header={
        <box flexDirection="column" gap={0}>
          <text wrapMode="none" truncate>
            <span style={{ fg: props.theme.prismViolet, bold: true }}>◉ Persona asks</span>
            <span style={{ fg: props.theme.textMuted }}>
              {" "}
              ({isOpen() ? "open" : isMulti() ? "multi-select" : "single-select"})
            </span>
          </text>
          <text fg={props.theme.text} wrapMode="word">
            {props.question.question}
          </text>
        </box>
      }
      footer={
        <text fg={props.theme.textDim} wrapMode="none" truncate>
          {isOpen()
            ? "Enter submit · Esc dismiss"
            : `↑/↓ move · ${isMulti() ? "Space toggle · " : ""}Enter confirm · Esc dismiss`}
        </text>
      }
    >
      <Show
        when={!isOpen()}
        fallback={
          <input
            value={freeText()}
            placeholder="Type your answer and press Enter…"
            focused={true}
            backgroundColor={props.theme.bgComposer}
            focusedBackgroundColor={props.theme.bgComposer}
            textColor={props.theme.text}
            placeholderColor={props.theme.textDim}
            onInput={setFreeText}
            onSubmit={(val) => {
              if (val.trim()) props.onAnswer(val.trim())
            }}
          />
        }
      >
        <box flexDirection="column" gap={0}>
          <Show when={windowSlice().above > 0}>
            <text fg={props.theme.textDim} wrapMode="none" truncate>
              {"  "}↑ {windowSlice().above} more
            </text>
          </Show>
          <For each={options().slice(windowSlice().start, windowSlice().end)}>
            {(opt, idx) => {
              const realIdx = () => windowSlice().start + idx()
              const active = () => cursor() === realIdx()
              const checked = () => selected().has(realIdx())
              return (
                <text wrapMode="none" truncate>
                  <span style={{ fg: active() ? props.theme.prismCyan : props.theme.textDim }}>
                    {active() ? "▸ " : "  "}
                  </span>
                  <Show when={isMulti()}>
                    <span style={{ fg: checked() ? props.theme.ok : props.theme.textDim }}>
                      {checked() ? "[✓] " : "[ ] "}
                    </span>
                  </Show>
                  <span style={{ fg: active() ? props.theme.text : props.theme.textSoft, bold: active() }}>
                    {opt.label}
                  </span>
                  <Show when={opt.description}>
                    <span style={{ fg: props.theme.textMuted }}> — {opt.description}</span>
                  </Show>
                </text>
              )
            }}
          </For>
          <Show when={windowSlice().below > 0}>
            <text fg={props.theme.textDim} wrapMode="none" truncate>
              {"  "}↓ {windowSlice().below} more
            </text>
          </Show>
        </box>
      </Show>
    </ModalFrame>
  )
}

export function PlanQuestionsOverlay(props: {
  theme: PersonaPalette
  questions: PlanQuestion[]
  onSubmit: (answers: Array<{ question: string; answer: string }>) => void
  onCancel: () => void
}) {
  const dims = useTerminalDimensions()
  const [step, setStep] = createSignal(0)
  const [answers, setAnswers] = createSignal<Array<{ question: string; answer: string }>>([])
  const [cursor, setCursor] = createSignal(0)
  const [selected, setSelected] = createSignal<Set<number>>(new Set())
  const [freeText, setFreeText] = createSignal("")

  const current = () => props.questions[step()]
  const options = () => current()?.options || []
  const isOpen = () => !current() || current()!.type === "open" || options().length === 0
  const isMulti = () => current()?.type === "multi"

  const maxVisibleRows = () => {
    const innerW = Math.max(30, Math.min(68, dims().width - 4) - 6)
    const qLines = Math.max(1, Math.ceil((current()?.text?.length || 1) / innerW))
    const maxModalRows = Math.floor(dims().height * 0.86)
    return Math.max(3, Math.min(10, maxModalRows - (10 + qLines)))
  }
  const windowSlice = createMemo(() => computeWindow(cursor(), options().length, maxVisibleRows()))

  const advance = (answer: string) => {
    const q = current()
    if (!q) return
    const nextAnswers = [...answers(), { question: q.text, answer }]
    if (step() + 1 >= props.questions.length) {
      props.onSubmit(nextAnswers)
    } else {
      setAnswers(nextAnswers)
      setStep(step() + 1)
      setCursor(0)
      setSelected(new Set<number>())
      setFreeText("")
    }
  }

  useKeyboard((key) => {
    if (key.ctrl || key.meta) return
    if (key.name === "escape") {
      props.onCancel()
      return
    }
    if (isOpen()) return
    const len = options().length
    if (!len) return
    if (key.name === "up" || key.name === "k") {
      setCursor((cursor() - 1 + len) % len)
    } else if (key.name === "down" || key.name === "j") {
      setCursor((cursor() + 1) % len)
    } else if (key.name === "space" && isMulti()) {
      const next = new Set(selected())
      if (next.has(cursor())) next.delete(cursor())
      else next.add(cursor())
      setSelected(next)
    } else if (key.name === "return") {
      if (isMulti()) {
        const picked = [...selected()]
          .sort((a, b) => a - b)
          .map((i) => options()[i])
          .filter(Boolean)
        if (!picked.length && options()[cursor()]) picked.push(options()[cursor()])
        advance(picked.join(", "))
      } else {
        const opt = options()[cursor()]
        if (opt) advance(opt)
      }
    }
  })

  return (
    <ModalFrame
      theme={props.theme}
      borderColor={props.theme.prismCyan}
      header={
        <box flexDirection="column" gap={0}>
          <text wrapMode="none" truncate>
            <span style={{ fg: props.theme.prismCyan, bold: true }}>◆ Plan Interview</span>
            <span style={{ fg: props.theme.textMuted }}>
              {" "}
              ({step() + 1}/{props.questions.length})
            </span>
          </text>
          <text fg={props.theme.text} wrapMode="word">
            {current()?.text}
          </text>
        </box>
      }
      footer={
        <text fg={props.theme.textDim} wrapMode="none" truncate>
          {isOpen()
            ? "Enter next · Esc skip"
            : `↑/↓ move · ${isMulti() ? "Space toggle · " : ""}Enter next · Esc skip`}
        </text>
      }
    >
      <Show
        when={!isOpen()}
        fallback={
          <input
            value={freeText()}
            placeholder="Your answer…"
            focused={true}
            backgroundColor={props.theme.bgComposer}
            focusedBackgroundColor={props.theme.bgComposer}
            textColor={props.theme.text}
            placeholderColor={props.theme.textDim}
            onInput={setFreeText}
            onSubmit={(val) => {
              if (val.trim()) advance(val.trim())
            }}
          />
        }
      >
        <box flexDirection="column">
          <Show when={windowSlice().above > 0}>
            <text fg={props.theme.textDim} wrapMode="none" truncate>
              {"  "}↑ {windowSlice().above} more
            </text>
          </Show>
          <For each={options().slice(windowSlice().start, windowSlice().end)}>
            {(opt, idx) => {
              const realIdx = () => windowSlice().start + idx()
              const active = () => cursor() === realIdx()
              const checked = () => selected().has(realIdx())
              return (
                <text wrapMode="none" truncate>
                  <span style={{ fg: active() ? props.theme.prismCyan : props.theme.textDim }}>
                    {active() ? "▸ " : "  "}
                  </span>
                  <Show when={isMulti()}>
                    <span style={{ fg: checked() ? props.theme.ok : props.theme.textDim }}>
                      {checked() ? "[✓] " : "[ ] "}
                    </span>
                  </Show>
                  <span style={{ fg: active() ? props.theme.text : props.theme.textSoft, bold: active() }}>
                    {opt}
                  </span>
                </text>
              )
            }}
          </For>
          <Show when={windowSlice().below > 0}>
            <text fg={props.theme.textDim} wrapMode="none" truncate>
              {"  "}↓ {windowSlice().below} more
            </text>
          </Show>
        </box>
      </Show>
    </ModalFrame>
  )
}

export function PlanReadyOverlay(props: {
  theme: PersonaPalette
  onApprove: () => void
  onRevise: () => void
  onCancel: () => void
}) {
  useKeyboard((key) => {
    if (key.ctrl || key.meta) return
    if (key.name === "e" || key.name === "return" || key.name === "kpenter" || key.name === "y") {
      props.onApprove()
    } else if (key.name === "r") {
      props.onRevise()
    } else if (key.name === "c" || key.name === "escape") {
      props.onCancel()
    }
  })

  return (
    <ModalFrame
      theme={props.theme}
      borderColor={props.theme.ok}
      header={
        <text wrapMode="none" truncate>
          <span style={{ fg: props.theme.ok, bold: true }}>✓ Plan Ready</span>
          <span style={{ fg: props.theme.textMuted }}> — switch to Execute mode?</span>
        </text>
      }
      footer={
        <text wrapMode="none" truncate>
          <span style={{ fg: props.theme.ok, bold: true }}>[e/Enter]</span>
          <span style={{ fg: props.theme.textSoft }}> Approve & Execute  </span>
          <span style={{ fg: props.theme.prismAmber, bold: true }}>[r]</span>
          <span style={{ fg: props.theme.textSoft }}> Revise  </span>
          <span style={{ fg: props.theme.textMuted, bold: true }}>[Esc]</span>
          <span style={{ fg: props.theme.textSoft }}> Stay</span>
        </text>
      }
    >
      <text fg={props.theme.textSoft} wrapMode="word">
        Approve to start implementing the plan in Execute mode, or press r to keep refining in Plan mode.
      </text>
    </ModalFrame>
  )
}

type SessionPickerRow =
  | { kind: "new"; idx: number }
  | { kind: "session"; idx: number; session: SessionSummary }

export function SessionPickerOverlay(props: {
  theme: PersonaPalette
  sessions: SessionSummary[]
  currentSessionId: string
  onSelect: (sessionKey: string) => void
  onNew: () => void
  onClose: () => void
}) {
  const dims = useTerminalDimensions()
  const [cursor, setCursor] = createSignal(0)

  const rows = createMemo<SessionPickerRow[]>(() => [
    { kind: "new", idx: 0 },
    ...props.sessions.map((session, i) => ({ kind: "session" as const, idx: i + 1, session })),
  ])
  const total = () => rows().length

  const maxVisibleRows = () => Math.max(5, Math.min(10, dims().height - 12))
  const windowSlice = createMemo(() => computeWindow(cursor(), total(), maxVisibleRows()))
  const visibleRows = createMemo(() => rows().slice(windowSlice().start, windowSlice().end))

  useKeyboard((key) => {
    if (key.ctrl || key.meta) return
    if (key.name === "escape") {
      props.onClose()
      return
    }
    if (key.name === "up" || key.name === "k") {
      setCursor((cursor() - 1 + total()) % total())
    } else if (key.name === "down" || key.name === "j") {
      setCursor((cursor() + 1) % total())
    } else if (key.name === "return" || key.name === "kpenter") {
      const row = rows()[cursor()]
      if (!row) return
      if (row.kind === "new") {
        props.onNew()
      } else {
        props.onSelect(row.session.key)
      }
    }
  })

  return (
    <ModalFrame
      theme={props.theme}
      borderColor={props.theme.borderStrong}
      header={
        <box flexDirection="row" justifyContent="space-between" gap={1}>
          <text fg={props.theme.text} attributes={1} wrapMode="none" truncate>
            Sessions
          </text>
          <text fg={props.theme.textDim} wrapMode="none" flexShrink={0}>
            {cursor() + 1}/{total()}
          </text>
        </box>
      }
      footer={
        <text fg={props.theme.textDim} wrapMode="none" truncate>
          ↑/↓ select · Enter open · Esc close
        </text>
      }
    >
      <box flexDirection="column">
        <Show when={windowSlice().above > 0}>
          <text fg={props.theme.textDim} wrapMode="none" truncate>
            {"  "}↑ {windowSlice().above} more
          </text>
        </Show>
        <For each={visibleRows()}>
          {(row) => {
            const active = () => cursor() === row.idx
            if (row.kind === "new") {
              return (
                <text wrapMode="none" truncate>
                  <span style={{ fg: active() ? props.theme.prismCyan : props.theme.textDim }}>
                    {active() ? "▸ " : "  "}
                  </span>
                  <span style={{ fg: props.theme.ok, bold: active() }}>+ New session in this project</span>
                </text>
              )
            }
            const sess = row.session
            const isCurrent = () => sess.key === props.currentSessionId
            return (
              <text wrapMode="none" truncate>
                <span style={{ fg: active() ? props.theme.prismCyan : props.theme.textDim }}>
                  {active() ? "▸ " : "  "}
                </span>
                <span style={{ fg: active() ? props.theme.text : props.theme.textSoft, bold: active() }}>
                  {sess.project}
                </span>
                <span style={{ fg: props.theme.textMuted }}>
                  {" "}
                  ({sess.messageCount} msgs)
                </span>
                <Show when={isCurrent()}>
                  <span style={{ fg: props.theme.prismViolet }}> · current</span>
                </Show>
                <Show when={sess.active && !isCurrent()}>
                  <span style={{ fg: props.theme.ok }}> · active</span>
                </Show>
              </text>
            )
          }}
        </For>
        <Show when={windowSlice().below > 0}>
          <text fg={props.theme.textDim} wrapMode="none" truncate>
            {"  "}↓ {windowSlice().below} more
          </text>
        </Show>
      </box>
    </ModalFrame>
  )
}

type PresetPickerRow =
  | { kind: "default"; idx: number }
  | { kind: "preset"; idx: number; preset: RoutingPreset }

export function PresetPickerOverlay(props: {
  theme: PersonaPalette
  presets: RoutingPreset[]
  currentPreset: string | null
  onSelect: (name: string | null) => void
  onClose: () => void
}) {
  const dims = useTerminalDimensions()
  const [cursor, setCursor] = createSignal(0)

  const rows = createMemo<PresetPickerRow[]>(() => [
    { kind: "default", idx: 0 },
    ...props.presets.map((preset, i) => ({ kind: "preset" as const, idx: i + 1, preset })),
  ])
  const total = () => rows().length

  const maxVisibleRows = () => Math.max(5, Math.min(10, dims().height - 12))
  const windowSlice = createMemo(() => computeWindow(cursor(), total(), maxVisibleRows()))
  const visibleRows = createMemo(() => rows().slice(windowSlice().start, windowSlice().end))

  useKeyboard((key) => {
    if (key.ctrl || key.meta) return
    if (key.name === "escape") {
      props.onClose()
      return
    }
    if (key.name === "up" || key.name === "k") {
      setCursor((cursor() - 1 + total()) % total())
    } else if (key.name === "down" || key.name === "j") {
      setCursor((cursor() + 1) % total())
    } else if (key.name === "return" || key.name === "kpenter") {
      const row = rows()[cursor()]
      if (!row) return
      if (row.kind === "default") props.onSelect(null)
      else props.onSelect(row.preset.name)
    }
  })

  return (
    <ModalFrame
      theme={props.theme}
      borderColor={props.theme.borderStrong}
      header={
        <box flexDirection="row" justifyContent="space-between" gap={1}>
          <text fg={props.theme.text} attributes={1} wrapMode="none" truncate flexShrink={1}>
            Model Routing Presets (device scope)
          </text>
          <text fg={props.theme.textDim} wrapMode="none" flexShrink={0}>
            {cursor() + 1}/{total()}
          </text>
        </box>
      }
      footer={
        <text fg={props.theme.textDim} wrapMode="none" truncate>
          ↑/↓ select · Enter apply · Esc close
        </text>
      }
    >
      <box flexDirection="column">
        <Show when={windowSlice().above > 0}>
          <text fg={props.theme.textDim} wrapMode="none" truncate>
            {"  "}↑ {windowSlice().above} more
          </text>
        </Show>
        <For each={visibleRows()}>
          {(row) => {
            const active = () => cursor() === row.idx
            if (row.kind === "default") {
              return (
                <text wrapMode="none" truncate>
                  <span style={{ fg: active() ? props.theme.prismCyan : props.theme.textDim }}>
                    {active() ? "▸ " : "  "}
                  </span>
                  <span style={{ fg: active() ? props.theme.text : props.theme.textSoft, bold: active() }}>
                    Server default
                  </span>
                  <Show when={!props.currentPreset}>
                    <span style={{ fg: props.theme.ok }}> ✓</span>
                  </Show>
                </text>
              )
            }
            const p = row.preset
            return (
              <text wrapMode="none" truncate>
                <span style={{ fg: active() ? props.theme.prismCyan : props.theme.textDim }}>
                  {active() ? "▸ " : "  "}
                </span>
                <span style={{ fg: active() ? props.theme.text : props.theme.textSoft, bold: active() }}>
                  {p.name}
                </span>
                <Show when={p.description}>
                  <span style={{ fg: props.theme.textMuted }}> — {p.description}</span>
                </Show>
                <Show when={props.currentPreset === p.name}>
                  <span style={{ fg: props.theme.ok }}> ✓</span>
                </Show>
              </text>
            )
          }}
        </For>
        <Show when={windowSlice().below > 0}>
          <text fg={props.theme.textDim} wrapMode="none" truncate>
            {"  "}↓ {windowSlice().below} more
          </text>
        </Show>
      </box>
    </ModalFrame>
  )
}

export function EffortOverlay(props: {
  theme: PersonaPalette
  effort: EffortLevel
  ultra: boolean
  onSelectEffort: (level: EffortLevel) => void
  onToggleUltra: (enabled: boolean) => void
  onClose: () => void
}) {
  const initialIdx = Math.max(
    0,
    EFFORT_LEVELS.findIndex((e) => e.id === props.effort),
  )
  const [cursor, setCursor] = createSignal(initialIdx)
  // Rows: 0..EFFORT_LEVELS.length-1 are effort levels; last row is the Ultra toggle.
  const ultraRowIdx = EFFORT_LEVELS.length
  const total = EFFORT_LEVELS.length + 1

  useKeyboard((key) => {
    if (key.ctrl || key.meta) return
    if (key.name === "escape") {
      props.onClose()
      return
    }
    if (key.name === "up" || key.name === "k") {
      setCursor((cursor() - 1 + total) % total)
      return
    }
    if (key.name === "down" || key.name === "j") {
      setCursor((cursor() + 1) % total)
      return
    }
    if (key.name === "left" || key.name === "h") {
      if (cursor() < ultraRowIdx) {
        const nextIdx = (cursor() - 1 + EFFORT_LEVELS.length) % EFFORT_LEVELS.length
        setCursor(nextIdx)
        props.onSelectEffort(EFFORT_LEVELS[nextIdx].id)
      } else {
        props.onToggleUltra(false)
      }
      return
    }
    if (key.name === "right" || key.name === "l") {
      if (cursor() < ultraRowIdx) {
        const nextIdx = (cursor() + 1) % EFFORT_LEVELS.length
        setCursor(nextIdx)
        props.onSelectEffort(EFFORT_LEVELS[nextIdx].id)
      } else {
        props.onToggleUltra(true)
      }
      return
    }
    if (key.name === "u") {
      props.onToggleUltra(!props.ultra)
      return
    }
    if (key.name === "space") {
      if (cursor() === ultraRowIdx) {
        props.onToggleUltra(!props.ultra)
      } else {
        const item = EFFORT_LEVELS[cursor()]
        if (item) props.onSelectEffort(item.id)
      }
      return
    }
    if (key.name === "return") {
      if (cursor() === ultraRowIdx) {
        props.onToggleUltra(!props.ultra)
      } else {
        const item = EFFORT_LEVELS[cursor()]
        if (item) props.onSelectEffort(item.id)
        props.onClose()
      }
    }
  })

  return (
    <ModalFrame
      theme={props.theme}
      borderColor={props.theme.prismViolet}
      gap={1}
      header={
        <box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
          <text fg={props.theme.text} attributes={1} wrapMode="none" truncate flexShrink={1}>
            Effort & Ultra Mode
          </text>
          <text wrapMode="none" flexShrink={0}>
            <span style={{ fg: props.theme.prismCyan, bold: true }}>
              effort:{props.effort}
            </span>
            <span style={{ fg: props.theme.textDim }}> · </span>
            <span
              style={{
                fg: props.ultra ? props.theme.prismAmber : props.theme.textMuted,
                bold: props.ultra,
              }}
            >
              ultra:{props.ultra ? "ON" : "off"}
            </span>
          </text>
        </box>
      }
      footer={
        <text fg={props.theme.textDim} wrapMode="none" truncate>
          ↑/↓ move · ←/→ cycle · Space/Enter select · U Ultra · Esc done
        </text>
      }
    >
      <box flexDirection="column" gap={0}>
        <For each={EFFORT_LEVELS}>
          {(item, idx) => {
            const active = () => cursor() === idx()
            const selected = () => props.effort === item.id
            return (
              <text wrapMode="none" truncate>
                <span style={{ fg: active() ? props.theme.prismCyan : props.theme.textDim }}>
                  {active() ? "▸ " : "  "}
                </span>
                <span style={{ fg: selected() ? props.theme.ok : props.theme.textDim }}>
                  {selected() ? "● " : "○ "}
                </span>
                <span
                  style={{
                    fg: active() ? props.theme.text : props.theme.textSoft,
                    bold: active() || selected(),
                  }}
                >
                  {item.label.padEnd(8)}
                </span>
                <span style={{ fg: props.theme.textMuted }}>{item.hint}</span>
              </text>
            )
          }}
        </For>

        <box
          flexDirection="column"
          marginTop={0}
          border={["top"]}
          borderColor={props.theme.border}
        >
          <text wrapMode="none" truncate>
            <span style={{ fg: cursor() === ultraRowIdx ? props.theme.prismAmber : props.theme.textDim }}>
              {cursor() === ultraRowIdx ? "▸ " : "  "}
            </span>
            <span style={{ fg: props.ultra ? props.theme.prismAmber : props.theme.textDim, bold: props.ultra }}>
              {props.ultra ? "[✓] " : "[ ] "}
            </span>
            <span
              style={{
                fg: cursor() === ultraRowIdx ? props.theme.text : props.theme.textSoft,
                bold: cursor() === ultraRowIdx || props.ultra,
              }}
            >
              Ultra Mode
            </span>
            <span style={{ fg: props.theme.textMuted }}>
              {" "}
              — parallel background workers
            </span>
          </text>
        </box>
      </box>
    </ModalFrame>
  )
}
