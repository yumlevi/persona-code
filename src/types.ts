export type Mode = "execute" | "plan"
export type Scope = "strict" | "expanded"
export type PermissionMode = "ask" | "auto-edits" | "yolo"
export type AgentPhase = "idle" | "thinking" | "tool" | "streaming" | "learning" | "connecting" | "offline"

export interface HardwareInfo {
  kernel?: string
  cpuModel?: string
  cpuCores?: number
  ramGi?: number
  gpu?: string[]
}

export interface ProjectContext {
  source: "spore-code"
  cwd: string
  project: string
  mode: Mode
  scope: Scope
  gitBranch?: string
  gitHash?: string
  gitRemote?: string
  gitStatus?: string
  projectType?: string
  sporeMd?: string
  tree?: string[]
  tools: string[]
  localTools: string[]
  os: "darwin" | "linux" | "windows"
  arch: string
  defaultShell: string
  shellFlag: string
  shellFamily: "posix" | "cmd" | "powershell"
  availableShells: string[]
  pathSeparator: "/" | "\\"
  pathListSeparator: ":" | ";"
  hardware?: HardwareInfo
  display?: {
    inlineImages?: boolean
  }
}

export interface PersonaCodeConfig {
  serverUrl: string
  username: string
  deviceToken?: string
  deviceId?: string
  authMethod?: "password" | "invite"
  permissionMode?: PermissionMode
  theme?: "lumina" | "oled"
  lastSessionByProject?: Record<string, string>
}

export interface ToolRequestFrame {
  type: "tool:request"
  id: string
  name: string
  input: Record<string, unknown>
  taskId?: string
  origin?: string
}

export interface AskUserOption {
  label: string
  description?: string
}

export interface AskUserFrame {
  type: "ask_user"
  qid: string
  question: string
  mode: "single" | "multi" | "open"
  options?: AskUserOption[]
  multi?: boolean
  sessionKey?: string
  channelId?: string | null
}

export interface PlanQuestion {
  text: string
  type: "single" | "multi" | "open"
  options?: string[]
}

export interface SessionSummary {
  key: string
  project: string
  created: number
  updated: number
  messageCount: number
  active: boolean
}

export interface RoutingPreset {
  name: string
  description?: string
  config?: Record<string, unknown>
}

export interface RoutingState {
  scope: "server" | "device"
  preset: string | null
  appliedAt?: number | null
  config: Record<string, unknown> | null
}

export interface ToolActivity {
  id: string
  name: string
  summary: string
  status: "pending" | "awaiting" | "running" | "done" | "denied" | "error"
  origin?: string
  outputPreview?: string
  durationMs?: number
  startedAt: number
  diff?: string
  isReadOnly?: boolean
  linesAdded?: number
  linesRemoved?: number
  expanded?: boolean
}

export interface ChatItem {
  id: string
  role: "user" | "assistant" | "system" | "tool" | "recall"
  text: string
  thinking?: string
  ts: number
  streaming?: boolean
  tool?: ToolActivity
  meta?: {
    iterations?: number
    tokensIn?: number
    tokensOut?: number
  }
}

export interface PendingApproval {
  id: string
  name: string
  summary: string
  detail: string
  dangerous: boolean
  origin?: string
  resolve: (allowed: boolean, rememberSession?: boolean) => void
}
