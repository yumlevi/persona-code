import type {
  AskUserFrame,
  ProjectContext,
  RoutingPreset,
  RoutingState,
  SessionSummary,
  ToolRequestFrame,
} from "./types.ts"
import { APP_VERSION, normalizeServerUrl } from "./config.ts"

export interface AuthResult {
  ok: boolean
  token?: string
  user?: string
  deviceToken?: string
  deviceId?: string
  deviceExpiresAt?: number
  routing?: RoutingState
  error?: string
  code?: string
}

export interface PersonaWsHandlers {
  onOpen?: () => void
  onClose?: (code: number, reason: string) => void
  onError?: (err: string) => void
  onCapabilities?: (caps: {
    projectContext?: boolean
    projectContextDelta?: boolean
    sporeVersion?: string
    agentDisplayName?: string
  }) => void
  onChatStart?: (sessionId: string) => void
  onChatDelta?: (text: string) => void
  onChatThinking?: (text: string) => void
  onChatTool?: (tool: string, input?: Record<string, unknown>) => void
  onChatStatus?: (status: string, payload: Record<string, unknown>) => void
  onChatDone?: (payload: {
    text: string
    usage?: { input_tokens?: number; output_tokens?: number }
    iterations?: number
    toolUsage?: unknown
  }) => void
  onChatError?: (error: string, code?: string) => void
  onChatCleared?: () => void
  onChatHistory?: (messages: Array<{ role: string; text: string; ts?: number }>, sessionId?: string) => void
  onToolRequest?: (req: ToolRequestFrame) => void
  onToolApprovalResolved?: (id: string, allowed: boolean) => void
  onAskUser?: (frame: AskUserFrame) => void
  onAskUserCancelled?: (qid: string) => void
  onGraphEvent?: (evt: Record<string, unknown>) => void
  onUltraMode?: (enabled: boolean, error?: string) => void
  onEffortMode?: (level: string, error?: string) => void
  onPermQuery?: (replyTo: string) => void
}

function wsUrlFromServer(serverUrl: string, wsToken: string): string {
  const base = normalizeServerUrl(serverUrl)
  const wsBase = base.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:")
  return `${wsBase}/ws?token=${encodeURIComponent(wsToken)}`
}

export async function authenticateWithPassword(
  serverUrl: string,
  username: string,
  password: string,
): Promise<AuthResult> {
  const url = `${normalizeServerUrl(serverUrl)}/api/spore-code/auth`
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: username.trim(),
      password,
      authMethod: "password",
      issueDevice: true,
    }),
  })
  const data = (await res.json().catch(() => ({}))) as AuthResult
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error || `HTTP ${res.status}`, code: data.code }
  }
  return data
}

export async function authenticateWithInviteKey(
  serverUrl: string,
  username: string,
  key: string,
): Promise<AuthResult> {
  const url = `${normalizeServerUrl(serverUrl)}/api/spore-code/auth`
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: username.trim(),
      key: key.trim(),
      issueDevice: true,
    }),
  })
  const data = (await res.json().catch(() => ({}))) as AuthResult
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error || `HTTP ${res.status}`, code: data.code }
  }
  return data
}

export async function mintWsTicket(serverUrl: string, deviceToken: string): Promise<AuthResult> {
  const url = `${normalizeServerUrl(serverUrl)}/api/spore-code/session`
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    })
    const data = (await res.json().catch(() => ({}))) as AuthResult
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || `HTTP ${res.status}` }
    }
    return data
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function revokeDeviceToken(serverUrl: string, deviceToken: string): Promise<void> {
  const url = `${normalizeServerUrl(serverUrl)}/api/spore-code/logout`
  await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${deviceToken}` },
  }).catch(() => {})
}

export async function fetchSessions(serverUrl: string, token: string): Promise<SessionSummary[]> {
  const url = `${normalizeServerUrl(serverUrl)}/api/spore-code/sessions`
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) return []
    const data = (await res.json().catch(() => ({}))) as { sessions?: SessionSummary[] }
    return Array.isArray(data.sessions) ? data.sessions : []
  } catch {
    return []
  }
}

export async function fetchRoutingPresets(
  serverUrl: string,
  deviceToken: string,
): Promise<{ presets: RoutingPreset[]; current: RoutingState } | null> {
  const url = `${normalizeServerUrl(serverUrl)}/api/spore-code/routing-presets`
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${deviceToken}` },
    })
    if (!res.ok) return null
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean
      presets?: RoutingPreset[]
      current?: RoutingState
    }
    if (!data.ok) return null
    return {
      presets: Array.isArray(data.presets) ? data.presets : [],
      current: data.current || { scope: "server", preset: null, config: null },
    }
  } catch {
    return null
  }
}

export async function applyRoutingPreset(
  serverUrl: string,
  deviceToken: string,
  name: string,
): Promise<{ ok: boolean; current?: RoutingState; error?: string }> {
  const url = `${normalizeServerUrl(serverUrl)}/api/spore-code/routing-presets/apply`
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${deviceToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name }),
  })
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean
    current?: RoutingState
    error?: string
  }
  return { ok: !!data.ok, current: data.current, error: data.error }
}

export async function clearRoutingPreset(
  serverUrl: string,
  deviceToken: string,
): Promise<{ ok: boolean; error?: string }> {
  const url = `${normalizeServerUrl(serverUrl)}/api/spore-code/routing-presets/current`
  const res = await fetch(url, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${deviceToken}` },
  })
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
  return { ok: !!data.ok, error: data.error }
}

export class PersonaClient {
  private ws: WebSocket | null = null
  private serverUrl: string
  private deviceToken: string
  private handlers: PersonaWsHandlers
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectDelay = 1200
  private closedManually = false
  private sessionMeta: {
    sessionId: string
    userName: string
    cwd: string
    projectContext: ProjectContext
  } | null = null
  public connected = false
  public agentDisplayName = "Persona"
  public supportsProjectContextDelta = false
  public routing: RoutingState = { scope: "server", preset: null, config: null }

  constructor(serverUrl: string, deviceToken: string, handlers: PersonaWsHandlers) {
    this.serverUrl = normalizeServerUrl(serverUrl)
    this.deviceToken = deviceToken
    this.handlers = handlers
  }

  public setSessionMeta(meta: {
    sessionId: string
    userName: string
    cwd: string
    projectContext: ProjectContext
  }) {
    this.sessionMeta = meta
  }

  public async connect(initialWsTicket?: string): Promise<void> {
    this.closedManually = false
    this.clearTimers()

    let wsToken = initialWsTicket
    if (!wsToken) {
      const ticket = await mintWsTicket(this.serverUrl, this.deviceToken)
      if (!ticket.ok || !ticket.token) {
        this.handlers.onError?.(ticket.error || "Failed to mint WebSocket ticket")
        this.scheduleReconnect()
        return
      }
      wsToken = ticket.token
      if (ticket.routing) this.routing = ticket.routing
    }

    const url = wsUrlFromServer(this.serverUrl, wsToken)
    try {
      const ws = new WebSocket(url)
      this.ws = ws

      ws.addEventListener("open", () => {
        this.connected = true
        this.reconnectDelay = 1200
        this.startPing()
        if (this.sessionMeta) {
          this.sendSessionStart(this.sessionMeta)
        }
        this.handlers.onOpen?.()
      })

      ws.addEventListener("message", (event) => {
        const raw = typeof event.data === "string" ? event.data : String(event.data)
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(raw)
        } catch {
          return
        }
        this.dispatch(msg)
      })

      ws.addEventListener("close", (event) => {
        const wasConnected = this.connected
        this.connected = false
        this.stopPing()
        this.ws = null
        this.handlers.onClose?.(event.code, event.reason || "")
        if (!this.closedManually && event.code !== 4001) {
          this.scheduleReconnect(wasConnected ? 1200 : undefined)
        }
      })

      ws.addEventListener("error", () => {
        this.handlers.onError?.("WebSocket connection error")
      })
    } catch (err) {
      this.handlers.onError?.(err instanceof Error ? err.message : String(err))
      this.scheduleReconnect()
    }
  }

  private dispatch(msg: Record<string, unknown>) {
    const type = String(msg.type || "")
    switch (type) {
      case "pong":
        return
      case "capabilities":
        if (typeof msg.agentDisplayName === "string" && msg.agentDisplayName.trim()) {
          this.agentDisplayName = msg.agentDisplayName.trim()
        }
        this.supportsProjectContextDelta = Boolean(msg.projectContextDelta)
        this.handlers.onCapabilities?.({
          projectContext: Boolean(msg.projectContext),
          projectContextDelta: this.supportsProjectContextDelta,
          sporeVersion: typeof msg.sporeVersion === "string" ? msg.sporeVersion : undefined,
          agentDisplayName: this.agentDisplayName,
        })
        return
      case "chat:start":
        this.handlers.onChatStart?.(String(msg.sessionId || ""))
        return
      case "chat:delta":
        this.handlers.onChatDelta?.(String(msg.text || ""))
        return
      case "chat:thinking":
        this.handlers.onChatThinking?.(String(msg.text || ""))
        return
      case "chat:tool":
        this.handlers.onChatTool?.(
          String(msg.tool || ""),
          msg.input && typeof msg.input === "object" ? (msg.input as Record<string, unknown>) : undefined,
        )
        return
      case "chat:status":
        this.handlers.onChatStatus?.(String(msg.status || ""), msg)
        return
      case "chat:done":
        this.handlers.onChatDone?.({
          text: String(msg.text || ""),
          usage: msg.usage as { input_tokens?: number; output_tokens?: number } | undefined,
          iterations: typeof msg.iterations === "number" ? msg.iterations : undefined,
          toolUsage: msg.toolUsage,
        })
        return
      case "chat:error":
      case "auth:error":
        this.handlers.onChatError?.(String(msg.error || "Unknown error"), typeof msg.code === "string" ? msg.code : undefined)
        return
      case "chat:cleared":
        this.handlers.onChatCleared?.()
        return
      case "chat:history":
        this.handlers.onChatHistory?.(
          Array.isArray(msg.messages) ? (msg.messages as Array<{ role: string; text: string; ts?: number }>) : [],
          typeof msg.sessionId === "string" ? msg.sessionId : undefined,
        )
        return
      case "tool:request":
        this.handlers.onToolRequest?.(msg as unknown as ToolRequestFrame)
        return
      case "tool:approval-resolved":
        if (typeof msg.id === "string") {
          this.handlers.onToolApprovalResolved?.(msg.id, msg.allowed !== false)
        }
        return
      case "ask_user":
        this.handlers.onAskUser?.(msg as unknown as AskUserFrame)
        return
      case "ask_user_cancelled":
        if (typeof msg.qid === "string") {
          this.handlers.onAskUserCancelled?.(msg.qid)
        }
        return
      case "graph:event":
        this.handlers.onGraphEvent?.(msg)
        return
      case "ultra_mode":
        this.handlers.onUltraMode?.(Boolean(msg.enabled), typeof msg.error === "string" ? msg.error : undefined)
        return
      case "effort_mode":
        this.handlers.onEffortMode?.(String(msg.level || "auto"), typeof msg.error === "string" ? msg.error : undefined)
        return
      case "perm:query":
        this.handlers.onPermQuery?.(String(msg.replyTo || ""))
        return
    }
  }

  public send(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false
    try {
      this.ws.send(JSON.stringify(payload))
      return true
    } catch {
      return false
    }
  }

  public sendSessionStart(meta: {
    sessionId: string
    userName: string
    cwd: string
    projectContext: ProjectContext
  }) {
    this.sessionMeta = meta
    this.send({
      type: "session:start",
      sessionId: meta.sessionId,
      userName: meta.userName,
      cwd: meta.cwd,
      startedAt: new Date().toISOString(),
      clientVersion: `persona-code/${APP_VERSION}`,
      localTools: meta.projectContext.localTools,
      projectContext: meta.projectContext,
    })
  }

  public sendSessionEnd(sessionId: string) {
    this.send({
      type: "session:end",
      sessionId,
      endedAt: new Date().toISOString(),
    })
  }

  public sendChat(opts: {
    sessionId: string
    content: string
    displayText?: string
    userName: string
    cwd: string
    projectContext?: Partial<ProjectContext> | null
  }) {
    const payload: Record<string, unknown> = {
      type: "chat",
      sessionId: opts.sessionId,
      content: opts.content,
      displayText: opts.displayText ?? opts.content,
      userName: opts.userName,
      cwd: opts.cwd,
    }
    if (opts.projectContext && Object.keys(opts.projectContext).length > 0) {
      payload.projectContext = opts.projectContext
    }
    return this.send(payload)
  }

  public sendStop(sessionId: string) {
    return this.send({ type: "chat:stop", sessionId })
  }

  public sendClear(sessionId: string) {
    return this.send({ type: "chat:clear", sessionId })
  }

  public sendUltraMode(sessionId: string, enabled: boolean) {
    return this.send({ type: "session:ultra", sessionId, enabled })
  }

  public sendEffortLevel(sessionId: string, level: string) {
    return this.send({ type: "session:effort", sessionId, level })
  }

  public requestHistory(sessionId: string) {
    return this.send({ type: "chat:history-request", sessionId })
  }

  public sendToolAck(id: string) {
    return this.send({ type: "tool:ack", id })
  }

  public sendToolAwaitingApproval(id: string, name: string, summary: string, dangerous: boolean) {
    return this.send({ type: "tool:awaiting-approval", id, name, summary, dangerous })
  }

  public sendToolApprovalResolved(id: string, name: string, allowed: boolean) {
    return this.send({ type: "tool:approval-resolved", id, name, allowed })
  }

  public sendToolResult(id: string, result: unknown) {
    return this.send({ type: "tool:result", id, result })
  }

  public sendAskUserAnswer(qid: string, answer: string, sessionId?: string) {
    return this.send({ type: "ask_user_answer", qid, answer, sessionId })
  }

  public sendPermMode(mode: string, replyTo?: string) {
    return this.send({ type: "perm:current-mode", mode, replyTo })
  }

  private startPing() {
    this.stopPing()
    this.pingTimer = setInterval(() => {
      this.send({ type: "ping" })
    }, 25_000)
  }

  private stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
  }

  private clearTimers() {
    this.stopPing()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private scheduleReconnect(delayOverride?: number) {
    if (this.closedManually) return
    const delay = delayOverride ?? this.reconnectDelay
    this.reconnectDelay = Math.min(this.reconnectDelay * 1.6, 15_000)
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connect()
    }, delay)
  }

  public close(sessionId?: string) {
    this.closedManually = true
    if (sessionId && this.connected) {
      this.sendSessionEnd(sessionId)
    }
    this.clearTimers()
    try {
      this.ws?.close(1000, "client exit")
    } catch {
      // ignore
    }
    this.ws = null
    this.connected = false
  }
}
