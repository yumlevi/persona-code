import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { NOISE_DIRS } from "./context.ts"
import type { PermissionMode, Scope } from "./types.ts"

export interface BgProcess {
  id: number
  command: string
  cwd: string
  pid?: number
  startedAt: number
  running: boolean
  exitCode: number | null
  lines: string[]
  child: ChildProcess
}

const READ_ONLY_TOOLS = new Set([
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

const FILE_EDIT_TOOLS = new Set(["write_file", "edit_file", "patch_file"])

const DANGEROUS_EXEC_PATTERNS: RegExp[] = [
  /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--force)\b/i,
  /\bdel\s+\/[sfq]/i,
  /\brmdir\s+\/s/i,
  /\bRemove-Item\b.*-Recurse/i,
  /\bgit\s+push\s+.*(--force|-f)\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\b(mkfs|dd\s+if=|format\s+[a-z]:|shutdown|reboot)\b/i,
  /\bsudo\b/i,
  /\bcurl\b.*\|\s*(sh|bash|zsh|pwsh|powershell)/i,
]

export function isReadOnlyTool(name: string): boolean {
  return READ_ONLY_TOOLS.has(name)
}

export function isDangerousToolCall(name: string, input: Record<string, unknown>): boolean {
  if (name === "exec" || name === "powershell_exec") {
    const cmd = String(input.command || "")
    return DANGEROUS_EXEC_PATTERNS.some((re) => re.test(cmd))
  }
  return false
}

export function needsApproval(
  name: string,
  input: Record<string, unknown>,
  permMode: PermissionMode,
  allowedForSession: Set<string>,
): boolean {
  if (isReadOnlyTool(name)) return false
  if (permMode === "yolo") return false
  if (permMode === "auto-edits" && FILE_EDIT_TOOLS.has(name)) return false
  if (allowedForSession.has(name) && !isDangerousToolCall(name, input)) return false
  return true
}

const MAX_DIFF_CAPTURE_BYTES = 128 * 1024

function formatToolPath(rawPath: string | undefined, cwd?: string): string {
  const trimmed = (rawPath || "").trim()
  if (!trimmed) return ""
  if (!cwd) return trimmed
  const root = path.resolve(cwd)
  const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(root, trimmed)
  const rootNorm = process.platform === "win32" ? root.toLowerCase() : root
  const resNorm = process.platform === "win32" ? resolved.toLowerCase() : resolved
  if (resNorm === rootNorm) return "."
  if (resNorm.startsWith(rootNorm + path.sep)) {
    return path.relative(root, resolved).split(path.sep).join("/")
  }
  return trimmed
}

function resolveDiffPath(cwd: string, scope: Scope, rawPath: string): string | null {
  const trimmed = rawPath.trim()
  if (!trimmed) return null
  const root = path.resolve(cwd)
  const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(root, trimmed)
  if (scope === "expanded") return resolved
  const rootNorm = process.platform === "win32" ? root.toLowerCase() : root
  const resNorm = process.platform === "win32" ? resolved.toLowerCase() : resolved
  if (resNorm === rootNorm || resNorm.startsWith(rootNorm + path.sep)) {
    return resolved
  }
  return null
}

/**
 * Format a Claude-Code-style crisp verb + target label for a tool call,
 * relativizing paths inside `cwd` so UI cards never dump long absolute prefixes.
 */
export function friendlyToolLabel(
  name: string,
  input: Record<string, unknown>,
  cwd?: string,
): { verb: string; target: string; isReadOnly: boolean } {
  const ro = isReadOnlyTool(name)
  switch (name) {
    case "read_file":
      return { verb: "Read", target: formatToolPath(String(input.path || ""), cwd), isReadOnly: ro }
    case "read_many_files": {
      const paths = Array.isArray(input.paths) ? input.paths.map((p) => formatToolPath(String(p), cwd)) : []
      const target = paths.length <= 2 ? paths.join(", ") : `${paths.length} files`
      return { verb: "Read", target, isReadOnly: ro }
    }
    case "edit_file":
      return { verb: "Edit", target: formatToolPath(String(input.path || ""), cwd), isReadOnly: ro }
    case "write_file":
      return { verb: "Write", target: formatToolPath(String(input.path || ""), cwd), isReadOnly: ro }
    case "patch_file": {
      const lines = String(input.patch || "").split("\n").length
      const rel = input.path ? formatToolPath(String(input.path), cwd) : ""
      return { verb: "Patch", target: rel ? `${rel} (${lines} lines)` : `${lines} lines`, isReadOnly: ro }
    }
    case "grep": {
      const pat = String(input.pattern || "")
      const rel = input.path ? formatToolPath(String(input.path), cwd) : ""
      return {
        verb: "Search",
        target: rel && rel !== "." ? `/${pat}/ in ${rel}` : `/${pat}/`,
        isReadOnly: ro,
      }
    }
    case "glob": {
      const pat = String(input.pattern || "")
      const rel = input.path ? formatToolPath(String(input.path), cwd) : ""
      return {
        verb: "Glob",
        target: rel && rel !== "." ? `${pat} in ${rel}` : pat,
        isReadOnly: ro,
      }
    }
    case "list_dir":
      return {
        verb: "List",
        target: input.path ? formatToolPath(String(input.path), cwd) : ".",
        isReadOnly: ro,
      }
    case "exec":
    case "powershell_exec":
      return {
        verb: name === "powershell_exec" ? "PowerShell" : "Bash",
        target: String(input.command || "").replace(/\s+/g, " ").trim().slice(0, 110),
        isReadOnly: ro,
      }
    case "git_status": {
      const rel = input.path ? formatToolPath(String(input.path), cwd) : ""
      return { verb: "Git", target: rel && rel !== "." ? `status (${rel})` : "status", isReadOnly: ro }
    }
    case "git_diff": {
      const raw = input.file ? formatToolPath(String(input.file), cwd) : String(input.ref || "")
      const target = raw ? `diff ${raw}` : input.staged ? "diff --staged" : "diff"
      return { verb: "Git", target, isReadOnly: ro }
    }
    case "run_tests":
      return {
        verb: "Test",
        target: String(input.command || "auto-detect").replace(/\s+/g, " ").trim().slice(0, 90),
        isReadOnly: ro,
      }
    case "view_image":
      return { verb: "Image", target: formatToolPath(String(input.path || input.file || input.filePath || ""), cwd), isReadOnly: ro }
    case "bg_list":
      return { verb: "Jobs", target: "list", isReadOnly: ro }
    case "bg_tail":
      return { verb: "Jobs", target: `tail #${String(input.id ?? "?")}`, isReadOnly: ro }
    case "bg_kill":
      return { verb: "Jobs", target: `kill #${String(input.id ?? "?")}`, isReadOnly: ro }
    default:
      return { verb: name, target: summarizeToolCall(name, input), isReadOnly: ro }
  }
}

/**
 * Capture pre-edit file contents locally (capped at 128 KB) before executing
 * `edit_file` or `write_file` so the UI can render a real diff without adding
 * file payloads to the WS tool result sent back to the server.
 */
export function captureToolDiffBefore(
  cwd: string,
  scope: Scope,
  name: string,
  input: Record<string, unknown>,
): { path: string; before: string } | null {
  if (name !== "edit_file" && name !== "write_file") return null
  const raw = String(input.path || "")
  const resolved = resolveDiffPath(cwd, scope, raw)
  if (!resolved) return null
  try {
    if (!fs.existsSync(resolved)) {
      return name === "write_file" ? { path: resolved, before: "" } : null
    }
    const stat = fs.statSync(resolved)
    if (!stat.isFile() || stat.size > MAX_DIFF_CAPTURE_BYTES) return null
    return { path: resolved, before: fs.readFileSync(resolved, "utf8") }
  } catch {
    return null
  }
}

/**
 * Compute local UI diff data after `edit_file`, `write_file`, or `patch_file`
 * succeeds. Returns `null` on tool failure, oversized files, or non-edit tools.
 */
export function computeToolDiffAfter(
  beforeSnap: { path: string; before: string } | null,
  name: string,
  input: Record<string, unknown>,
  result: Record<string, unknown>,
): { filePath: string; oldText: string; newText: string } | { rawPatch: string } | null {
  if (!result || result.error) return null

  if (name === "patch_file") {
    const patch = String(input.patch || "")
    if (!patch.trim() || input.dry_run) return null
    return { rawPatch: patch }
  }

  if (name !== "edit_file" && name !== "write_file") return null
  if (!beforeSnap) return null

  const targetPath = typeof result.path === "string" && result.path ? result.path : beforeSnap.path
  try {
    const stat = fs.statSync(targetPath)
    if (!stat.isFile() || stat.size > MAX_DIFF_CAPTURE_BYTES) return null
    const after = fs.readFileSync(targetPath, "utf8")
    return {
      filePath: targetPath,
      oldText: beforeSnap.before,
      newText: after,
    }
  } catch {
    return null
  }
}

export function summarizeToolCall(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case "exec":
    case "powershell_exec":
      return String(input.command || "").replace(/\s+/g, " ").trim().slice(0, 110)
    case "read_file":
    case "write_file":
    case "edit_file":
    case "view_image":
      return String(input.path || "")
    case "read_many_files":
      return Array.isArray(input.paths) ? `${input.paths.length} files` : ""
    case "list_dir":
      return String(input.path || ".")
    case "grep":
      return `/${String(input.pattern || "")}/ ${input.path ? `in ${input.path}` : ""}`.trim()
    case "glob":
      return `${String(input.pattern || "")} ${input.path ? `in ${input.path}` : ""}`.trim()
    case "git_status":
    case "git_diff":
      return String(input.file || input.ref || input.path || ".")
    case "patch_file":
      return `apply patch (${String(input.patch || "").split("\n").length} lines)`
    case "run_tests":
      return String(input.command || "auto-detect")
    case "bg_tail":
    case "bg_kill":
      return `bg #${String(input.id ?? "?")}`
    default:
      return JSON.stringify(input || {}).slice(0, 90)
  }
}

export function detailToolCall(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case "exec":
    case "powershell_exec":
      return `${input.workdir ? `cwd: ${input.workdir}\n` : ""}${String(input.command || "")}`
    case "write_file": {
      const content = String(input.content || "")
      const lines = content.split("\n").length
      return `Write ${lines} line(s) (${Buffer.byteLength(content, "utf8")} bytes) → ${input.path}`
    }
    case "edit_file": {
      const oldPreview = String(input.old_text || "").slice(0, 160).replace(/\n/g, "↵")
      const newPreview = String(input.new_text || "").slice(0, 160).replace(/\n/g, "↵")
      return `Edit ${input.path}\n- ${oldPreview}\n+ ${newPreview}`
    }
    case "patch_file":
      return String(input.patch || "").slice(0, 500)
    default:
      return JSON.stringify(input, null, 2).slice(0, 500)
  }
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/\\\\]*")
    .replace(/\?/g, ".")
    .replace(/__DOUBLE_STAR__/g, ".*")
  return new RegExp(`^${escaped}$`, process.platform === "win32" ? "i" : "")
}

export class LocalToolExecutor {
  private cwd: string
  private scope: Scope
  private bgProcesses = new Map<number, BgProcess>()
  private nextBgId = 1

  constructor(cwd: string, scope: Scope = "strict") {
    this.cwd = path.resolve(cwd)
    this.scope = scope
  }

  public setScope(scope: Scope) {
    this.scope = scope
  }

  public setCwd(cwd: string) {
    this.cwd = path.resolve(cwd)
  }

  public getCwd(): string {
    return this.cwd
  }

  public cleanup() {
    for (const proc of this.bgProcesses.values()) {
      if (proc.running) {
        this.terminateChild(proc.child)
      }
    }
    this.bgProcesses.clear()
  }

  private resolvePath(rawPath: string | undefined, allowTemp = false): { path?: string; error?: string } {
    const target = rawPath && rawPath.trim() ? rawPath.trim() : this.cwd
    const resolved = path.isAbsolute(target) ? path.resolve(target) : path.resolve(this.cwd, target)
    if (this.scope === "expanded") return { path: resolved }

    const rootNorm = process.platform === "win32" ? this.cwd.toLowerCase() : this.cwd
    const resNorm = process.platform === "win32" ? resolved.toLowerCase() : resolved
    const inProject = resNorm === rootNorm || resNorm.startsWith(rootNorm + path.sep)
    if (inProject) return { path: resolved }

    if (allowTemp) {
      const tmp = path.resolve(os.tmpdir())
      const tmpNorm = process.platform === "win32" ? tmp.toLowerCase() : tmp
      if (resNorm === tmpNorm || resNorm.startsWith(tmpNorm + path.sep)) {
        return { path: resolved }
      }
    }

    return {
      error: `Path "${resolved}" is outside project root "${this.cwd}" (scope=strict). Ask the user to run /scope expanded to allow outside-project access.`,
    }
  }

  public async execute(name: string, input: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    try {
      switch (name) {
        case "read_file":
          return this.readFile(input)
        case "write_file":
          return this.writeFile(input)
        case "edit_file":
          return this.editFile(input)
        case "list_dir":
          return this.listDir(input)
        case "read_many_files":
          return this.readManyFiles(input)
        case "grep":
          return this.grep(input)
        case "glob":
          return this.glob(input)
        case "git_status":
          return this.gitStatus(input)
        case "git_diff":
          return this.gitDiff(input)
        case "patch_file":
          return this.patchFile(input)
        case "run_tests":
          return await this.runTests(input)
        case "exec":
          return await this.execCommand(input)
        case "powershell_exec":
          return await this.powershellExec(input)
        case "bg_list":
          return this.bgList()
        case "bg_tail":
          return this.bgTail(input)
        case "bg_kill":
          return this.bgKill(input)
        case "view_image":
          return this.viewImage(input)
        default:
          return { error: `Unknown local tool: ${name}` }
      }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  }

  private readFile(input: Record<string, unknown>): Record<string, unknown> {
    const raw = String(input.path || "")
    if (!raw) return { error: "path is required" }
    const safe = this.resolvePath(raw, true)
    if (safe.error || !safe.path) return { error: safe.error }

    const stat = fs.statSync(safe.path)
    if (stat.isDirectory()) return { error: `${safe.path} is a directory; use list_dir instead.` }

    const hasSlice = input.offset !== undefined || input.limit !== undefined
    if (!hasSlice && stat.size > 512 * 1024) {
      return {
        error: `File too large (${Math.round(stat.size / 1024)}KB). Pass offset and limit to read a slice.`,
        path: safe.path,
        size: stat.size,
      }
    }

    const rawText = fs.readFileSync(safe.path, "utf8")
    const lines = rawText.split(/\r?\n/)
    const offset = Math.max(0, Number(input.offset || 0))
    const limit = input.limit !== undefined ? Math.max(1, Number(input.limit)) : lines.length
    const sliced = lines.slice(offset, offset + limit)
    return {
      path: safe.path,
      content: sliced.join("\n"),
      size: stat.size,
      totalLines: lines.length,
      offset,
      returnedLines: sliced.length,
    }
  }

  private writeFile(input: Record<string, unknown>): Record<string, unknown> {
    const raw = String(input.path || "")
    if (!raw) return { error: "path is required" }
    const safe = this.resolvePath(raw, false)
    if (safe.error || !safe.path) return { error: safe.error }

    const content = String(input.content ?? "")
    fs.mkdirSync(path.dirname(safe.path), { recursive: true })
    if (input.append === true) {
      fs.appendFileSync(safe.path, content, "utf8")
    } else {
      fs.writeFileSync(safe.path, content, "utf8")
    }
    return {
      success: true,
      path: safe.path,
      bytes: Buffer.byteLength(content, "utf8"),
    }
  }

  private editFile(input: Record<string, unknown>): Record<string, unknown> {
    const raw = String(input.path || "")
    const oldText = String(input.old_text ?? "")
    const newText = String(input.new_text ?? "")
    if (!raw) return { error: "path is required" }
    if (!oldText) return { error: "old_text is required" }
    const safe = this.resolvePath(raw, false)
    if (safe.error || !safe.path) return { error: safe.error }

    const original = fs.readFileSync(safe.path, "utf8")
    const idx = original.indexOf(oldText)
    if (idx === -1) {
      return { error: `old_text not found in ${safe.path}` }
    }
    if (!input.all && original.indexOf(oldText, idx + 1) !== -1) {
      return {
        error: `old_text matched multiple locations in ${safe.path}. Include more surrounding context or pass all: true.`,
      }
    }

    const updated = input.all
      ? original.split(oldText).join(newText)
      : original.slice(0, idx) + newText + original.slice(idx + oldText.length)
    fs.writeFileSync(safe.path, updated, "utf8")
    return {
      success: true,
      path: safe.path,
      bytes: Buffer.byteLength(updated, "utf8"),
    }
  }

  private listDir(input: Record<string, unknown>): Record<string, unknown> {
    const safe = this.resolvePath(input.path ? String(input.path) : undefined, true)
    if (safe.error || !safe.path) return { error: safe.error }

    const includeHidden = Boolean(input.include_hidden)
    const maxEntries = Math.min(1000, Math.max(1, Number(input.max_entries || 200)))
    const rawEntries = fs.readdirSync(safe.path, { withFileTypes: true })
    const filtered = rawEntries.filter((e) => {
      if (!includeHidden && e.name.startsWith(".")) return false
      if (!includeHidden && NOISE_DIRS.has(e.name)) return false
      return true
    })
    filtered.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })

    const entries = filtered.slice(0, maxEntries).map((e) => {
      const full = path.join(safe.path!, e.name)
      let size = 0
      let mtime = ""
      try {
        const st = fs.statSync(full)
        size = st.size
        mtime = st.mtime.toISOString()
      } catch {
        // ignore broken symlink
      }
      return {
        name: e.name,
        path: e.name,
        type: e.isDirectory() ? "dir" : e.isSymbolicLink() ? "symlink" : "file",
        size,
        mtime,
      }
    })

    return {
      path: safe.path,
      entries,
      count: entries.length,
      total: filtered.length,
      truncated: filtered.length > maxEntries,
    }
  }

  private readManyFiles(input: Record<string, unknown>): Record<string, unknown> {
    const paths = Array.isArray(input.paths) ? input.paths.slice(0, 20).map(String) : []
    if (!paths.length) return { error: "paths array is required" }
    const offset = Math.max(0, Number(input.offset || 0))
    const limit = Math.max(1, Number(input.limit || 400))
    const files = paths.map((p) => {
      const res = this.readFile({ path: p, offset, limit })
      return { requested: p, ...res }
    })
    return { files, count: files.length }
  }

  private grep(input: Record<string, unknown>): Record<string, unknown> {
    const pattern = String(input.pattern || "")
    if (!pattern) return { error: "pattern is required" }
    const safe = this.resolvePath(input.path ? String(input.path) : undefined, true)
    if (safe.error || !safe.path) return { error: safe.error }

    const flags = input["-i"] ? "i" : ""
    let re: RegExp
    try {
      re = new RegExp(pattern, flags)
    } catch (e) {
      return { error: `Invalid regex: ${e instanceof Error ? e.message : String(e)}` }
    }
    const globRe = input.glob ? globToRegex(String(input.glob)) : null
    const hits: Array<{ file: string; line: number; text: string }> = []
    let truncated = false

    const walk = (dir: string) => {
      if (truncated) return
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const ent of entries) {
        if (truncated) return
        if (NOISE_DIRS.has(ent.name)) continue
        const full = path.join(dir, ent.name)
        if (ent.isDirectory()) {
          walk(full)
          continue
        }
        if (globRe && !globRe.test(ent.name)) continue
        let stat: fs.Stats
        try {
          stat = fs.statSync(full)
        } catch {
          continue
        }
        if (stat.size > 1024 * 1024) continue
        let buf: Buffer
        try {
          buf = fs.readFileSync(full)
        } catch {
          continue
        }
        // Skip likely binary files
        if (buf.subarray(0, 512).includes(0)) continue
        const lines = buf.toString("utf8").split(/\r?\n/)
        const rel = path.relative(safe.path!, full).split(path.sep).join("/")
        for (let i = 0; i < lines.length; i++) {
          if (re.test(lines[i])) {
            hits.push({
              file: rel,
              line: i + 1,
              text: lines[i].slice(0, 200),
            })
            if (hits.length >= 200) {
              truncated = true
              return
            }
          }
        }
      }
    }

    const st = fs.statSync(safe.path)
    if (st.isFile()) {
      const lines = fs.readFileSync(safe.path, "utf8").split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          hits.push({ file: path.basename(safe.path), line: i + 1, text: lines[i].slice(0, 200) })
          if (hits.length >= 200) {
            truncated = true
            break
          }
        }
      }
    } else {
      walk(safe.path)
    }

    return { count: hits.length, truncated, results: hits }
  }

  private glob(input: Record<string, unknown>): Record<string, unknown> {
    const pattern = String(input.pattern || "")
    if (!pattern) return { error: "pattern is required" }
    const safe = this.resolvePath(input.path ? String(input.path) : undefined, true)
    if (safe.error || !safe.path) return { error: safe.error }

    const re = globToRegex(pattern)
    const matches: string[] = []
    let truncated = false

    const walk = (dir: string) => {
      if (truncated) return
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const ent of entries) {
        if (truncated) return
        if (NOISE_DIRS.has(ent.name)) continue
        const full = path.join(dir, ent.name)
        const rel = path.relative(safe.path!, full).split(path.sep).join("/")
        if (ent.isDirectory()) {
          walk(full)
        } else if (re.test(ent.name) || re.test(rel)) {
          matches.push(rel)
          if (matches.length >= 500) {
            truncated = true
            return
          }
        }
      }
    }

    walk(safe.path)
    return { count: matches.length, truncated, files: matches }
  }

  private gitStatus(input: Record<string, unknown>): Record<string, unknown> {
    const safe = this.resolvePath(input.path ? String(input.path) : undefined, true)
    if (safe.error || !safe.path) return { error: safe.error }

    const branch = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: safe.path,
      encoding: "utf8",
      timeout: 5000,
    })
    if (branch.status !== 0) {
      return { error: (branch.stderr || "Not a git repository").trim() }
    }
    const status = spawnSync("git", ["status", "--short", "--branch"], {
      cwd: safe.path,
      encoding: "utf8",
      timeout: 5000,
    })
    const diffStat = spawnSync("git", ["diff", "--stat"], {
      cwd: safe.path,
      encoding: "utf8",
      timeout: 5000,
    })
    return {
      path: safe.path,
      branch: (branch.stdout || "").trim(),
      status: (status.stdout || "").trim(),
      diffStat: (diffStat.stdout || "").trim(),
    }
  }

  private gitDiff(input: Record<string, unknown>): Record<string, unknown> {
    const safe = this.resolvePath(input.path ? String(input.path) : undefined, true)
    if (safe.error || !safe.path) return { error: safe.error }

    const args = ["diff"]
    if (input.staged) args.push("--staged")
    if (input.stat) args.push("--stat")
    if (input.ref) args.push(String(input.ref))
    if (input.file) args.push("--", String(input.file))

    const limit = Math.min(100_000, Math.max(500, Number(input.limit || 20_000)))
    const res = spawnSync("git", args, {
      cwd: safe.path,
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer: 4 * 1024 * 1024,
    })
    if (res.status !== 0) {
      return { error: (res.stderr || "git diff failed").trim() }
    }
    const out = res.stdout || ""
    return {
      path: safe.path,
      truncated: out.length > limit,
      diff: out.slice(0, limit),
    }
  }

  private patchFile(input: Record<string, unknown>): Record<string, unknown> {
    const patch = String(input.patch || "")
    if (!patch.trim()) return { error: "patch is required" }
    const safe = this.resolvePath(input.path ? String(input.path) : undefined, false)
    if (safe.error || !safe.path) return { error: safe.error }

    const check = spawnSync("git", ["apply", "--check", "--whitespace=nowarn", "-"], {
      cwd: safe.path,
      input: patch,
      encoding: "utf8",
      timeout: 10_000,
    })
    if (check.status !== 0) {
      return { error: `Patch dry-run failed: ${(check.stderr || check.stdout || "").trim()}` }
    }
    if (input.dry_run) {
      return { ok: true, dryRun: true, message: "Patch applies cleanly." }
    }
    const apply = spawnSync("git", ["apply", "--whitespace=nowarn", "-"], {
      cwd: safe.path,
      input: patch,
      encoding: "utf8",
      timeout: 10_000,
    })
    if (apply.status !== 0) {
      return { error: `Patch apply failed: ${(apply.stderr || apply.stdout || "").trim()}` }
    }
    return { ok: true, applied: true }
  }

  private detectTestCommand(dir: string): string | null {
    const pkgPath = path.join(dir, "package.json")
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"))
        if (pkg?.scripts?.test) {
          if (fs.existsSync(path.join(dir, "bun.lock")) || fs.existsSync(path.join(dir, "bun.lockb"))) {
            return "bun test"
          }
          if (fs.existsSync(path.join(dir, "pnpm-lock.yaml"))) return "pnpm test"
          if (fs.existsSync(path.join(dir, "yarn.lock"))) return "yarn test"
          return "npm test"
        }
      } catch {
        // ignore
      }
    }
    if (fs.existsSync(path.join(dir, "go.mod"))) return "go test ./..."
    if (fs.existsSync(path.join(dir, "Cargo.toml"))) return "cargo test"
    if (fs.existsSync(path.join(dir, "pyproject.toml")) || fs.existsSync(path.join(dir, "pytest.ini"))) {
      return "pytest"
    }
    return null
  }

  private async runTests(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const safe = this.resolvePath(input.path ? String(input.path) : undefined, false)
    if (safe.error || !safe.path) return { error: safe.error }

    const command = input.command ? String(input.command) : this.detectTestCommand(safe.path)
    if (!command) return { error: "Could not detect a test command. Pass `command` explicitly." }
    const timeout = Math.min(600_000, Math.max(5_000, Number(input.timeout || 120_000)))
    return await this.execCommand({ command, workdir: safe.path, timeout })
  }

  private spawnShell(command: string, cwd: string): ChildProcess {
    if (process.platform === "win32") {
      return spawn("cmd.exe", ["/C", command], {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      })
    }
    return spawn("sh", ["-c", command], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    })
  }

  private terminateChild(child: ChildProcess) {
    if (!child.pid) return
    try {
      if (process.platform === "win32") {
        spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" })
      } else {
        process.kill(-child.pid, "SIGTERM")
        setTimeout(() => {
          try {
            process.kill(-child.pid!, "SIGKILL")
          } catch {
            // already gone
          }
        }, 1500)
      }
    } catch {
      try {
        child.kill("SIGKILL")
      } catch {
        // ignore
      }
    }
  }

  private async execCommand(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const command = String(input.command || "").trim()
    if (!command) return { error: "command is required" }

    const safe = this.resolvePath(input.workdir ? String(input.workdir) : undefined, false)
    if (safe.error || !safe.path) return { error: safe.error }

    if (input.background === true) {
      return this.spawnBackground(command, safe.path)
    }

    const timeoutMs = Math.min(600_000, Math.max(1000, Number(input.timeout || 30_000)))
    const maxBytes = Math.min(256 * 1024, Math.max(2048, Number(input.maxOutputBytes || 32 * 1024)))

    return await new Promise<Record<string, unknown>>((resolve) => {
      const child = this.spawnShell(command, safe.path!)
      let stdout = ""
      let stderr = ""
      let timedOut = false

      const timer = setTimeout(() => {
        timedOut = true
        this.terminateChild(child)
      }, timeoutMs)

      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdout.length < maxBytes) stdout += chunk.toString("utf8")
      })
      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderr.length < maxBytes) stderr += chunk.toString("utf8")
      })

      child.on("error", (err) => {
        clearTimeout(timer)
        resolve({ error: err.message })
      })

      child.on("close", (code) => {
        clearTimeout(timer)
        const out: Record<string, unknown> = {
          exitCode: code ?? (timedOut ? 124 : 0),
          output: stdout.slice(0, maxBytes),
        }
        if (stderr.trim()) out.stderr = stderr.slice(0, maxBytes)
        if (timedOut) out.error = `Command timed out after ${Math.round(timeoutMs / 1000)}s`
        resolve(out)
      })
    })
  }

  private async powershellExec(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const command = String(input.command || "")
    if (!command.trim()) return { error: "command is required" }
    const preferred = String(input.executable || "").trim()
    const exe =
      preferred ||
      (spawnSync(process.platform === "win32" ? "where" : "which", ["pwsh"], { stdio: "ignore" }).status === 0
        ? "pwsh"
        : "powershell")

    const timeoutMs = Math.min(600_000, Math.max(1000, Number(input.timeout || 120_000)))
    return await new Promise<Record<string, unknown>>((resolve) => {
      const child = spawn(exe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], {
        cwd: this.cwd,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      })
      let stdout = ""
      let stderr = ""
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        this.terminateChild(child)
      }, timeoutMs)

      child.stdout?.on("data", (c: Buffer) => {
        if (stdout.length < 64 * 1024) stdout += c.toString("utf8")
      })
      child.stderr?.on("data", (c: Buffer) => {
        if (stderr.length < 64 * 1024) stderr += c.toString("utf8")
      })
      child.on("error", (err) => {
        clearTimeout(timer)
        resolve({ error: err.message })
      })
      child.on("close", (code) => {
        clearTimeout(timer)
        const out: Record<string, unknown> = { exitCode: code ?? 0, output: stdout }
        if (stderr.trim()) out.stderr = stderr
        if (timedOut) out.error = `PowerShell timed out after ${Math.round(timeoutMs / 1000)}s`
        resolve(out)
      })
    })
  }

  private async spawnBackground(command: string, cwd: string): Promise<Record<string, unknown>> {
    const id = this.nextBgId++
    const child = this.spawnShell(command, cwd)
    const entry: BgProcess = {
      id,
      command,
      cwd,
      pid: child.pid,
      startedAt: Date.now(),
      running: true,
      exitCode: null,
      lines: [],
      child,
    }
    const pushLines = (chunk: Buffer, prefix = "") => {
      const parts = chunk.toString("utf8").split(/\r?\n/)
      for (const p of parts) {
        if (!p) continue
        entry.lines.push(prefix ? `${prefix}${p}` : p)
        if (entry.lines.length > 2000) entry.lines.splice(0, entry.lines.length - 2000)
      }
    }
    child.stdout?.on("data", (c: Buffer) => pushLines(c))
    child.stderr?.on("data", (c: Buffer) => pushLines(c, "[stderr] "))
    child.on("close", (code) => {
      entry.running = false
      entry.exitCode = code ?? 0
    })
    this.bgProcesses.set(id, entry)

    await new Promise((r) => setTimeout(r, 400))
    return {
      id,
      pid: entry.pid,
      running: entry.running,
      exitCode: entry.exitCode,
      command,
      earlyOutput: entry.lines.slice(-25).join("\n"),
    }
  }

  private bgList(): Record<string, unknown> {
    const processes = [...this.bgProcesses.values()].map((p) => ({
      id: p.id,
      pid: p.pid,
      command: p.command,
      cwd: p.cwd,
      running: p.running,
      exitCode: p.exitCode,
      startedAt: new Date(p.startedAt).toISOString(),
      lines: p.lines.length,
    }))
    return { processes, count: processes.length }
  }

  private bgTail(input: Record<string, unknown>): Record<string, unknown> {
    const id = Number(input.id)
    const proc = this.bgProcesses.get(id)
    if (!proc) return { error: `No background process with id ${id}` }
    const count = Math.min(500, Math.max(1, Number(input.lines || 80)))
    return {
      id: proc.id,
      running: proc.running,
      exitCode: proc.exitCode,
      output: proc.lines.slice(-count).join("\n"),
    }
  }

  private bgKill(input: Record<string, unknown>): Record<string, unknown> {
    const id = Number(input.id)
    const proc = this.bgProcesses.get(id)
    if (!proc) return { error: `No background process with id ${id}` }
    if (proc.running) {
      this.terminateChild(proc.child)
      proc.running = false
    }
    return { id, killed: true }
  }

  private viewImage(input: Record<string, unknown>): Record<string, unknown> {
    const raw = String(input.path || input.file || input.filePath || "").trim()
    if (!raw) return { error: "path is required" }
    const safe = this.resolvePath(raw, true)
    if (safe.error || !safe.path) return { error: safe.error }

    const ext = path.extname(safe.path).toLowerCase()
    const mediaTypes: Record<string, string> = {
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".gif": "image/gif",
    }
    const mediaType = mediaTypes[ext]
    if (!mediaType) {
      return { error: `Unsupported image type "${ext || "(none)"}". Supported: png, jpg, jpeg, webp, gif.` }
    }
    const buf = fs.readFileSync(safe.path)
    if (!buf.length) return { error: `${safe.path} is empty` }
    if (buf.length > 12 * 1024 * 1024) {
      return { error: `Image is ${Math.round(buf.length / 1048576)}MB; limit is 12MB.` }
    }
    return {
      ok: true,
      path: safe.path,
      bytes: buf.length,
      mediaType,
      _inlineImages: [{ mediaType, data: buf.toString("base64") }],
    }
  }
}
