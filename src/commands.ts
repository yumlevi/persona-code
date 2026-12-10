export type EffortLevel = "auto" | "off" | "low" | "medium" | "high" | "max"

export const EFFORT_LEVELS: Array<{
  id: EffortLevel
  label: string
  hint: string
}> = [
  { id: "auto", label: "Auto", hint: "Follow model / provider default" },
  { id: "off", label: "Off", hint: "Disable extended thinking" },
  { id: "low", label: "Low", hint: "Fast, light reasoning" },
  { id: "medium", label: "Medium", hint: "Balanced speed and depth" },
  { id: "high", label: "High", hint: "Deep reasoning for hard tasks" },
  { id: "max", label: "Max", hint: "Maximum reasoning budget" },
]

export interface SlashCommandDef {
  name: string
  args?: string
  description: string
  argOptions?: string[]
  /** If true, selecting from autocomplete executes immediately instead of inserting a trailing space. */
  immediate?: boolean
}

export const SLASH_COMMANDS: SlashCommandDef[] = [
  {
    name: "/effort",
    args: "[level]",
    description: "Effort & Ultra picker (or set level)",
    argOptions: ["auto", "off", "low", "medium", "high", "max"],
    immediate: true,
  },
  {
    name: "/ultra",
    args: "[on|off]",
    description: "Toggle Ultra parallel workers",
    argOptions: ["on", "off", "status"],
    immediate: true,
  },
  {
    name: "/mode",
    args: "[execute|plan]",
    description: "Switch Execute / Plan mode (Shift+Tab)",
    argOptions: ["execute", "plan"],
    immediate: true,
  },
  {
    name: "/scope",
    args: "[strict|expanded]",
    description: "CWD sandbox vs full-machine paths",
    argOptions: ["strict", "expanded"],
    immediate: true,
  },
  {
    name: "/perm",
    args: "[ask|auto-edits|yolo]",
    description: "Local tool approval policy",
    argOptions: ["ask", "auto-edits", "yolo"],
    immediate: true,
  },
  {
    name: "/presets",
    description: "Model routing preset for this device",
    immediate: true,
  },
  {
    name: "/sessions",
    description: "Browse and resume a previous session",
    immediate: true,
  },
  {
    name: "/new",
    description: "Start a fresh session in this directory",
    immediate: true,
  },
  {
    name: "/clear",
    description: "Clear history in the current session",
    immediate: true,
  },
  {
    name: "/stop",
    description: "Abort the currently running response",
    immediate: true,
  },
  {
    name: "/theme",
    args: "[lumina|oled]",
    description: "Switch Lumina Glass / OLED True Black",
    argOptions: ["lumina", "oled"],
    immediate: true,
  },
  {
    name: "/sidebar",
    description: "Toggle right context rail (Ctrl+B)",
    immediate: true,
  },
  {
    name: "/expand",
    description: "Toggle expanded tool output (Ctrl+O)",
    immediate: true,
  },
  {
    name: "/thinking",
    description: "Show or hide reasoning traces",
    immediate: true,
  },
  {
    name: "/init",
    description: "Scaffold a PERSONA.md in this project",
    immediate: true,
  },
  {
    name: "/update",
    description: "Check and install latest binary",
    immediate: true,
  },
  {
    name: "/logout",
    description: "Revoke device token and sign out",
    immediate: true,
  },
  {
    name: "/help",
    description: "Show all slash commands and shortcuts",
    immediate: true,
  },
  {
    name: "/quit",
    description: "Exit Persona Code",
    immediate: true,
  },
]

export interface CompletionItem {
  command: string
  argsHint?: string
  insertText: string
  display: string
  description: string
  executeImmediately: boolean
}

export interface FileCompletionItem {
  path: string
  insertText: string
  isDir: boolean
}

/**
 * Compute Claude-Code-style slash command & sub-argument completions for the
 * current composer text. Returns an empty list when input doesn't start with "/".
 */
export function getSlashCompletions(input: string): CompletionItem[] {
  if (!input.startsWith("/")) return []
  // Stop suggesting once the user is past a completed multi-word command unless completing its first arg
  const hasSpace = input.includes(" ")
  if (!hasSpace) {
    const q = input.toLowerCase()
    const matches = SLASH_COMMANDS.filter((c) => {
      if (q === "/") return true
      if (c.name.startsWith(q)) return true
      if (c.name.slice(1).includes(q.slice(1))) return true
      if (c.description.toLowerCase().includes(q.slice(1))) return true
      return false
    })
    // Prefix matches first, then substring matches
    matches.sort((a, b) => {
      const ap = a.name.startsWith(q) ? 0 : 1
      const bp = b.name.startsWith(q) ? 0 : 1
      if (ap !== bp) return ap - bp
      return SLASH_COMMANDS.indexOf(a) - SLASH_COMMANDS.indexOf(b)
    })
    return matches.map((c) => ({
      command: c.name,
      ...(c.args ? { argsHint: c.args } : {}),
      insertText: c.name,
      display: c.args ? `${c.name} ${c.args}` : c.name,
      description: c.description,
      executeImmediately: Boolean(c.immediate),
    }))
  }

  // Completing an argument for a known slash command (e.g. "/effort hi")
  const trimmedLeft = input.trimStart()
  const firstSpace = trimmedLeft.indexOf(" ")
  const cmdName = trimmedLeft.slice(0, firstSpace).toLowerCase()
  const rest = trimmedLeft.slice(firstSpace + 1)
  if (rest.includes(" ")) return []
  const def = SLASH_COMMANDS.find((c) => c.name === cmdName)
  if (!def?.argOptions?.length) return []
  const argQuery = rest.toLowerCase()
  return def.argOptions
    .filter((opt) => !argQuery || opt.startsWith(argQuery))
    .map((opt) => ({
      command: `${def.name} ${opt}`,
      insertText: `${def.name} ${opt}`,
      display: `${def.name} ${opt}`,
      description: def.description,
      executeImmediately: true,
    }))
}

function scoreFileMatch(filePath: string, queryLower: string): number {
  const isDir = filePath.endsWith("/")
  const clean = isDir ? filePath.slice(0, -1) : filePath
  const lower = clean.toLowerCase()
  const slashIdx = lower.lastIndexOf("/")
  const base = slashIdx === -1 ? lower : lower.slice(slashIdx + 1)

  if (!queryLower) {
    // Empty `@`: prefer shallow files first, then alphabetical
    const depth = (clean.match(/\//g) || []).length
    return 100 + depth * 10 + (isDir ? 2 : 0)
  }

  // 1. Exact path or exact basename match
  if (lower === queryLower || base === queryLower) return 0
  // 2. Path prefix match
  if (lower.startsWith(queryLower)) return 10 + clean.length * 0.01
  // 3. Basename prefix match
  if (base.startsWith(queryLower)) return 20 + clean.length * 0.01
  // 4. Basename substring match
  const baseSub = base.indexOf(queryLower)
  if (baseSub !== -1) return 30 + baseSub * 0.1 + clean.length * 0.01
  // 5. Path substring match
  const pathSub = lower.indexOf(queryLower)
  if (pathSub !== -1) return 40 + pathSub * 0.1 + clean.length * 0.01

  // 6. Fuzzy subsequence match (prefer tighter spans and boundary hits)
  let qi = 0
  let firstHit = -1
  let lastHit = -1
  let boundaryBonus = 0
  for (let i = 0; i < lower.length && qi < queryLower.length; i++) {
    if (lower[i] === queryLower[qi]) {
      if (firstHit === -1) firstHit = i
      lastHit = i
      if (i === 0 || lower[i - 1] === "/" || lower[i - 1] === "-" || lower[i - 1] === "_" || lower[i - 1] === ".") {
        boundaryBonus += 1
      }
      qi++
    }
  }
  if (qi < queryLower.length) return -1
  const span = lastHit - firstHit + 1
  return 60 + span * 0.2 - boundaryBonus * 0.5 + clean.length * 0.01
}

/**
 * Detect an active `@<query>` token at the end of `input` (preceded by start-of-line
 * or whitespace, with no spaces inside `<query>`) and return fuzzy-scored project
 * file completions from `files`.
 */
export function getAtFileCompletions(
  input: string,
  files: string[],
  maxResults = 6,
): { tokenStart: number; query: string; items: FileCompletionItem[] } | null {
  if (!input) return null
  const match = input.match(/(?:^|\s)@([^\s@]*)$/)
  if (!match || match.index === undefined) return null

  const tokenStart = match.index + (match[0].startsWith("@") ? 0 : 1)
  const query = match[1] ?? ""
  const queryLower = query.toLowerCase()
  const limit = Math.max(1, maxResults)

  const scored: Array<{ path: string; isDir: boolean; score: number }> = []
  for (const raw of files) {
    if (!raw) continue
    const score = scoreFileMatch(raw, queryLower)
    if (score < 0) continue
    scored.push({
      path: raw,
      isDir: raw.endsWith("/"),
      score,
    })
  }

  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score
    return a.path.localeCompare(b.path)
  })

  const items: FileCompletionItem[] = scored.slice(0, limit).map((entry) => ({
    path: entry.path,
    insertText: `@${entry.path}`,
    isDir: entry.isDir,
  }))

  return { tokenStart, query, items }
}

export function normalizeEffortArg(raw: string): EffortLevel | null {
  const v = raw.trim().toLowerCase()
  if (!v) return null
  if (v === "auto" || v === "default") return "auto"
  if (v === "off") return "off"
  if (v === "low" || v === "minimal") return "low"
  if (v === "medium" || v === "med") return "medium"
  if (v === "high") return "high"
  if (v === "max" || v === "xhigh") return "max"
  return null
}
