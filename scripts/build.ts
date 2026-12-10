import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import solidPlugin from "@opentui/solid/bun-plugin"
import { APP_VERSION } from "../src/config.ts"

const ALL_TARGETS = [
  { key: "darwin-arm64", target: "bun-darwin-arm64", outfile: "dist/persona-code-darwin-arm64" },
  { key: "darwin-x64", target: "bun-darwin-x64", outfile: "dist/persona-code-darwin-x64" },
  { key: "linux-x64", target: "bun-linux-x64", outfile: "dist/persona-code-linux-x64" },
  { key: "linux-arm64", target: "bun-linux-arm64", outfile: "dist/persona-code-linux-arm64" },
  { key: "win32-x64", target: "bun-windows-x64", outfile: "dist/persona-code-win32-x64.exe" },
] as const

const buildAll = process.argv.includes("--all")
const explicitTarget = process.argv.find((a) => a.startsWith("--target="))?.split("=")[1]

function hostTarget() {
  const osPart =
    process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux"
  const archPart = process.arch === "arm64" ? "arm64" : "x64"
  const ext = process.platform === "win32" ? ".exe" : ""
  return {
    key: `${process.platform}-${archPart}`,
    target: `bun-${osPart}-${archPart}` as (typeof ALL_TARGETS)[number]["target"],
    outfile: `dist/persona-code-${process.platform}-${archPart}${ext}`,
  }
}

const targets = buildAll
  ? [...ALL_TARGETS]
  : explicitTarget
    ? ALL_TARGETS.filter((t) => t.target === explicitTarget)
    : [hostTarget()]

if (!targets.length) {
  console.error(`Unknown target "${explicitTarget}". Valid: ${ALL_TARGETS.map((t) => t.target).join(", ")}`)
  process.exit(1)
}

fs.mkdirSync(path.resolve("dist"), { recursive: true })

const assets: Record<string, { file: string; sha256: string; size: number }> = {}

for (const item of targets) {
  console.log(`Building ${item.target} -> ${item.outfile}...`)
  const res = await Bun.build({
    entrypoints: ["./src/cli.tsx"],
    target: "bun",
    minify: true,
    sourcemap: "none",
    plugins: [solidPlugin],
    compile: {
      target: item.target,
      outfile: item.outfile,
      autoloadBunfig: false,
      autoloadTsconfig: false,
    },
  })
  if (!res.success) {
    console.error(`Build failed for ${item.target}:`)
    for (const log of res.logs) console.error(log)
    process.exit(1)
  }
  const stat = fs.statSync(item.outfile)
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(item.outfile)).digest("hex")
  assets[item.key] = {
    file: path.basename(item.outfile),
    sha256,
    size: stat.size,
  }
  const sizeMb = (stat.size / 1024 / 1024).toFixed(1)
  console.log(`  ✓ ${item.outfile} (${sizeMb} MB, sha256:${sha256.slice(0, 12)})`)
}

const manifestPath = path.resolve("dist/version.json")
const manifest = {
  version: APP_VERSION,
  builtAt: new Date().toISOString(),
  assets,
}
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n")
console.log(`  ✓ dist/version.json (v${APP_VERSION})`)
