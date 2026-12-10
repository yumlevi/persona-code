import path from "node:path"
import { batch, createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import {
  createClipboard,
  createHostClipboard,
  createRendererClipboardAdapter,
  type ScrollBoxRenderable,
} from "@opentui/core"
import { useKeyboard, useRenderer, useSelectionHandler, useTerminalDimensions } from "@opentui/solid"
import {
  clearCredentials,
  loadConfig,
  saveConfig,
} from "./config.ts"
import {
  gatherProjectContext,
  generateSessionId,
  getCachedProjectSummary,
  ProjectContextTracker,
} from "./context.ts"
import {
  applyRoutingPreset,
  clearRoutingPreset,
  fetchRoutingPresets,
  fetchSessions,
  PersonaClient,
  revokeDeviceToken,
} from "./protocol.ts"
import { checkForUpdate, performSelfUpdate } from "./updater.ts"
import {
  captureToolDiffBefore,
  computeToolDiffAfter,
  detailToolCall,
  friendlyToolLabel,
  isDangerousToolCall,
  LocalToolExecutor,
  needsApproval,
} from "./tools.ts"
import {
  getTheme,
  ORB_FRAMES,
  parsePlanSentinels,
} from "./theme.ts"
import type {
  AgentPhase,
  AskUserFrame,
  ChatItem,
  Mode,
  PendingApproval,
  PermissionMode,
  PersonaCodeConfig,
  PlanQuestion,
  RoutingPreset,
  Scope,
  SessionSummary,
  ToolRequestFrame,
} from "./types.ts"
import { LoginView, type LoginSuccess } from "./ui/LoginView.tsx"
import {
  ApprovalOverlay,
  AskUserOverlay,
  EffortOverlay,
  PlanQuestionsOverlay,
  PlanReadyOverlay,
  PresetPickerOverlay,
  SessionPickerOverlay,
} from "./ui/Overlays.tsx"
import {
  getAtFileCompletions,
  getSlashCompletions,
  normalizeEffortArg,
  type EffortLevel,
} from "./commands.ts"
import {
  createMarkdownBlockRenderer,
  createMarkdownSyntaxStyle,
  truncateSingleLine,
} from "./ui/MarkdownView.tsx"
import { buildUnifiedDiff, countPatchStats, isValidSingleFileUnifiedDiff } from "./ui/diffUtils.ts"
import { TranscriptView } from "./ui/TranscriptView.tsx"
import { Composer, type ComposerHandle } from "./ui/Composer.tsx"

export interface AppStartOptions {
  cwd: string
  serverUrl?: string
  resumeSessionId?: string
  initialMode?: Mode
  initialScope?: Scope
  forceLogin?: boolean
}

let msgCounter = 0
function nextId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${++msgCounter}`
}

const HELP_TEXT = [
  "Persona Code commands (type / for commands, @ for project files):",
  "  /effort [level]        Open Effort & Ultra picker or set effort",
  "  /ultra [on|off|status] Toggle Ultra mode (parallel background workers)",
  "  /mode [plan|execute]   Switch between Plan (read-only) and Execute (Shift+Tab)",
  "  /scope [strict|expanded] Toggle project-CWD sandbox vs. full-machine path access",
  "  /perm [ask|auto-edits|yolo] Set local tool approval policy",
  "  /presets               Choose a Persona model routing preset for this device",
  "  /sessions              Browse and resume previous Persona Code sessions",
  "  /new                   Start a fresh session in this directory",
  "  /clear                 Clear conversation history in the current session",
  "  /stop                  Abort the currently running response",
  "  /theme [lumina|oled]   Switch between Lumina Glass and OLED True Black",
  "  /sidebar               Toggle optional right context rail (Ctrl+B)",
  "  /expand                Toggle collapsed/expanded read tool groups (Ctrl+O)",
  "  /thinking              Show/hide model reasoning traces",
  "  /init                  Scaffold a PERSONA.md in this project",
  "  /update                Check and install the latest Persona Code release",
  "  /logout                Revoke this device token and sign out",
  "  /quit                  Exit Persona Code (or press Ctrl+C twice)",
  "",
  "Shortcuts:",
  "  Enter send · Shift+Enter / Alt+Enter / Ctrl+J newline · Shift+Tab plan/execute",
  "  PgUp/PgDn or Ctrl+U/D scroll · Ctrl+O expand tools · Ctrl+B sidebar · Esc abort",
].join("\n")

export function App(props: AppStartOptions) {
  const renderer = useRenderer()
  const dims = useTerminalDimensions()

  const initialConfig = loadConfig()
  if (props.serverUrl) initialConfig.serverUrl = props.serverUrl

  const [config, setConfig] = createSignal<PersonaCodeConfig>(initialConfig)
  const [signedIn, setSignedIn] = createSignal<boolean>(
    !props.forceLogin && Boolean(initialConfig.deviceToken && initialConfig.username),
  )

  const [themeName, setThemeName] = createSignal<"lumina" | "oled">(initialConfig.theme || "oled")
  const theme = createMemo(() => getTheme(themeName()))
  const markdownStyle = createMemo(() => {
    const s = createMarkdownSyntaxStyle(theme(), renderer)
    onCleanup(() => {
      try {
        s.destroy()
      } catch {
        // ignore cleanup race
      }
    })
    return s
  })
  const markdownBlockRenderer = createMemo(() => createMarkdownBlockRenderer(theme(), renderer))

  const [mode, setMode] = createSignal<Mode>(props.initialMode || "execute")
  const [scope, setScope] = createSignal<Scope>(props.initialScope || "strict")
  const [permMode, setPermMode] = createSignal<PermissionMode>(initialConfig.permissionMode || "yolo")
  const [ultraMode, setUltraMode] = createSignal<boolean>(false)
  const [effortLevel, setEffortLevel] = createSignal<EffortLevel>("auto")
  const [agentName, setAgentName] = createSignal<string>("Persona")
  const [presetName, setPresetName] = createSignal<string | null>(null)
  const [showSidebar, setShowSidebar] = createSignal<boolean>(false)
  const [showThinking, setShowThinking] = createSignal<boolean>(false)
  const [expandTools, setExpandTools] = createSignal<boolean>(false)

  const [phase, setPhase] = createSignal<AgentPhase>("idle")
  const [statusNote, setStatusNote] = createSignal<string>("Ready")
  const [orbTick, setOrbTick] = createSignal<number>(0)
  const [projectRev, setProjectRev] = createSignal<number>(0)

  const initialSessionId =
    props.resumeSessionId ||
    initialConfig.lastSessionByProject?.[props.cwd] ||
    generateSessionId(initialConfig.username || "user", props.cwd)

  const [sessionId, setSessionId] = createSignal<string>(initialSessionId)
  const [messages, setMessages] = createSignal<ChatItem[]>([])
  const [inputValue, setInputValue] = createSignal<string>("")
  const [inputHistory, setInputHistory] = createSignal<string[]>([])
  const [historyCursor, setHistoryCursor] = createSignal<number>(-1)
  const [historyDraft, setHistoryDraft] = createSignal<string>("")
  const [recentTools, setRecentTools] = createSignal<Array<{ id: string; name: string; status: string; summary: string }>>([])
  const [recallLog, setRecallLog] = createSignal<string[]>([])

  // Overlays
  const [pendingApproval, setPendingApproval] = createSignal<PendingApproval | null>(null)
  const [pendingAskUser, setPendingAskUser] = createSignal<AskUserFrame | null>(null)
  const [pendingPlanQuestions, setPendingPlanQuestions] = createSignal<PlanQuestion[] | null>(null)
  const [planReadyOpen, setPlanReadyOpen] = createSignal<boolean>(false)
  const [sessionPicker, setSessionPicker] = createSignal<SessionSummary[] | null>(null)
  const [presetPicker, setPresetPicker] = createSignal<RoutingPreset[] | null>(null)
  const [effortPickerOpen, setEffortPickerOpen] = createSignal<boolean>(false)

  // Autocomplete popover state
  const [completionIndex, setCompletionIndex] = createSignal<number>(0)
  const [completionsDismissed, setCompletionsDismissed] = createSignal<boolean>(false)

  // Imperative handles
  let scrollRef: ScrollBoxRenderable | undefined
  let composerHandle: ComposerHandle | undefined

  // Transient UI timers
  let statusToastTimer: ReturnType<typeof setTimeout> | null = null
  let exitArmedAt = 0
  let exiting = false

  const flashStatus = (msg: string, durationMs = 2000) => {
    setStatusNote(msg)
    if (statusToastTimer) clearTimeout(statusToastTimer)
    statusToastTimer = setTimeout(() => {
      statusToastTimer = null
      if (statusNote() === msg) {
        setStatusNote(phase() === "idle" ? "Ready" : phase() === "offline" ? "Offline" : statusNote())
      }
    }, durationMs)
  }

  const projectInfo = createMemo(() => {
    projectRev()
    return getCachedProjectSummary(props.cwd)
  })

  const hasOverlay = createMemo(
    () =>
      Boolean(
        pendingApproval() ||
          pendingAskUser() ||
          pendingPlanQuestions() ||
          planReadyOpen() ||
          sessionPicker() ||
          presetPicker() ||
          effortPickerOpen(),
      ),
  )

  const slashCompletions = createMemo(() => {
    if (hasOverlay() || completionsDismissed()) return []
    const val = inputValue()
    // Only show slash menu on single-line slash inputs
    if (val.includes("\n")) return []
    return getSlashCompletions(val).slice(0, 6)
  })

  const atFileMatch = createMemo(() => {
    if (hasOverlay() || completionsDismissed()) return null
    if (slashCompletions().length > 0) return null
    return getAtFileCompletions(inputValue(), projectInfo().tree, 6)
  })

  const fileCompletions = createMemo(() => atFileMatch()?.items ?? [])

  const activeCompletionCount = createMemo(() => {
    const sc = slashCompletions().length
    return sc > 0 ? sc : fileCompletions().length
  })

  const clampedCompletionIndex = createMemo(() => {
    const count = activeCompletionCount()
    if (!count) return 0
    return Math.max(0, Math.min(completionIndex(), count - 1))
  })

  const onComposerChange = (val: string) => {
    setInputValue(val)
    setCompletionsDismissed(false)
    setCompletionIndex(0)
    if (val.length > 0) exitArmedAt = 0
  }

  const executor = new LocalToolExecutor(props.cwd, scope())
  const contextTracker = new ProjectContextTracker()
  const allowedToolsForSession = new Set<string>()
  const pendingApprovalResolvers = new Map<string, (allowed: boolean, remember?: boolean) => void>()

  let client: PersonaClient | null = null
  let activeAssistantId: string | null = null
  let planStage: "router1" | "research" | "router2" | "building" = "router1"

  // Host + OSC 52 clipboard service for mouse drag-to-copy
  const clipboard = (() => {
    try {
      return createClipboard({
        host: createHostClipboard(),
        terminal: createRendererClipboardAdapter(renderer),
      })
    } catch {
      return null
    }
  })()

  useSelectionHandler((selection) => {
    if (!selection.isActive || selection.isDragging) return
    const text = selection.getSelectedText()
    if (!text) return
    const clearSel = () => {
      try {
        renderer.clearSelection()
      } catch {
        // ignore
      }
    }
    if (clipboard) {
      void clipboard
        .writeText(text, { destination: "best-available" })
        .then(() => {
          flashStatus("Copied to clipboard", 1800)
        })
        .catch(() => {
          try {
            renderer.copyToClipboardOSC52(text)
            flashStatus("Copied to clipboard", 1800)
          } catch {
            // ignore
          }
        })
        .finally(clearSel)
    } else {
      try {
        renderer.copyToClipboardOSC52(text)
        flashStatus("Copied to clipboard", 1800)
      } catch {
        // ignore
      }
      clearSel()
    }
  })

  const finalizeActiveAssistantBeforeTool = () => {
    const id = activeAssistantId
    if (!id) return
    activeAssistantId = null
    setMessages((prev) => {
      const target = prev.find((m) => m.id === id)
      if (!target) return prev
      const hasContent = Boolean(target.text.trim() || (showThinking() && target.thinking?.trim()))
      if (!hasContent) {
        return prev.filter((m) => m.id !== id)
      }
      return prev.map((m) => (m.id === id ? { ...m, streaming: false } : m))
    })
  }

  const pushMessage = (item: ChatItem) => {
    setMessages((prev) => [...prev, item])
  }

  const pushSystem = (text: string) => {
    pushMessage({ id: nextId("sys"), role: "system", text, ts: Date.now() })
  }

  const updateConfig = (patch: Partial<PersonaCodeConfig>) => {
    const next: PersonaCodeConfig = { ...config(), ...patch }
    setConfig(next)
    try {
      saveConfig(next)
    } catch {
      // non-fatal
    }
    return next
  }

  const recordTool = (id: string, name: string, status: string, summary: string) => {
    setRecentTools((prev) => {
      const idx = prev.findIndex((t) => t.id === id)
      const next = [...prev]
      if (idx >= 0) next[idx] = { id, name, status, summary }
      else next.push({ id, name, status, summary })
      return next.slice(-14)
    })
  }

  const quit = async () => {
    if (exiting) return
    exiting = true
    const resumeId = signedIn() ? sessionId() : null
    try {
      client?.close(sessionId())
      executor.cleanup()
      if (statusToastTimer) clearTimeout(statusToastTimer)
      await clipboard?.dispose().catch(() => {})
    } catch {
      // ignore teardown errors
    }
    try {
      renderer.destroy()
      await renderer.closed
    } catch {
      // ignore
    }
    if (resumeId) {
      process.stdout.write(`\nPersona Code session ended.\nResume anytime with: persona -r ${resumeId}\n`)
    }
    process.exit(0)
  }

  const handleToolRequest = async (req: ToolRequestFrame) => {
    if (!client) return
    client.sendToolAck(req.id)

    const label = friendlyToolLabel(req.name, req.input || {}, props.cwd)
    const summary = label.target ? `${label.verb} ${label.target}` : label.verb
    const dangerous = isDangerousToolCall(req.name, req.input || {})
    const msgId = nextId("tool")
    const startedAt = Date.now()

    setPhase("tool")
    setStatusNote(`${label.verb}…`)
    finalizeActiveAssistantBeforeTool()
    recordTool(req.id, req.name, "running", summary)
    pushMessage({
      id: msgId,
      role: "tool",
      text: "",
      ts: startedAt,
      tool: {
        id: req.id,
        name: req.name,
        summary,
        status: "pending",
        origin: req.origin,
        startedAt,
        isReadOnly: label.isReadOnly,
      },
    })

    const updateToolItem = (patch: Partial<NonNullable<ChatItem["tool"]>>) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === msgId && m.tool ? { ...m, tool: { ...m.tool, ...patch } } : m)),
      )
    }

    if (needsApproval(req.name, req.input || {}, permMode(), allowedToolsForSession)) {
      updateToolItem({ status: "awaiting" })
      recordTool(req.id, req.name, "awaiting", summary)
      setStatusNote(`Awaiting approval: ${label.verb}`)
      client.sendToolAwaitingApproval(req.id, req.name, summary, dangerous)

      const decision = await new Promise<{ allowed: boolean; remember: boolean }>((resolve) => {
        const done = (allowed: boolean, remember = false) => {
          pendingApprovalResolvers.delete(req.id)
          if (pendingApproval()?.id === req.id) setPendingApproval(null)
          resolve({ allowed, remember })
        }
        pendingApprovalResolvers.set(req.id, done)
        setPendingApproval({
          id: req.id,
          name: req.name,
          summary,
          detail: detailToolCall(req.name, req.input || {}),
          dangerous,
          origin: req.origin,
          resolve: done,
        })
      })

      client.sendToolApprovalResolved(req.id, req.name, decision.allowed)
      if (!decision.allowed) {
        updateToolItem({ status: "denied", durationMs: Date.now() - startedAt })
        recordTool(req.id, req.name, "denied", summary)
        client.sendToolResult(req.id, { error: `Tool "${req.name}" denied by user.` })
        setPhase("thinking")
        setStatusNote("Thinking…")
        return
      }
      if (decision.remember && !dangerous) {
        allowedToolsForSession.add(req.name)
      }
    }

    const beforeSnap = captureToolDiffBefore(props.cwd, scope(), req.name, req.input || {})

    updateToolItem({ status: "running" })
    recordTool(req.id, req.name, "running", summary)
    const result = await executor.execute(req.name, req.input || {})
    const durationMs = Date.now() - startedAt
    const hasError = typeof result.error === "string" && result.error.length > 0

    let diffPatch: string | undefined
    let linesAdded: number | undefined
    let linesRemoved: number | undefined

    if (!hasError) {
      const afterDiff = computeToolDiffAfter(beforeSnap, req.name, req.input || {}, result)
      if (afterDiff) {
        if ("rawPatch" in afterDiff) {
          const stats = countPatchStats(afterDiff.rawPatch)
          linesAdded = stats.added
          linesRemoved = stats.removed
          if (isValidSingleFileUnifiedDiff(afterDiff.rawPatch)) {
            diffPatch = afterDiff.rawPatch
          }
        } else {
          const relPath = path.relative(props.cwd, afterDiff.filePath)
          const displayPath = relPath && !relPath.startsWith("..") && !path.isAbsolute(relPath)
            ? relPath
            : afterDiff.filePath
          const built = buildUnifiedDiff(displayPath, afterDiff.oldText, afterDiff.newText)
          if (built.patch) {
            diffPatch = built.patch
            linesAdded = built.added
            linesRemoved = built.removed
          }
        }
      }
      if (req.name === "write_file" || req.name === "edit_file" || req.name === "patch_file" || req.name === "exec") {
        // Refresh cached branch/tree lazily on mutating operations
        getCachedProjectSummary(props.cwd, true)
        setProjectRev((r) => r + 1)
      }
    }

    const preview = hasError
      ? String(result.error).slice(0, 160)
      : diffPatch
        ? undefined
        : req.name === "patch_file" && (linesAdded || linesRemoved)
          ? `Applied patch (+${linesAdded ?? 0} -${linesRemoved ?? 0})`
          : typeof result.output === "string" && result.output.trim()
            ? result.output.trim().split("\n").slice(0, 2).join("\n").slice(0, 220)
            : typeof result.content === "string" && req.name === "read_file"
              ? `${result.content.split("\n").length} lines`
              : result.count !== undefined
                ? `${result.count} item(s)`
                : result.bytes !== undefined
                  ? `${result.bytes} bytes`
                  : undefined

    updateToolItem({
      status: hasError ? "error" : "done",
      outputPreview: preview,
      durationMs,
      diff: diffPatch,
      linesAdded,
      linesRemoved,
    })
    recordTool(req.id, req.name, hasError ? "error" : "done", summary)
    client.sendToolResult(req.id, result)
    setPhase("thinking")
    setStatusNote("Thinking…")
  }

  const sendMessage = (content: string, displayText?: string) => {
    const trimmed = content.trim()
    if (!trimmed || !client || !client.connected) return

    const { payload: pcPayload, full: pcFull } = contextTracker.nextForTurn({
      sessionId: sessionId(),
      cwd: props.cwd,
      mode: mode(),
      scope: scope(),
      supportsDelta: client.supportsProjectContextDelta,
    })
    client.setSessionMeta({
      sessionId: sessionId(),
      userName: config().username || "user",
      cwd: props.cwd,
      projectContext: pcFull,
    })
    pushMessage({
      id: nextId("usr"),
      role: "user",
      text: displayText ?? trimmed,
      ts: Date.now(),
    })

    setPhase("thinking")
    setStatusNote(mode() === "plan" ? "Planning…" : "Thinking…")

    client.sendChat({
      sessionId: sessionId(),
      content: trimmed,
      displayText: displayText ?? trimmed,
      userName: config().username || "user",
      cwd: props.cwd,
      projectContext: pcPayload,
    })
  }

  const connectClient = async (cfg: PersonaCodeConfig, initialWsTicket?: string) => {
    if (!cfg.deviceToken) return
    client?.close()

    const sid = sessionId()
    const pc = gatherProjectContext(props.cwd, mode(), scope())
    contextTracker.markFullRefreshNeeded()
    setPhase("connecting")
    setStatusNote("Connecting…")

    const nextClient = new PersonaClient(cfg.serverUrl, cfg.deviceToken, {
      onOpen: () => {
        const freshPc = gatherProjectContext(props.cwd, mode(), scope())
        contextTracker.seedFromSessionStart(sessionId(), freshPc)
        nextClient.setSessionMeta({
          sessionId: sessionId(),
          userName: cfg.username || "user",
          cwd: props.cwd,
          projectContext: freshPc,
        })
        setPhase("idle")
        setStatusNote("Ready")
        setPresetName(nextClient.routing.preset || null)
        setProjectRev((r) => r + 1)
        updateConfig({
          lastSessionByProject: {
            ...(config().lastSessionByProject || {}),
            [props.cwd]: sessionId(),
          },
        })
        nextClient.requestHistory(sessionId())
      },
      onClose: (code, reason) => {
        contextTracker.markFullRefreshNeeded()
        if (code === 4001) {
          setPhase("offline")
          setStatusNote("Session expired — run /logout")
          pushSystem("Session token expired (4001). Run /logout to sign in again.")
        } else {
          setPhase("connecting")
          setStatusNote(`Reconnecting… (${reason || code})`)
        }
      },
      onError: (err) => {
        setStatusNote(`Connection issue: ${err}`)
      },
      onCapabilities: (caps) => {
        if (caps.agentDisplayName) setAgentName(caps.agentDisplayName)
      },
      onChatStart: () => {
        activeAssistantId = null
        setPhase("thinking")
        setStatusNote(mode() === "plan" ? "Planning…" : "Thinking…")
      },
      onChatThinking: (delta) => {
        setPhase("thinking")
        setStatusNote("Reasoning…")
        if (!showThinking()) return
        if (!activeAssistantId) {
          activeAssistantId = nextId("asst")
          pushMessage({
            id: activeAssistantId,
            role: "assistant",
            text: "",
            thinking: delta,
            ts: Date.now(),
            streaming: true,
          })
          return
        }
        const id = activeAssistantId
        setMessages((prev) =>
          prev.map((m) => (m.id === id ? { ...m, thinking: (m.thinking || "") + delta } : m)),
        )
      },
      onChatDelta: (delta) => {
        setPhase("streaming")
        setStatusNote("Streaming…")
        if (!activeAssistantId) {
          activeAssistantId = nextId("asst")
          pushMessage({
            id: activeAssistantId,
            role: "assistant",
            text: delta,
            ts: Date.now(),
            streaming: true,
          })
          return
        }
        const id = activeAssistantId
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, text: m.text + delta } : m)))
      },
      onChatTool: (tool) => {
        finalizeActiveAssistantBeforeTool()
        setPhase("tool")
        setStatusNote(`Tool: ${tool}`)
      },
      onChatStatus: (status, payload) => {
        if (status === "interjected") {
          setStatusNote("Follow-up interjected")
        } else if (status === "stopping") {
          setStatusNote("Stopping…")
        } else if (status === "compaction-start") {
          setPhase("learning")
          setStatusNote("Compacting history…")
        } else if (status === "compaction-done" || status === "context_overflow_retry") {
          contextTracker.markFullRefreshNeeded()
          setStatusNote("History compacted")
        } else if (status === "learning" || status === "distilling") {
          setPhase("learning")
          setStatusNote("Updating graph…")
        } else if (typeof payload.message === "string") {
          setStatusNote(payload.message)
        }
      },
      onChatDone: (payload) => {
        const finalId = activeAssistantId
        activeAssistantId = null
        batch(() => {
          setPhase("idle")
          setStatusNote("Ready")
          if (finalId) {
            setMessages((prev) => {
              const target = prev.find((m) => m.id === finalId)
              const resolvedText = payload.text || target?.text || ""
              if (!resolvedText.trim() && !(showThinking() && target?.thinking?.trim())) {
                return prev.filter((m) => m.id !== finalId)
              }
              return prev.map((m) =>
                m.id === finalId
                  ? {
                      ...m,
                      text: resolvedText,
                      streaming: false,
                      meta: {
                        iterations: payload.iterations,
                        tokensIn: payload.usage?.input_tokens,
                        tokensOut: payload.usage?.output_tokens,
                      },
                    }
                  : m,
              )
            })
          } else if (payload.text) {
            pushMessage({
              id: nextId("asst"),
              role: "assistant",
              text: payload.text,
              ts: Date.now(),
              streaming: false,
              meta: {
                iterations: payload.iterations,
                tokensIn: payload.usage?.input_tokens,
                tokensOut: payload.usage?.output_tokens,
              },
            })
          }
        })

        // Plan-mode 3-stage state machine
        if (mode() === "plan" && payload.text) {
          const parsed = parsePlanSentinels(payload.text)
          if (parsed.questions?.length) {
            setPendingPlanQuestions(parsed.questions)
          } else if (parsed.noInterviewNeeded) {
            planStage = "research"
            setStatusNote("Plan: entering research phase…")
            sendMessage("[RESEARCH] continue", "→ [Plan] Starting research phase")
          } else if (parsed.researchDone) {
            planStage = "router2"
            setStatusNote("Plan: reviewing research findings…")
            sendMessage("[REVIEW] continue", "→ [Plan] Reviewing findings")
          } else if (parsed.noFollowupQuestions) {
            planStage = "building"
            setStatusNote("Plan: drafting implementation plan…")
            sendMessage("[BUILD_PLAN] continue", "→ [Plan] Drafting final plan")
          } else if (parsed.planReady) {
            setPlanReadyOpen(true)
          }
        }
      },
      onChatError: (error) => {
        finalizeActiveAssistantBeforeTool()
        setPhase("idle")
        setStatusNote("Error")
        pushSystem(`✕ ${error}`)
      },
      onChatCleared: () => {
        setMessages([])
        setRecentTools([])
        pushSystem("Conversation history cleared.")
      },
      onChatHistory: (history) => {
        if (!history.length || messages().length > 0) return
        setMessages(
          history.map((h) => ({
            id: nextId("hist"),
            role: h.role === "assistant" ? "assistant" : "user",
            text: h.text,
            ts: h.ts ? Number(h.ts) : Date.now(),
          })),
        )
      },
      onToolRequest: (req) => {
        void handleToolRequest(req)
      },
      onToolApprovalResolved: (id, allowed) => {
        const resolver = pendingApprovalResolvers.get(id)
        if (resolver) resolver(allowed, false)
      },
      onAskUser: (frame) => {
        setPendingAskUser(frame)
      },
      onAskUserCancelled: (qid) => {
        if (pendingAskUser()?.qid === qid) setPendingAskUser(null)
      },
      onGraphEvent: (evt) => {
        const op = String(evt.op || "recall")
        const summary = typeof evt.query === "string" ? `${op}: ${evt.query}` : op
        setRecallLog((prev) => [...prev.slice(-7), summary])
        if (op === "recall:start") {
          setPhase("learning")
          setStatusNote("Recalling graph…")
        }
      },
      onUltraMode: (enabled, err) => {
        setUltraMode(enabled)
        if (err) pushSystem(`Ultra mode: ${err}`)
      },
      onEffortMode: (level, err) => {
        const norm = normalizeEffortArg(level) || "auto"
        setEffortLevel(norm)
        if (err) pushSystem(`Effort: ${err}`)
      },
      onPermQuery: (replyTo) => {
        nextClient.sendPermMode(permMode(), replyTo)
      },
    })

    nextClient.setSessionMeta({
      sessionId: sid,
      userName: cfg.username || "user",
      cwd: props.cwd,
      projectContext: pc,
    })
    client = nextClient
    await nextClient.connect(initialWsTicket)
  }

  const handleSlashCommand = async (raw: string) => {
    const parts = raw.trim().split(/\s+/)
    const cmd = parts[0].toLowerCase()
    const arg = parts.slice(1).join(" ").trim()

    switch (cmd) {
      case "/help":
      case "/?":
        pushSystem(HELP_TEXT)
        return

      case "/effort": {
        if (!arg) {
          setEffortPickerOpen(true)
          return
        }
        if (arg.toLowerCase() === "status") {
          pushSystem(`Effort: ${effortLevel()} · Ultra: ${ultraMode() ? "ON" : "off"}`)
          return
        }
        const parsed = normalizeEffortArg(arg)
        if (!parsed) {
          pushSystem(`Unknown effort "${arg}". Choose: auto, off, low, medium, high, max (or run /effort with no args).`)
          return
        }
        setEffortLevel(parsed)
        client?.sendEffortLevel(sessionId(), parsed)
        pushSystem(`Reasoning effort set to ${parsed === "auto" ? "auto (model default)" : parsed}.`)
        return
      }

      case "/ultra": {
        const a = arg.toLowerCase()
        if (a === "status") {
          pushSystem(`Ultra mode is ${ultraMode() ? "ON" : "OFF"}.`)
          return
        }
        const next =
          a === "on" || a === "true" || a === "1"
            ? true
            : a === "off" || a === "false" || a === "0"
              ? false
              : !ultraMode()
        setUltraMode(next)
        client?.sendUltraMode(sessionId(), next)
        pushSystem(
          next
            ? "Ultra mode ON — Persona will coordinate parallel background workers for complex tasks."
            : "Ultra mode OFF — back to standard single-agent execution.",
        )
        return
      }

      case "/mode": {
        const next: Mode =
          arg === "plan" ? "plan" : arg === "execute" ? "execute" : mode() === "execute" ? "plan" : "execute"
        setMode(next)
        planStage = "router1"
        pushSystem(`Mode set to ${next.toUpperCase()}.`)
        return
      }

      case "/scope": {
        const next: Scope =
          arg === "expanded" ? "expanded" : arg === "strict" ? "strict" : scope() === "strict" ? "expanded" : "strict"
        setScope(next)
        executor.setScope(next)
        pushSystem(
          next === "expanded"
            ? "Scope set to EXPANDED (file & shell tools may access paths outside the project root)."
            : `Scope set to STRICT (sandboxed to ${props.cwd}).`,
        )
        return
      }

      case "/perm": {
        const valid: PermissionMode[] = ["ask", "auto-edits", "yolo"]
        const next: PermissionMode = valid.includes(arg as PermissionMode)
          ? (arg as PermissionMode)
          : valid[(valid.indexOf(permMode()) + 1) % valid.length]
        setPermMode(next)
        updateConfig({ permissionMode: next })
        client?.sendPermMode(next)
        pushSystem(`Permission mode set to "${next}".`)
        return
      }

      case "/theme": {
        const next: "lumina" | "oled" =
          arg === "oled" ? "oled" : arg === "lumina" ? "lumina" : themeName() === "lumina" ? "oled" : "lumina"
        setThemeName(next)
        updateConfig({ theme: next })
        pushSystem(`Theme switched to ${next === "oled" ? "OLED True Black" : "Lumina Glass"}.`)
        return
      }

      case "/sidebar":
        setShowSidebar(!showSidebar())
        return

      case "/expand": {
        const next = !expandTools()
        setExpandTools(next)
        flashStatus(next ? "Tool groups expanded" : "Tool groups collapsed", 1600)
        return
      }

      case "/thinking":
        setShowThinking(!showThinking())
        pushSystem(`Reasoning trace ${showThinking() ? "shown" : "hidden"}.`)
        return

      case "/clear":
        contextTracker.markFullRefreshNeeded()
        client?.sendClear(sessionId())
        return

      case "/stop":
        client?.sendStop(sessionId())
        setPhase("idle")
        setStatusNote("Aborted")
        return

      case "/new": {
        const prevSid = sessionId()
        client?.sendSessionEnd(prevSid)
        const fresh = generateSessionId(config().username || "user", props.cwd)
        setSessionId(fresh)
        setMessages([])
        setRecentTools([])
        planStage = "router1"
        updateConfig({
          lastSessionByProject: {
            ...(config().lastSessionByProject || {}),
            [props.cwd]: fresh,
          },
        })
        const freshPc = gatherProjectContext(props.cwd, mode(), scope())
        contextTracker.seedFromSessionStart(fresh, freshPc)
        client?.setSessionMeta({
          sessionId: fresh,
          userName: config().username || "user",
          cwd: props.cwd,
          projectContext: freshPc,
        })
        client?.sendSessionStart({
          sessionId: fresh,
          userName: config().username || "user",
          cwd: props.cwd,
          projectContext: freshPc,
        })
        pushSystem(`Started new session: ${fresh}`)
        return
      }

      case "/sessions": {
        const tok = config().deviceToken
        if (!tok) return
        setStatusNote("Loading sessions…")
        const list = await fetchSessions(config().serverUrl, tok)
        setStatusNote("Ready")
        setSessionPicker(list)
        return
      }

      case "/presets": {
        const tok = config().deviceToken
        if (!tok) return
        setStatusNote("Loading presets…")
        const data = await fetchRoutingPresets(config().serverUrl, tok)
        setStatusNote("Ready")
        if (!data) {
          pushSystem("Could not fetch routing presets from server.")
          return
        }
        setPresetName(data.current.preset)
        setPresetPicker(data.presets)
        return
      }

      case "/init": {
        const target = `${props.cwd}${process.platform === "win32" ? "\\" : "/"}PERSONA.md`
        const res = await executor.execute("write_file", {
          path: target,
          content: [
            `# ${projectInfo().project}`,
            "",
            "## Project Conventions",
            "- Describe key build, test, and lint commands here.",
            "- Add architecture notes and conventions Persona should follow.",
            "",
          ].join("\n"),
        })
        if (res.error) pushSystem(`Failed to scaffold PERSONA.md: ${res.error}`)
        else pushSystem(`Created ${target}`)
        return
      }

      case "/update":
      case "/upgrade": {
        setStatusNote("Checking for updates…")
        const res = await performSelfUpdate(config().serverUrl, (msg) => setStatusNote(msg))
        setStatusNote(res.ok ? (res.updated ? `Updated to v${res.version} — restart persona` : "Up to date") : "Update failed")
        pushSystem(res.message)
        return
      }

      case "/logout": {
        const cfg = config()
        client?.close(sessionId())
        client = null
        if (cfg.deviceToken) {
          await revokeDeviceToken(cfg.serverUrl, cfg.deviceToken)
        }
        const cleared = clearCredentials(cfg)
        setConfig(cleared)
        setMessages([])
        setSignedIn(false)
        return
      }

      case "/quit":
      case "/exit":
        void quit()
        return

      default:
        pushSystem(`Unknown command "${cmd}". Type /help for available commands.`)
    }
  }

  const clearComposer = () => {
    composerHandle?.clear()
    setInputValue("")
    setCompletionsDismissed(false)
    setCompletionIndex(0)
    setHistoryCursor(-1)
    setHistoryDraft("")
  }

  const applyAtFileCompletion = (item: { insertText: string; isDir: boolean }) => {
    const match = atFileMatch()
    if (!match) return
    const cur = inputValue()
    const suffix = item.isDir ? "" : " "
    const nextText = `${cur.slice(0, match.tokenStart)}${item.insertText}${suffix}`
    composerHandle?.setText(nextText)
    setCompletionIndex(0)
    if (!item.isDir) setCompletionsDismissed(true)
  }

  const handleAcceptCompletion = () => {
    const sItems = slashCompletions()
    if (sItems.length > 0) {
      const selected = sItems[clampedCompletionIndex()]
      if (!selected) return
      const trimmedRaw = inputValue().trim()
      const firstSpace = trimmedRaw.indexOf(" ")
      if (firstSpace > 0) {
        const typedCmd = trimmedRaw.slice(0, firstSpace).toLowerCase()
        if (selected.insertText.toLowerCase().startsWith(typedCmd + " ")) {
          clearComposer()
          setInputHistory((prev) => [selected.insertText, ...prev.slice(0, 49)])
          void handleSlashCommand(selected.insertText)
          return
        }
        const raw = trimmedRaw
        clearComposer()
        setInputHistory((prev) => [raw, ...prev.slice(0, 49)])
        void handleSlashCommand(raw)
        return
      }
      clearComposer()
      setInputHistory((prev) => [selected.insertText, ...prev.slice(0, 49)])
      void handleSlashCommand(selected.insertText)
      return
    }

    const fItems = fileCompletions()
    if (fItems.length > 0) {
      const selected = fItems[clampedCompletionIndex()]
      if (selected) applyAtFileCompletion(selected)
    }
  }

  const handleCompletionTab = () => {
    const sItems = slashCompletions()
    if (sItems.length > 0) {
      const picked = sItems[clampedCompletionIndex()]
      if (!picked) return
      const hasArgs = !picked.insertText.includes(" ") && Boolean(picked.argsHint)
      composerHandle?.setText(hasArgs ? `${picked.insertText} ` : picked.insertText)
      setCompletionIndex(0)
      return
    }
    const fItems = fileCompletions()
    if (fItems.length > 0) {
      const picked = fItems[clampedCompletionIndex()]
      if (picked) applyAtFileCompletion(picked)
    }
  }

  const handleCompletionMove = (delta: -1 | 1) => {
    const count = activeCompletionCount()
    if (!count) return
    setCompletionIndex((clampedCompletionIndex() + delta + count) % count)
  }

  const handleHistoryPrev = () => {
    const hist = inputHistory()
    if (!hist.length) return
    const curIdx = historyCursor()
    if (curIdx === -1) {
      setHistoryDraft(inputValue())
    }
    const nextIdx = Math.min(curIdx + 1, hist.length - 1)
    setHistoryCursor(nextIdx)
    composerHandle?.setText(hist[nextIdx]!)
    setCompletionsDismissed(true)
  }

  const handleHistoryNext = () => {
    const hist = inputHistory()
    const curIdx = historyCursor()
    if (curIdx < 0) return
    if (curIdx === 0) {
      setHistoryCursor(-1)
      composerHandle?.setText(historyDraft())
      setCompletionsDismissed(true)
      return
    }
    const nextIdx = curIdx - 1
    setHistoryCursor(nextIdx)
    composerHandle?.setText(hist[nextIdx]!)
    setCompletionsDismissed(true)
  }

  const handleSubmit = (raw: string, displayText?: string) => {
    const value = raw.trim()
    const display = displayText?.trim() || undefined
    clearComposer()
    if (!value) return

    const histEntry = display ?? value
    setInputHistory((prev) => (prev[0] === histEntry ? prev : [histEntry, ...prev.slice(0, 49)]))

    if (value.startsWith("/") && !value.includes("\n") && !display) {
      void handleSlashCommand(value)
      return
    }
    if (!client?.connected) {
      pushSystem("Not connected to Persona yet — waiting for reconnection…")
      return
    }
    sendMessage(value, display)
  }

  const onLoginSuccess = (res: LoginSuccess) => {
    const updated = updateConfig({
      serverUrl: res.serverUrl,
      username: res.username,
      deviceToken: res.deviceToken,
      deviceId: res.deviceId,
      authMethod: res.authMethod,
    })
    const sid = props.resumeSessionId || generateSessionId(res.username, props.cwd)
    setSessionId(sid)
    setSignedIn(true)
    void connectClient(updated, res.wsTicket)
  }

  // Only tick the orb animation when busy (zero idle CPU churn)
  createEffect(() => {
    const p = phase()
    const busy = p === "thinking" || p === "streaming" || p === "tool" || p === "learning" || p === "connecting"
    if (!busy) return
    const anim = setInterval(() => setOrbTick((t) => (t + 1) % ORB_FRAMES.length), 180)
    onCleanup(() => clearInterval(anim))
  })

  onMount(() => {
    // Bridge stdout resize events on Windows (where SIGWINCH does not fire)
    const onStdoutResize = () => {
      const cols = process.stdout.columns
      const rows = process.stdout.rows
      if (typeof cols === "number" && typeof rows === "number" && cols > 0 && rows > 0) {
        try {
          renderer.requestResize(cols, rows)
        } catch {
          // ignore
        }
      }
    }
    if (process.platform === "win32") {
      process.stdout.on("resize", onStdoutResize)
    }

    onCleanup(() => {
      if (process.platform === "win32") {
        process.stdout.off("resize", onStdoutResize)
      }
      if (statusToastTimer) clearTimeout(statusToastTimer)
      client?.close(sessionId())
      executor.cleanup()
      void clipboard?.dispose().catch(() => {})
    })

    if (signedIn()) {
      void connectClient(config())
    }

    // Silent background update check
    void checkForUpdate(config().serverUrl).then((res) => {
      if (res.updateAvailable && res.latestVersion) {
        pushSystem(`Update available: v${res.latestVersion} (current v${res.currentVersion}). Run /update or \`persona update\`.`)
      }
    })
  })

  useKeyboard((key) => {
    if (!signedIn()) return

    // Ctrl+C: dismiss active modal, abort active turn, clear non-empty composer, or double-press to exit
    if (key.ctrl && key.name === "c") {
      if (hasOverlay()) {
        const appr = pendingApproval()
        if (appr) {
          appr.resolve(false, false)
        } else if (pendingAskUser()) {
          setPendingAskUser(null)
        } else if (pendingPlanQuestions()) {
          setPendingPlanQuestions(null)
        } else if (planReadyOpen()) {
          setPlanReadyOpen(false)
        } else if (sessionPicker()) {
          setSessionPicker(null)
        } else if (presetPicker()) {
          setPresetPicker(null)
        } else if (effortPickerOpen()) {
          setEffortPickerOpen(false)
        }
        exitArmedAt = 0
        return
      }
      if (phase() === "thinking" || phase() === "streaming" || phase() === "tool") {
        client?.sendStop(sessionId())
        setPhase("idle")
        flashStatus("Aborted", 1800)
        return
      }
      if (inputValue().length > 0) {
        clearComposer()
        exitArmedAt = 0
        flashStatus("Cleared input", 1200)
        return
      }
      const now = Date.now()
      if (now - exitArmedAt < 1800) {
        void quit()
        return
      }
      exitArmedAt = now
      flashStatus("Press Ctrl+C again to exit", 1800)
      return
    }

    if (hasOverlay()) return

    // Abort active run with Esc (when no completion menu is open and not already handled by Composer)
    if (
      key.name === "escape" &&
      !key.defaultPrevented &&
      activeCompletionCount() === 0 &&
      (phase() === "thinking" || phase() === "streaming" || phase() === "tool")
    ) {
      client?.sendStop(sessionId())
      setPhase("idle")
      flashStatus("Aborted", 1800)
      return
    }

    // Shift+Tab toggles Plan / Execute mode (matches Claude Code; never hijacks regular Tab)
    if (key.name === "tab" && key.shift) {
      const next: Mode = mode() === "execute" ? "plan" : "execute"
      setMode(next)
      planStage = "router1"
      flashStatus(`Mode: ${next.toUpperCase()}`, 1600)
      return
    }

    // Ctrl+O toggles expanded/collapsed read-only tool groups (matches Claude Code)
    if (key.ctrl && key.name === "o") {
      const next = !expandTools()
      setExpandTools(next)
      flashStatus(next ? "Tool groups expanded" : "Tool groups collapsed", 1600)
      return
    }

    // Ctrl+B toggles optional right context rail
    if (key.ctrl && key.name === "b") {
      setShowSidebar(!showSidebar())
      return
    }

    // Transcript keyboard scrolling (PgUp/PgDn, Ctrl+U/Ctrl+D)
    const scrollStep = Math.max(4, Math.floor((dims().height - 6) * 0.7))
    if (key.name === "pageup" || (key.ctrl && key.name === "u")) {
      scrollRef?.scrollBy(-scrollStep)
      return
    }
    if (key.name === "pagedown" || (key.ctrl && key.name === "d")) {
      scrollRef?.scrollBy(scrollStep)
      return
    }
  })

  const wideSidebar = createMemo(() => dims().width >= 108 && showSidebar())
  const mainWidth = createMemo(() => (wideSidebar() ? Math.max(48, dims().width - 31) : dims().width))
  const orbGlyph = createMemo(() =>
    phase() === "idle" ? "◉" : phase() === "offline" ? "○" : ORB_FRAMES[orbTick()],
  )

  return (
    <Show
      when={signedIn()}
      fallback={
        <LoginView
          theme={theme()}
          initialServerUrl={config().serverUrl}
          initialUsername={config().username}
          onSuccess={onLoginSuccess}
          onQuit={() => void quit()}
        />
      }
    >
      <box
        flexDirection="column"
        width="100%"
        height="100%"
        backgroundColor={theme().bg}
      >
        {/* Main workspace: chrome-less full-width transcript + composer (optional Ctrl+B rail) */}
        <box flexDirection="row" flexGrow={1} minHeight={0} width="100%">
          <box flexDirection="column" flexGrow={1} minHeight={0} minWidth={0}>
            <TranscriptView
              messages={messages()}
              theme={theme()}
              username={config().username || "you"}
              agentName={agentName()}
              projectName={projectInfo().project}
              projectCwd={projectInfo().cwd}
              gitBranch={projectInfo().gitBranch}
              mode={mode()}
              scope={scope()}
              effort={effortLevel()}
              ultra={ultraMode()}
              phase={phase()}
              orbGlyph={orbGlyph()}
              statusNote={statusNote()}
              showThinking={showThinking()}
              expandTools={expandTools()}
              contentWidth={mainWidth()}
              markdownStyle={markdownStyle()}
              markdownBlockRenderer={markdownBlockRenderer()}
              scrollRef={(el) => {
                scrollRef = el
              }}
            />

            <Composer
              theme={theme()}
              width={mainWidth()}
              disabled={hasOverlay()}
              slashItems={slashCompletions()}
              fileItems={fileCompletions()}
              completionIndex={clampedCompletionIndex()}
              mode={mode()}
              effort={effortLevel()}
              ultra={ultraMode()}
              scope={scope()}
              phase={phase()}
              statusNote={statusNote()}
              orbFrame={orbTick()}
              projectName={projectInfo().project}
              gitBranch={projectInfo().gitBranch}
              ref={(h) => {
                composerHandle = h
              }}
              onChange={onComposerChange}
              onSubmit={handleSubmit}
              onAcceptCompletion={handleAcceptCompletion}
              onCompletionMove={handleCompletionMove}
              onCompletionTab={handleCompletionTab}
              onCompletionDismiss={() => setCompletionsDismissed(true)}
              onHistoryPrev={handleHistoryPrev}
              onHistoryNext={handleHistoryNext}
            />
          </box>

          {/* Optional Context Rail (Ctrl+B, off by default) */}
          <Show when={wideSidebar()}>
            <box
              flexDirection="column"
              width={30}
              flexShrink={0}
              backgroundColor={theme().bgSidebar}
              border={["left"]}
              borderColor={theme().border}
              padding={1}
              gap={1}
            >
              <box flexDirection="column" flexShrink={0}>
                <text fg={theme().textMuted} attributes={1} wrapMode="none" truncate>
                  PROJECT
                </text>
                <text fg={theme().text} attributes={1} wrapMode="none" truncate>
                  {projectInfo().project}
                </text>
                <text fg={theme().textDim} wrapMode="none" truncate>
                  {projectInfo().projectType}
                  {projectInfo().gitBranch ? ` · ${projectInfo().gitBranch}` : ""}
                </text>
                <text fg={theme().textDim} wrapMode="none" truncate>
                  {truncateSingleLine(props.cwd, 26)}
                </text>
              </box>

              <box flexDirection="column" flexShrink={0}>
                <text fg={theme().textMuted} attributes={1} wrapMode="none" truncate>
                  SESSION
                </text>
                <text fg={theme().textSoft} wrapMode="none" truncate>
                  User: {config().username}
                </text>
                <text fg={theme().textSoft} wrapMode="none" truncate>
                  Perms: {permMode()}
                </text>
                <text fg={theme().textSoft} wrapMode="none" truncate>
                  Effort: {effortLevel()}
                </text>
                <text fg={ultraMode() ? theme().prismAmber : theme().textSoft} wrapMode="none" truncate>
                  Ultra: {ultraMode() ? "ON" : "off"}
                </text>
                <text fg={theme().textSoft} wrapMode="none" truncate>
                  Preset: {presetName() || "server default"}
                </text>
                <text fg={theme().textDim} wrapMode="none" truncate>
                  {projectInfo().os}/{projectInfo().arch} · {projectInfo().localTools.length} tools
                </text>
              </box>

              <box flexDirection="column" flexGrow={1} minHeight={0}>
                <text fg={theme().textMuted} attributes={1} wrapMode="none" truncate>
                  LOCAL TOOLS
                </text>
                <Show
                  when={recentTools().length > 0}
                  fallback={<text fg={theme().textDim}>No local tool calls yet</text>}
                >
                  <For each={recentTools().slice(-10)}>
                    {(t) => (
                      <text wrapMode="none" truncate>
                        <span
                          style={{
                            fg:
                              t.status === "done"
                                ? theme().ok
                                : t.status === "error"
                                  ? theme().bad
                                  : theme().warn,
                          }}
                        >
                          {t.status === "done" ? "✓" : t.status === "error" ? "✕" : "◐"}{" "}
                        </span>
                        <span style={{ fg: theme().textSoft }}>{truncateSingleLine(t.summary, 24)}</span>
                      </text>
                    )}
                  </For>
                </Show>
              </box>

              <Show when={recallLog().length > 0}>
                <box flexDirection="column" flexShrink={0}>
                  <text fg={theme().textMuted} attributes={1} wrapMode="none" truncate>
                    GRAPH RECALL
                  </text>
                  <For each={recallLog().slice(-4)}>
                    {(line) => (
                      <text fg={theme().prismEmerald} wrapMode="none" truncate>
                        ◈ {truncateSingleLine(line, 24)}
                      </text>
                    )}
                  </For>
                </box>
              </Show>
            </box>
          </Show>
        </box>

        {/* Floating centered modal scrim layer (never squashes transcript or clips composer) */}
        <Show when={hasOverlay()}>
          <box
            position="absolute"
            top={0}
            left={0}
            width="100%"
            height="100%"
            zIndex={100}
            justifyContent="center"
            alignItems="center"
            backgroundColor={theme().scrimBg}
          >
            <Show when={pendingApproval()}>
              {(appr) => <ApprovalOverlay theme={theme()} approval={appr()} />}
            </Show>

            <Show when={pendingAskUser()}>
              {(ask) => (
                <AskUserOverlay
                  theme={theme()}
                  question={ask()}
                  onAnswer={(ans) => {
                    client?.sendAskUserAnswer(ask().qid, ans, sessionId())
                    pushMessage({
                      id: nextId("usr"),
                      role: "user",
                      text: `Answered: ${ans}`,
                      ts: Date.now(),
                    })
                    setPendingAskUser(null)
                  }}
                  onCancel={() => setPendingAskUser(null)}
                />
              )}
            </Show>

            <Show when={pendingPlanQuestions()}>
              {(qs) => (
                <PlanQuestionsOverlay
                  theme={theme()}
                  questions={qs()}
                  onSubmit={(answers) => {
                    setPendingPlanQuestions(null)
                    const nextLabel = planStage === "router1" ? "Interview answers" : "Follow-up answers"
                    const text = answers
                      .map((a, idx) => `${idx + 1}. ${a.question || qs()[idx]?.text}\n   → ${a.answer}`)
                      .join("\n")
                    sendMessage(
                      `[${nextLabel}]\n${text}`,
                      `→ [Plan] Submitted ${answers.length} answer(s)`,
                    )
                  }}
                  onCancel={() => setPendingPlanQuestions(null)}
                />
              )}
            </Show>

            <Show when={planReadyOpen()}>
              <PlanReadyOverlay
                theme={theme()}
                onApprove={() => {
                  setPlanReadyOpen(false)
                  setMode("execute")
                  planStage = "router1"
                  sendMessage(
                    "Approved. Execute the plan above step by step and verify the result.",
                    "→ [Plan Approved] Executing plan…",
                  )
                }}
                onRevise={() => {
                  setPlanReadyOpen(false)
                  flashStatus("Type your revision feedback and press Enter", 3000)
                }}
                onCancel={() => setPlanReadyOpen(false)}
              />
            </Show>

            <Show when={sessionPicker()}>
              {(list) => (
                <SessionPickerOverlay
                  theme={theme()}
                  sessions={list()}
                  currentSessionId={sessionId()}
                  onNew={() => {
                    setSessionPicker(null)
                    void handleSlashCommand("/new")
                  }}
                  onSelect={(key) => {
                    setSessionPicker(null)
                    setSessionId(key)
                    setMessages([])
                    setRecentTools([])
                    const freshPc = gatherProjectContext(props.cwd, mode(), scope())
                    contextTracker.seedFromSessionStart(key, freshPc)
                    client?.setSessionMeta({
                      sessionId: key,
                      userName: config().username || "user",
                      cwd: props.cwd,
                      projectContext: freshPc,
                    })
                    client?.sendSessionStart({
                      sessionId: key,
                      userName: config().username || "user",
                      cwd: props.cwd,
                      projectContext: freshPc,
                    })
                    client?.requestHistory(key)
                  }}
                  onClose={() => setSessionPicker(null)}
                />
              )}
            </Show>

            <Show when={presetPicker()}>
              {(list) => (
                <PresetPickerOverlay
                  theme={theme()}
                  presets={list()}
                  currentPreset={presetName()}
                  onSelect={async (name) => {
                    setPresetPicker(null)
                    const tok = config().deviceToken
                    if (!tok) return
                    const ok = name
                      ? await applyRoutingPreset(config().serverUrl, tok, name)
                      : await clearRoutingPreset(config().serverUrl, tok)
                    if (ok) {
                      setPresetName(name)
                      pushSystem(
                        name
                          ? `Routing preset set to "${name}" (applies to this device).`
                          : "Routing preset cleared (using server default).",
                      )
                    } else {
                      pushSystem("Failed to update routing preset.")
                    }
                  }}
                  onClose={() => setPresetPicker(null)}
                />
              )}
            </Show>

            <Show when={effortPickerOpen()}>
              <EffortOverlay
                theme={theme()}
                effort={effortLevel()}
                ultra={ultraMode()}
                onSelectEffort={(lvl) => {
                  setEffortLevel(lvl)
                  client?.sendEffortLevel(sessionId(), lvl)
                  flashStatus(`Effort: ${lvl}`, 1800)
                }}
                onToggleUltra={(enabled) => {
                  setUltraMode(enabled)
                  client?.sendUltraMode(sessionId(), enabled)
                  flashStatus(enabled ? "Ultra mode ON" : "Ultra mode OFF", 1800)
                }}
                onClose={() => setEffortPickerOpen(false)}
              />
            </Show>
          </box>
        </Show>
      </box>
    </Show>
  )
}
