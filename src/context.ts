import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { HardwareInfo, Mode, ProjectContext, Scope } from "./types.ts"

export const NOISE_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  "dist",
  "build",
  "target",
  ".next",
  ".cache",
  ".spore-code",
  ".persona-code",
  "vendor",
  ".gradle",
  ".mvn",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".turbo",
  ".nuxt",
  ".svelte-kit",
  ".terraform",
  ".idea",
  ".vscode",
  "coverage",
  ".nyc_output",
])

export const CORE_LOCAL_TOOLS = [
  "exec",
  "read_file",
  "write_file",
  "edit_file",
  "grep",
  "glob",
  "list_dir",
  "read_many_files",
  "git_status",
  "git_diff",
  "patch_file",
  "run_tests",
  "bg_list",
  "bg_tail",
  "bg_kill",
  "view_image",
] as const

export function normalizedOs(): "darwin" | "linux" | "windows" {
  if (process.platform === "win32") return "windows"
  if (process.platform === "darwin") return "darwin"
  return "linux"
}

export function detectAvailableShells(): {
  defaultShell: string
  shellFlag: string
  shellFamily: "posix" | "cmd" | "powershell"
  availableShells: string[]
} {
  const isWin = process.platform === "win32"
  const available: string[] = []
  const check = (bin: string) => {
    const cmd = isWin ? "where" : "which"
    const r = spawnSync(cmd, [bin], { stdio: "ignore", timeout: 1500 })
    if (r.status === 0) available.push(bin)
  }

  if (isWin) {
    available.push("cmd.exe")
    for (const s of ["pwsh", "powershell", "bash"]) check(s)
    return {
      defaultShell: "cmd.exe",
      shellFlag: "/C",
      shellFamily: "cmd",
      availableShells: available,
    }
  }

  for (const s of ["sh", "bash", "zsh", "fish"]) check(s)
  return {
    defaultShell: "sh",
    shellFlag: "-c",
    shellFamily: "posix",
    availableShells: available.length ? available : ["sh"],
  }
}

function detectToolchains(): string[] {
  const isWin = process.platform === "win32"
  const probe = isWin ? "where" : "which"
  const candidates = [
    "git",
    "node",
    "bun",
    "npm",
    "pnpm",
    "yarn",
    "python3",
    "python",
    "uv",
    "go",
    "cargo",
    "rustc",
    "docker",
    "rg",
    "make",
    "cmake",
    "dotnet",
    "java",
    "swift",
  ]
  const found: string[] = []
  for (const bin of candidates) {
    const r = spawnSync(probe, [bin], { stdio: "ignore", timeout: 800 })
    if (r.status === 0) found.push(bin)
  }
  return found
}

function runGit(cwd: string, args: string[]): string | undefined {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 2000,
    stdio: ["ignore", "pipe", "ignore"],
  })
  if (r.status !== 0) return undefined
  const out = (r.stdout || "").trim()
  return out || undefined
}

function detectProjectType(cwd: string): string | undefined {
  const has = (f: string) => fs.existsSync(path.join(cwd, f))
  const tags: string[] = []
  if (has("bun.lock") || has("bun.lockb")) tags.push("bun")
  if (has("package.json")) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8"))
      const deps = { ...pkg.dependencies, ...pkg.devDependencies }
      if (deps["next"]) tags.push("nextjs")
      else if (deps["react"]) tags.push("react")
      else if (deps["solid-js"]) tags.push("solid")
      else if (deps["vue"]) tags.push("vue")
      if (deps["typescript"] || has("tsconfig.json")) tags.push("typescript")
      else tags.push("javascript")
    } catch {
      tags.push("node")
    }
  }
  if (has("go.mod")) tags.push("go")
  if (has("Cargo.toml")) tags.push("rust")
  if (has("pyproject.toml") || has("requirements.txt")) tags.push("python")
  if (has("Dockerfile")) tags.push("docker")
  if (has("flake.nix")) tags.push("nix")
  return tags.length ? tags.join("/") : undefined
}

function readProjectInstructions(cwd: string): string | undefined {
  for (const name of ["PERSONA.md", "SPORE.md", "AGENTS.md", "CLAUDE.md"]) {
    const p = path.join(cwd, name)
    if (fs.existsSync(p)) {
      try {
        const text = fs.readFileSync(p, "utf8")
        if (text.trim()) {
          return text.length > 4096 ? text.slice(0, 4096) + "\n…[truncated]" : text
        }
      } catch {
        // ignore
      }
    }
  }
  return undefined
}

function collectTree(cwd: string, maxEntries = 80, maxDepth = 3): string[] {
  const out: string[] = []
  function walk(dir: string, rel: string, depth: number) {
    if (out.length >= maxEntries || depth > maxDepth) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    for (const ent of entries) {
      if (out.length >= maxEntries) return
      if (NOISE_DIRS.has(ent.name)) continue
      if (ent.name === ".DS_Store" || ent.name.endsWith(".egg-info")) continue
      const entryRel = rel ? `${rel}/${ent.name}` : ent.name
      if (ent.isDirectory()) {
        out.push(`${entryRel}/`)
        walk(path.join(dir, ent.name), entryRel, depth + 1)
      } else {
        out.push(entryRel)
      }
    }
  }
  walk(cwd, "", 0)
  return out
}

function detectHardware(): HardwareInfo {
  const cpus = os.cpus()
  return {
    kernel: `${os.type()} ${os.release()}`,
    cpuModel: cpus[0]?.model?.trim(),
    cpuCores: cpus.length || undefined,
    ramGi: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
  }
}

interface CachedStaticContext {
  cwd: string
  projectType?: string
  tools: string[]
  shells: ReturnType<typeof detectAvailableShells>
  hardware: HardwareInfo
  localTools: string[]
}

export interface ProjectUiSummary {
  project: string
  cwd: string
  gitBranch?: string
  gitHash?: string
  projectType?: string
  os: "darwin" | "linux" | "windows"
  arch: string
  defaultShell: string
  localTools: string[]
  tree: string[]
}

const UI_SUMMARY_TTL_MS = 5_000
const uiSummaryCache = new Map<string, { summary: ProjectUiSummary; fetchedAt: number }>()

let cachedStaticContext: CachedStaticContext | null = null

export interface ProjectContextSnapshot {
  full: ProjectContext
  instructionsMtimeMs: number
  gitHash?: string
}

function getInstructionsMtimeMs(cwd: string): number {
  for (const name of ["PERSONA.md", "SPORE.md", "AGENTS.md", "CLAUDE.md"]) {
    const p = path.join(cwd, name)
    if (fs.existsSync(p)) {
      try {
        return fs.statSync(p).mtimeMs
      } catch {
        return 0
      }
    }
  }
  return 0
}

function ensureStaticContext(resolved: string): CachedStaticContext {
  if (!cachedStaticContext || cachedStaticContext.cwd !== resolved) {
    const shells = detectAvailableShells()
    const localTools: string[] = [...CORE_LOCAL_TOOLS]
    if (
      process.platform === "win32" &&
      (shells.availableShells.includes("pwsh") || shells.availableShells.includes("powershell"))
    ) {
      localTools.push("powershell_exec")
    }
    cachedStaticContext = {
      cwd: resolved,
      projectType: detectProjectType(resolved),
      tools: detectToolchains(),
      shells,
      hardware: detectHardware(),
      localTools,
    }
  }
  return cachedStaticContext!
}

/**
 * Lightweight, TTL-cached project summary for UI rendering, sidebar display,
 * and `@file` autocomplete. Cached per resolved `cwd` for at least 5 seconds
 * (unless `forceRefresh` is true) so reactive UI memos and mode/scope toggles
 * never block on synchronous `git` subprocesses or directory walks.
 */
export function getCachedProjectSummary(cwd: string, forceRefresh = false): ProjectUiSummary {
  const resolved = path.resolve(cwd)
  const now = Date.now()
  const cached = uiSummaryCache.get(resolved)
  if (!forceRefresh && cached && now - cached.fetchedAt < UI_SUMMARY_TTL_MS) {
    return cached.summary
  }

  const statics = ensureStaticContext(resolved)
  const summary: ProjectUiSummary = {
    project: path.basename(resolved) || "project",
    cwd: resolved,
    gitBranch: runGit(resolved, ["rev-parse", "--abbrev-ref", "HEAD"]),
    gitHash: runGit(resolved, ["rev-parse", "--short", "HEAD"]),
    projectType: statics.projectType,
    os: normalizedOs(),
    arch: process.arch,
    defaultShell: statics.shells.defaultShell,
    localTools: statics.localTools,
    tree: collectTree(resolved, 250, 4),
  }
  uiSummaryCache.set(resolved, { summary, fetchedAt: now })
  return summary
}

export function gatherProjectContext(cwd: string, mode: Mode, scope: Scope): ProjectContext {
  const resolved = path.resolve(cwd)
  const statics = ensureStaticContext(resolved)

  const projectName = path.basename(resolved) || "project"
  const gitBranch = runGit(resolved, ["rev-parse", "--abbrev-ref", "HEAD"])
  const gitHash = runGit(resolved, ["rev-parse", "--short", "HEAD"])
  const gitRemote = runGit(resolved, ["config", "--get", "remote.origin.url"])
  const rawStatus = runGit(resolved, ["status", "--short", "--branch"])
  const gitStatus = rawStatus ? rawStatus.split("\n").slice(0, 30).join("\n") : undefined
  const tree = collectTree(resolved)

  // Keep UI summary cache warm when a full context gather already ran
  const existingUi = uiSummaryCache.get(resolved)
  if (!existingUi || Date.now() - existingUi.fetchedAt >= UI_SUMMARY_TTL_MS) {
    uiSummaryCache.set(resolved, {
      fetchedAt: Date.now(),
      summary: {
        project: projectName,
        cwd: resolved,
        gitBranch,
        gitHash,
        projectType: statics.projectType,
        os: normalizedOs(),
        arch: process.arch,
        defaultShell: statics.shells.defaultShell,
        localTools: statics.localTools,
        tree: existingUi?.summary.tree.length ? existingUi.summary.tree : collectTree(resolved, 250, 4),
      },
    })
  }

  return {
    source: "spore-code",
    cwd: resolved,
    project: projectName,
    mode,
    scope,
    gitBranch,
    gitHash,
    gitRemote,
    gitStatus,
    projectType: statics.projectType,
    sporeMd: readProjectInstructions(resolved),
    tree,
    tools: statics.tools,
    localTools: statics.localTools,
    os: normalizedOs(),
    arch: process.arch,
    defaultShell: statics.shells.defaultShell,
    shellFlag: statics.shells.shellFlag,
    shellFamily: statics.shells.shellFamily,
    availableShells: statics.shells.availableShells,
    pathSeparator: path.sep === "\\" ? "\\" : "/",
    pathListSeparator: path.delimiter === ";" ? ";" : ":",
    hardware: statics.hardware,
    display: { inlineImages: false },
  }
}

/**
 * Tracks what projectContext was last sent to the server over the active WS
 * connection so subsequent turns only transmit changed fields (delta) and
 * avoid re-walking the filesystem or busting prompt caches.
 *
 * Call `markFullRefreshNeeded()` on reconnect, session switch, or compaction
 * so the next turn re-sends a fresh full snapshot (tree + SPORE.md + git).
 */
export class ProjectContextTracker {
  private lastFull: ProjectContext | null = null
  private lastInstructionsMtimeMs = 0
  private lastSessionId: string | null = null
  private needsFullRefresh = true

  public markFullRefreshNeeded() {
    this.needsFullRefresh = true
  }

  public seedFromSessionStart(sessionId: string, full: ProjectContext) {
    this.lastSessionId = sessionId
    this.lastFull = full
    this.lastInstructionsMtimeMs = getInstructionsMtimeMs(full.cwd)
    this.needsFullRefresh = false
  }

  public nextForTurn(opts: {
    sessionId: string
    cwd: string
    mode: Mode
    scope: Scope
    supportsDelta: boolean
  }): { payload: Partial<ProjectContext>; isFull: boolean; full: ProjectContext } {
    const resolved = path.resolve(opts.cwd)
    const sessionChanged = this.lastSessionId !== opts.sessionId
    const cwdChanged = !this.lastFull || this.lastFull.cwd !== resolved

    // Full snapshot needed on first turn, reconnect, compaction, or cwd/session change.
    if (this.needsFullRefresh || sessionChanged || cwdChanged || !this.lastFull) {
      const full = gatherProjectContext(resolved, opts.mode, opts.scope)
      this.lastSessionId = opts.sessionId
      this.lastFull = full
      this.lastInstructionsMtimeMs = getInstructionsMtimeMs(resolved)
      this.needsFullRefresh = false
      return { payload: full, isFull: true, full }
    }

    // Cheap per-turn check: only read git HEAD + SPORE.md mtime (no tree walk, no git status).
    const prev = this.lastFull
    const gitBranch = runGit(resolved, ["rev-parse", "--abbrev-ref", "HEAD"])
    const gitHash = runGit(resolved, ["rev-parse", "--short", "HEAD"])
    const mtime = getInstructionsMtimeMs(resolved)

    const gitChanged = gitHash !== prev.gitHash || gitBranch !== prev.gitBranch
    const instructionsChanged = mtime !== this.lastInstructionsMtimeMs

    const updatedFull: ProjectContext = {
      ...prev,
      mode: opts.mode,
      scope: opts.scope,
      gitBranch,
      gitHash,
    }
    if (gitChanged) {
      updatedFull.tree = collectTree(resolved)
    }
    if (instructionsChanged) {
      updatedFull.sporeMd = readProjectInstructions(resolved)
      this.lastInstructionsMtimeMs = mtime
    }
    this.lastFull = updatedFull

    // If the server supports WS-cached projectContext deltas, send ONLY what changed.
    if (opts.supportsDelta) {
      const delta: Partial<ProjectContext> = {}
      if (opts.mode !== prev.mode) delta.mode = opts.mode
      if (opts.scope !== prev.scope) delta.scope = opts.scope
      if (gitBranch !== prev.gitBranch) delta.gitBranch = gitBranch
      if (gitHash !== prev.gitHash) {
        delta.gitHash = gitHash
        delta.tree = updatedFull.tree
      }
      if (instructionsChanged) {
        delta.sporeMd = updatedFull.sporeMd
      }
      return { payload: delta, isFull: false, full: updatedFull }
    }

    // Legacy server fallback: send compact envelope without re-walking tree/sporeMd unless changed.
    const compact: ProjectContext = {
      source: updatedFull.source,
      cwd: updatedFull.cwd,
      project: updatedFull.project,
      mode: updatedFull.mode,
      scope: updatedFull.scope,
      gitBranch: updatedFull.gitBranch,
      gitHash: updatedFull.gitHash,
      gitRemote: updatedFull.gitRemote,
      projectType: updatedFull.projectType,
      tools: updatedFull.tools,
      localTools: updatedFull.localTools,
      os: updatedFull.os,
      arch: updatedFull.arch,
      defaultShell: updatedFull.defaultShell,
      shellFlag: updatedFull.shellFlag,
      shellFamily: updatedFull.shellFamily,
      availableShells: updatedFull.availableShells,
      pathSeparator: updatedFull.pathSeparator,
      pathListSeparator: updatedFull.pathListSeparator,
      hardware: updatedFull.hardware,
      display: updatedFull.display,
      ...(gitChanged ? { tree: updatedFull.tree } : {}),
      ...(instructionsChanged ? { sporeMd: updatedFull.sporeMd } : {}),
    }
    return { payload: compact, isFull: false, full: updatedFull }
  }
}

export function slugifyProject(cwd: string): string {
  const base = path.basename(path.resolve(cwd)) || "project"
  return (
    base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36) || "project"
  )
}

export function generateSessionId(username: string, cwd: string): string {
  const user = (username || "user").replace(/[^a-zA-Z0-9_.-]/g, "") || "user"
  const proj = slugifyProject(cwd)
  const ts = Date.now().toString(36)
  const rand = Math.random().toString(36).slice(2, 6)
  return `cli:${user}@${proj}-${ts}-${rand}`
}
