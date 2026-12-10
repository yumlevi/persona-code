import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { PersonaCodeConfig } from "./types.ts"

export const APP_NAME = "Persona Code"
export const APP_VERSION = "0.2.1"
export const DEFAULT_SERVER_URL = ""

/**
 * Cross-platform config directory:
 * - Windows: %APPDATA%\persona-code
 * - macOS:   ~/Library/Application Support/persona-code (or $XDG_CONFIG_HOME/persona-code)
 * - Linux:   $XDG_CONFIG_HOME/persona-code or ~/.config/persona-code
 */
export function configDir(): string {
  if (process.env.PERSONA_CODE_CONFIG_DIR) {
    return path.resolve(process.env.PERSONA_CODE_CONFIG_DIR)
  }
  const home = os.homedir()
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming")
    return path.join(appData, "persona-code")
  }
  if (process.env.XDG_CONFIG_HOME) {
    return path.join(process.env.XDG_CONFIG_HOME, "persona-code")
  }
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "persona-code")
  }
  return path.join(home, ".config", "persona-code")
}

export function configPath(): string {
  return path.join(configDir(), "config.json")
}

export function normalizeServerUrl(raw: string): string {
  let s = String(raw || "").trim()
  if (!s) return DEFAULT_SERVER_URL
  if (!/^https?:\/\//i.test(s)) {
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(s)
    s = (isLocal ? "http://" : "https://") + s
  }
  return s.replace(/\/+$/, "")
}

export function loadConfig(): PersonaCodeConfig {
  const file = configPath()
  try {
    const raw = fs.readFileSync(file, "utf8")
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === "object") {
      return {
        serverUrl: normalizeServerUrl(parsed.serverUrl || DEFAULT_SERVER_URL),
        username: String(parsed.username || ""),
        deviceToken: parsed.deviceToken ? String(parsed.deviceToken) : undefined,
        deviceId: parsed.deviceId ? String(parsed.deviceId) : undefined,
        authMethod: parsed.authMethod === "invite" ? "invite" : "password",
        permissionMode: parsed.permissionMode || "yolo",
        theme: parsed.theme === "lumina" ? "lumina" : "oled",
        lastSessionByProject:
          parsed.lastSessionByProject && typeof parsed.lastSessionByProject === "object"
            ? parsed.lastSessionByProject
            : {},
      }
    }
  } catch {
    // missing or unreadable
  }
  return {
    serverUrl: normalizeServerUrl(process.env.PERSONA_SERVER_URL || DEFAULT_SERVER_URL),
    username: process.env.PERSONA_USERNAME || "",
    permissionMode: "yolo",
    theme: "oled",
    lastSessionByProject: {},
  }
}

export function saveConfig(cfg: PersonaCodeConfig): void {
  const dir = configDir()
  fs.mkdirSync(dir, { recursive: true })
  const file = configPath()
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 })
  try {
    fs.chmodSync(tmp, 0o600)
  } catch {
    // Windows chmod is partial; ignore
  }
  fs.renameSync(tmp, file)
}

export function clearCredentials(cfg: PersonaCodeConfig): PersonaCodeConfig {
  const next: PersonaCodeConfig = {
    ...cfg,
    deviceToken: undefined,
    deviceId: undefined,
  }
  saveConfig(next)
  return next
}
