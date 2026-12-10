#!/usr/bin/env bun
import fs from "node:fs"
import path from "node:path"
import { render } from "@opentui/solid"
import { App } from "./App.tsx"
import { APP_NAME, APP_VERSION, configPath, DEFAULT_SERVER_URL, loadConfig } from "./config.ts"
import { cleanupOldWindowsBinary, performSelfUpdate } from "./updater.ts"
import type { Mode, Scope } from "./types.ts"

function printHelp() {
  console.log(`${APP_NAME} v${APP_VERSION} — Cross-platform terminal coding client for Persona

Usage:
  persona [directory] [options]
  persona update        Check and install the latest version

Options:
  -s, --server <url>    Persona server URL (default: ${DEFAULT_SERVER_URL})
  -r, --resume <id>     Resume a specific session ID
  -m, --mode <mode>     Initial mode: execute | plan (default: execute)
      --scope <scope>   Path scope: strict | expanded (default: strict)
      --login           Force sign-in screen even if already authenticated
  -v, --version         Print version
  -h, --help            Show this help

Config file:
  ${configPath()}
`)
}

function parseArgs(argv: string[]) {
  let cwd = process.cwd()
  let serverUrl: string | undefined
  let resumeSessionId: string | undefined
  let initialMode: Mode | undefined
  let initialScope: Scope | undefined
  let forceLogin = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "-h" || arg === "--help") {
      printHelp()
      process.exit(0)
    }
    if (arg === "-v" || arg === "--version") {
      console.log(`${APP_NAME} v${APP_VERSION}`)
      process.exit(0)
    }
    if (arg === "--login") {
      forceLogin = true
      continue
    }
    if ((arg === "-s" || arg === "--server") && argv[i + 1]) {
      serverUrl = argv[++i]
      continue
    }
    if ((arg === "-r" || arg === "--resume") && argv[i + 1]) {
      resumeSessionId = argv[++i]
      continue
    }
    if ((arg === "-m" || arg === "--mode") && argv[i + 1]) {
      const m = argv[++i]
      if (m === "plan" || m === "execute") initialMode = m
      continue
    }
    if (arg === "--scope" && argv[i + 1]) {
      const sc = argv[++i]
      if (sc === "strict" || sc === "expanded") initialScope = sc
      continue
    }
    if (!arg.startsWith("-")) {
      const resolved = path.resolve(arg)
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        cwd = resolved
      } else {
        console.error(`Error: directory not found: ${resolved}`)
        process.exit(1)
      }
    }
  }

  return { cwd, serverUrl, resumeSessionId, initialMode, initialScope, forceLogin }
}

const rawArgs = process.argv.slice(2)
cleanupOldWindowsBinary()

if (rawArgs[0] === "update" || rawArgs[0] === "upgrade") {
  const sIdx = rawArgs.findIndex((a) => a === "-s" || a === "--server")
  const serverOverride = sIdx >= 0 ? rawArgs[sIdx + 1] : undefined
  const cfg = loadConfig()
  const serverUrl = serverOverride || cfg.serverUrl || DEFAULT_SERVER_URL
  const res = await performSelfUpdate(serverUrl, (msg) => console.log(msg))
  console.log(res.message)
  process.exit(res.ok ? 0 : 1)
}

const opts = parseArgs(rawArgs)

await render(
  () => (
    <App
      cwd={opts.cwd}
      serverUrl={opts.serverUrl}
      resumeSessionId={opts.resumeSessionId}
      initialMode={opts.initialMode}
      initialScope={opts.initialScope}
      forceLogin={opts.forceLogin}
    />
  ),
  {
    exitOnCtrlC: false,
    useKittyKeyboard: {},
    targetFps: 30,
    consoleOptions: {
      startInDebugMode: false,
    },
  },
)
