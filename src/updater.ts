import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { APP_VERSION, normalizeServerUrl } from "./config.ts"

export interface ReleaseAsset {
  file: string
  sha256: string
  size: number
}

export interface ReleaseManifest {
  version: string
  builtAt?: string
  assets: Record<string, ReleaseAsset>
}

export interface UpdateCheckResult {
  supported: boolean
  updateAvailable: boolean
  currentVersion: string
  latestVersion?: string
  assetKey?: string
  asset?: ReleaseAsset
  downloadUrl?: string
  reason?: string
}

export function currentAssetKey(): string | null {
  const osPart =
    process.platform === "darwin"
      ? "darwin"
      : process.platform === "linux"
        ? "linux"
        : process.platform === "win32"
          ? "win32"
          : null
  const archPart = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x64" : null
  if (!osPart || !archPart) return null
  if (osPart === "win32" && archPart !== "x64") return null
  return `${osPart}-${archPart}`
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((n) => parseInt(n, 10) || 0)
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

export function isCompiledBinary(): boolean {
  const exe = path.basename(process.execPath).toLowerCase()
  return !exe.startsWith("bun") && !exe.startsWith("node")
}

export function releaseBaseUrl(serverUrl: string): string {
  const envBase = process.env.PERSONA_CODE_BASE_URL?.trim()
  if (envBase) return envBase.replace(/\/+$/, "")
  return `${normalizeServerUrl(serverUrl)}/public/persona-code`
}

export async function checkForUpdate(serverUrl: string): Promise<UpdateCheckResult> {
  const assetKey = currentAssetKey()
  if (!assetKey) {
    return {
      supported: false,
      updateAvailable: false,
      currentVersion: APP_VERSION,
      reason: `Unsupported platform ${process.platform}/${process.arch}`,
    }
  }

  const base = releaseBaseUrl(serverUrl)
  const manifestUrl = `${base}/version.json`
  try {
    const res = await fetch(manifestUrl, {
      headers: { "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      return {
        supported: true,
        updateAvailable: false,
        currentVersion: APP_VERSION,
        assetKey,
        reason: `Manifest fetch failed (HTTP ${res.status})`,
      }
    }
    const manifest = (await res.json()) as ReleaseManifest
    const asset = manifest?.assets?.[assetKey]
    if (!manifest?.version || !asset?.file) {
      return {
        supported: true,
        updateAvailable: false,
        currentVersion: APP_VERSION,
        assetKey,
        reason: `No release asset for ${assetKey}`,
      }
    }

    const cmp = compareSemver(manifest.version, APP_VERSION)
    let updateAvailable = cmp > 0
    if (cmp === 0 && asset.sha256 && isCompiledBinary()) {
      try {
        const localSha = sha256File(process.execPath)
        if (localSha !== asset.sha256) {
          updateAvailable = true
        }
      } catch {
        // ignore local hash error
      }
    }

    return {
      supported: true,
      updateAvailable,
      currentVersion: APP_VERSION,
      latestVersion: manifest.version,
      assetKey,
      asset,
      downloadUrl: `${base}/${asset.file}`,
    }
  } catch (err) {
    return {
      supported: true,
      updateAvailable: false,
      currentVersion: APP_VERSION,
      assetKey,
      reason: err instanceof Error ? err.message : String(err),
    }
  }
}

export function sha256File(filePath: string): string {
  const hash = crypto.createHash("sha256")
  const fd = fs.openSync(filePath, "r")
  try {
    const buf = Buffer.alloc(1024 * 1024)
    let bytesRead = 0
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead))
    }
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest("hex")
}

export async function performSelfUpdate(
  serverUrl: string,
  onProgress?: (msg: string) => void,
): Promise<{ ok: boolean; updated: boolean; version?: string; message: string }> {
  if (!isCompiledBinary()) {
    return {
      ok: false,
      updated: false,
      message: "Running from source (bun/node); self-update only applies to the installed `persona` binary.",
    }
  }

  onProgress?.("Checking latest version…")
  const check = await checkForUpdate(serverUrl)
  if (!check.supported || !check.downloadUrl || !check.asset || !check.latestVersion) {
    return { ok: false, updated: false, message: check.reason || "Update check failed." }
  }
  if (!check.updateAvailable) {
    return {
      ok: true,
      updated: false,
      version: check.currentVersion,
      message: `Already up to date (v${check.currentVersion}).`,
    }
  }

  const targetPath = fs.realpathSync(process.execPath)
  const targetDir = path.dirname(targetPath)
  const tmpPath = path.join(targetDir, `.persona-update-${process.pid}-${Date.now()}.tmp`)

  onProgress?.(`Downloading v${check.latestVersion} (${(check.asset.size / 1024 / 1024).toFixed(1)} MB)…`)
  try {
    const res = await fetch(check.downloadUrl, { signal: AbortSignal.timeout(120_000) })
    if (!res.ok) {
      return { ok: false, updated: false, message: `Download failed (HTTP ${res.status})` }
    }
    const buf = Buffer.from(await res.arrayBuffer())
    fs.writeFileSync(tmpPath, buf)

    if (check.asset.sha256) {
      onProgress?.("Verifying SHA-256 checksum…")
      const actualSha = sha256File(tmpPath)
      if (actualSha !== check.asset.sha256) {
        try {
          fs.unlinkSync(tmpPath)
        } catch {}
        return {
          ok: false,
          updated: false,
          message: `Checksum mismatch (expected ${check.asset.sha256.slice(0, 12)}, got ${actualSha.slice(0, 12)})`,
        }
      }
    }

    if (process.platform === "win32") {
      // Windows locks the running .exe against overwrite/delete, but allows renaming it aside.
      const backupPath = `${targetPath}.old`
      try {
        if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath)
      } catch {}
      fs.renameSync(targetPath, backupPath)
      try {
        fs.renameSync(tmpPath, targetPath)
      } catch (err) {
        try {
          fs.renameSync(backupPath, targetPath)
        } catch {}
        throw err
      }
      // Best-effort cleanup of .old on next run or via background shell
    } else {
      fs.chmodSync(tmpPath, 0o755)
      if (process.platform === "darwin") {
        spawnSync("xattr", ["-d", "com.apple.quarantine", tmpPath], { stdio: "ignore" })
      }
      fs.renameSync(tmpPath, targetPath)
    }

    // Keep sibling persona-code symlink/copy in sync if present
    const targetBase = path.basename(targetPath)
    const siblingName =
      process.platform === "win32"
        ? targetBase.toLowerCase() === "persona.exe"
          ? "persona-code.exe"
          : "persona.exe"
        : targetBase === "persona"
          ? "persona-code"
          : "persona"
    const siblingPath = path.join(targetDir, siblingName)
    try {
      if (fs.existsSync(siblingPath)) {
        const st = fs.lstatSync(siblingPath)
        if (!st.isSymbolicLink() && process.platform === "win32") {
          fs.copyFileSync(targetPath, siblingPath)
        }
      }
    } catch {
      // non-fatal
    }

    return {
      ok: true,
      updated: true,
      version: check.latestVersion,
      message: `Updated to v${check.latestVersion}. Restart \`persona\` to run the new version.`,
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {}
    return {
      ok: false,
      updated: false,
      message: `Update failed: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

export function cleanupOldWindowsBinary(): void {
  if (process.platform !== "win32" || !isCompiledBinary()) return
  try {
    const oldPath = `${fs.realpathSync(process.execPath)}.old`
    if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath)
  } catch {
    // ignore
  }
}

export function defaultCommandName(): string {
  return os.platform() === "win32" ? "persona" : "persona"
}
