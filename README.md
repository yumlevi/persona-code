<p align="center">
  <img src="assets/hero.webp" alt="Persona Code — Cross-platform OpenTUI terminal coding client for Persona" width="100%">
</p>

<p align="center">
  <img alt="Bun + OpenTUI" src="https://img.shields.io/badge/Runtime-Bun%20%2B%20OpenTUI-0b0d14?style=for-the-badge&logo=bun&logoColor=fbbf24">
  <img alt="Platforms" src="https://img.shields.io/badge/Platforms-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-0b0d14?style=for-the-badge&logoColor=38bdf8">
  <img alt="Tools" src="https://img.shields.io/badge/Local%20Tools-16%2B-0b0d14?style=for-the-badge&logoColor=34d399">
</p>

# Persona Code

Cross-platform terminal coding client for **Persona**, built on **OpenTUI + Solid** with **Persona Lumina** (and OLED True Black) branding. Runs natively on **macOS (Apple Silicon & Intel)**, **Linux (x64 & arm64)**, and **Windows (x64)**.

## Features
- **Lumina + OLED TUI** — Chromatic Meniscus Orb animated by Persona's 5 agent phases (`idle`, `thinking`, `tool`, `streaming`, `learning`), prism spectrum header, collapsible right-hand project/tool/graph-recall rail (`Ctrl+B`), and instant OLED toggle (`Ctrl+O`).
- **Full Persona Code wire protocol** — Password or invite-key login (`/api/spore-code/auth` (Persona Code gateway endpoint)), persistent device token + single-use WS ticket minting (`/api/spore-code/session`), session resume (`/sessions`), device-scoped model routing presets (`/presets`), live streaming, mid-turn interjections, abort (`Esc` / `Ctrl+C`), and graph recall events.
- **All 16+ local tools executed on your machine** — `read_file`, `write_file`, `edit_file`, `list_dir`, `read_many_files`, `grep`, `glob`, `git_status`, `git_diff`, `patch_file`, `run_tests`, `exec`, `bg_list`, `bg_tail`, `bg_kill`, `view_image`, plus Windows-native `powershell_exec`.
- **Interactive overlays** — Tool permission prompts (with dangerous-command flagging and session-remember), `ask_user` single/multi/open modals, Plan Mode 3-stage interview (`QUESTIONS:` → `RESEARCH` → `REVIEW` → `BUILD_PLAN` → `PLAN_READY`), session switcher, and routing-preset switcher.
- **Cross-platform paths & shells** — `sh -c` on macOS/Linux, `cmd.exe /C` + `powershell_exec` (`pwsh`/`powershell`) on Windows, and platform-native config paths (`~/Library/Application Support/persona-code`, `~/.config/persona-code`, `%APPDATA%\persona-code`).

## Run from source (Bun)
```bash
bun install
bun run dev
# or point at a specific project / server:
bun run dev /path/to/repo --server https://persona.example.com
```

## Build standalone binaries (macOS, Linux, Windows)
Install cross-platform OpenTUI native libs once, then compile:
```bash
bun install --os="*" --cpu="*" --libc="*" @opentui/core@0.9.17
bun run build:all
```

Outputs in `dist/`:
- `persona-code-darwin-arm64` (macOS Apple Silicon)
- `persona-code-darwin-x64` (macOS Intel)
- `persona-code-linux-x64` (Linux x64)
- `persona-code-linux-arm64` (Linux arm64)
- `persona-code-win32-x64.exe` (Windows x64)

## Keybinds & Slash Commands
- `Tab` — Toggle **Execute** ↔ **Plan** mode
- `Ctrl+B` — Toggle right context rail
- `Ctrl+O` — Toggle **Lumina** ↔ **OLED True Black**
- `Esc` — Abort active turn / close overlay
- `Ctrl+C` — Abort active turn (or quit when idle)
- `/mode`, `/scope`, `/perm`, `/sessions`, `/new`, `/presets`, `/theme`, `/thinking`, `/clear`, `/stop`, `/init`, `/logout`, `/help`
