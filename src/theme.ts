import type { AgentPhase, PlanQuestion } from "./types.ts"

export interface PersonaPalette {
  name: "lumina" | "oled"
  bg: string
  bgSidebar: string
  bgElevated: string
  bgComposer: string
  bgCard: string
  border: string
  borderStrong: string
  text: string
  textSoft: string
  textMuted: string
  textDim: string
  accent: string
  prismViolet: string
  prismBlue: string
  prismCyan: string
  prismEmerald: string
  prismAmber: string
  prismRose: string
  ok: string
  warn: string
  bad: string
  diffAddBg: string
  diffRemoveBg: string
  diffContextBg: string
  diffAddFg: string
  diffRemoveFg: string
  codeKeyword: string
  codeString: string
  codeComment: string
  codeNumber: string
  codeType: string
  codeFunc: string
  scrimBg: string
}

export const LUMINA_THEME: PersonaPalette = {
  name: "lumina",
  bg: "#15151b",
  bgSidebar: "#111116",
  bgElevated: "#20202b",
  bgComposer: "#1a1a23",
  bgCard: "#1d1d26",
  border: "#2e2e3d",
  borderStrong: "#48485e",
  text: "#f3f3f7",
  textSoft: "#c9c9d4",
  textMuted: "#9b9bb0",
  textDim: "#7d7d94",
  accent: "#a78bfa",
  prismViolet: "#a78bfa",
  prismBlue: "#60a5fa",
  prismCyan: "#38bdf8",
  prismEmerald: "#34d399",
  prismAmber: "#fbbf24",
  prismRose: "#fb7185",
  ok: "#34d399",
  warn: "#fbbf24",
  bad: "#f87171",
  diffAddBg: "#152b23",
  diffRemoveBg: "#2e1820",
  diffContextBg: "#191922",
  diffAddFg: "#4ade80",
  diffRemoveFg: "#fb7185",
  codeKeyword: "#c084fc",
  codeString: "#6ee7b7",
  codeComment: "#86869e",
  codeNumber: "#fbbf24",
  codeType: "#38bdf8",
  codeFunc: "#93c5fd",
  scrimBg: "#0b0b10",
}

export const OLED_THEME: PersonaPalette = {
  name: "oled",
  bg: "#000000",
  bgSidebar: "#000000",
  bgElevated: "#14141d",
  bgComposer: "#0d0d14",
  bgCard: "#111118",
  border: "#2b2b3a",
  borderStrong: "#46465c",
  text: "#f5f5fa",
  textSoft: "#ccccd8",
  textMuted: "#9a9ab0",
  textDim: "#7a7a90",
  accent: "#a78bfa",
  prismViolet: "#a78bfa",
  prismBlue: "#60a5fa",
  prismCyan: "#38bdf8",
  prismEmerald: "#34d399",
  prismAmber: "#fbbf24",
  prismRose: "#fb7185",
  ok: "#34d399",
  warn: "#fbbf24",
  bad: "#f87171",
  diffAddBg: "#0d2219",
  diffRemoveBg: "#271018",
  diffContextBg: "#0b0b11",
  diffAddFg: "#4ade80",
  diffRemoveFg: "#fb7185",
  codeKeyword: "#c084fc",
  codeString: "#6ee7b7",
  codeComment: "#82829a",
  codeNumber: "#fbbf24",
  codeType: "#38bdf8",
  codeFunc: "#93c5fd",
  scrimBg: "#050508",
}

export function getTheme(name: "lumina" | "oled"): PersonaPalette {
  return name === "oled" ? OLED_THEME : LUMINA_THEME
}

/**
 * Chromatic Meniscus Orb colors per Persona agent phase, matching Lumina's 5-state prism palettes.
 */
export function phaseColor(phase: AgentPhase, theme: PersonaPalette): string {
  switch (phase) {
    case "thinking":
      return theme.prismViolet
    case "tool":
      return theme.prismBlue
    case "streaming":
      return theme.prismCyan
    case "learning":
      return theme.prismEmerald
    case "connecting":
      return theme.prismAmber
    case "offline":
      return theme.prismRose
    case "idle":
    default:
      return theme.accent
  }
}

export const ORB_FRAMES = ["◐", "◓", "◑", "◒"] as const

export const PRISM_SPECTRUM = [
  "#fb7185",
  "#fbbf24",
  "#34d399",
  "#38bdf8",
  "#60a5fa",
  "#a78bfa",
] as const

export function parsePlanSentinels(text: string): {
  questions?: PlanQuestion[]
  noInterviewNeeded?: string
  noFollowupQuestions?: string
  researchDone?: boolean
  planReady?: boolean
} {
  const trimmed = text.trim()
  const out: ReturnType<typeof parsePlanSentinels> = {}

  const noInterview = trimmed.match(/^NO_INTERVIEW_NEEDED:\s*(.+)$/m)
  if (noInterview) out.noInterviewNeeded = noInterview[1].trim()

  const noFollowup = trimmed.match(/^NO_FOLLOWUP_QUESTIONS:\s*(.+)$/m)
  if (noFollowup) out.noFollowupQuestions = noFollowup[1].trim()

  if (/^RESEARCH_DONE\b/m.test(trimmed)) out.researchDone = true
  if (/^PLAN_READY\s*$/m.test(trimmed)) out.planReady = true

  const qBlock = trimmed.match(/QUESTIONS:\s*```(?:json)?\s*([\s\S]*?)```/i)
  if (qBlock) {
    try {
      const parsed = JSON.parse(qBlock[1])
      if (Array.isArray(parsed)) {
        const qs: PlanQuestion[] = parsed
          .filter((item) => item && typeof item.text === "string")
          .map((item) => ({
            text: String(item.text),
            type: item.type === "multi" ? "multi" : item.type === "open" ? "open" : "single",
            options: Array.isArray(item.options) ? item.options.map(String) : undefined,
          }))
        if (qs.length) out.questions = qs
      }
    } catch {
      // ignore malformed JSON
    }
  }
  return out
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)}s`
  const m = Math.floor(s / 60)
  const rem = Math.round(s % 60)
  return `${m}m${rem}s`
}

export function formatTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, "0")
  const mm = String(d.getMinutes()).padStart(2, "0")
  return `${hh}:${mm}`
}
