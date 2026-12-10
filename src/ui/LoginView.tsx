import { createSignal, For, Show } from "solid-js"
import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/solid"
import type { PersonaPalette } from "../theme.ts"
import { PRISM_SPECTRUM } from "../theme.ts"
import { APP_NAME, APP_VERSION, DEFAULT_SERVER_URL } from "../config.ts"
import { authenticateWithInviteKey, authenticateWithPassword } from "../protocol.ts"

export interface LoginSuccess {
  serverUrl: string
  username: string
  deviceToken: string
  deviceId?: string
  wsTicket?: string
  authMethod: "password" | "invite"
}

export function LoginView(props: {
  theme: PersonaPalette
  initialServerUrl: string
  initialUsername: string
  onSuccess: (res: LoginSuccess) => void
  onQuit: () => void
}) {
  const dims = useTerminalDimensions()
  const [serverUrl, setServerUrl] = createSignal(props.initialServerUrl || DEFAULT_SERVER_URL)
  const [username, setUsername] = createSignal(props.initialUsername || "")
  const [secret, setSecret] = createSignal("")
  const [revealSecret, setRevealSecret] = createSignal(false)
  const [authMethod, setAuthMethod] = createSignal<"password" | "invite">("password")
  const [focusIdx, setFocusIdx] = createSignal<0 | 1 | 2>(props.initialUsername ? 2 : 1)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)

  const submit = async () => {
    if (busy()) return
    const srv = serverUrl().trim()
    const user = username().trim()
    const sec = secret()
    if (!srv || !user || !sec) {
      setError("Server URL, username, and credentials are all required.")
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res =
        authMethod() === "password"
          ? await authenticateWithPassword(srv, user, sec)
          : await authenticateWithInviteKey(srv, user, sec)
      if (!res.ok || !res.deviceToken) {
        setError(res.error || "Authentication failed")
        setBusy(false)
        return
      }
      props.onSuccess({
        serverUrl: srv,
        username: res.user || user,
        deviceToken: res.deviceToken,
        deviceId: res.deviceId,
        wsTicket: res.token,
        authMethod: authMethod(),
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  usePaste((event) => {
    if (focusIdx() !== 2 || busy()) return
    const pasted = new TextDecoder().decode(event.bytes).replace(/[\r\n]/g, "")
    if (pasted) {
      setSecret((prev) => prev + pasted)
      setError(null)
    }
  })

  useKeyboard((key) => {
    if (key.ctrl && key.name === "c") {
      props.onQuit()
      return
    }
    if (key.name === "tab") {
      key.preventDefault()
      setFocusIdx(((focusIdx() + (key.shift ? 2 : 1)) % 3) as 0 | 1 | 2)
      return
    }
    if (key.ctrl && key.name === "t") {
      key.preventDefault()
      setAuthMethod(authMethod() === "password" ? "invite" : "password")
      setError(null)
      return
    }
    if (key.ctrl && key.name === "r") {
      key.preventDefault()
      setRevealSecret((v) => !v)
      return
    }

    // Custom masked secret editor when field 2 is focused so plaintext never renders on screen
    if (focusIdx() === 2 && !busy()) {
      if (key.name === "return" || key.name === "linefeed" || key.name === "kpenter") {
        void submit()
        return
      }
      if (key.name === "backspace") {
        setSecret((prev) => prev.slice(0, -1))
        return
      }
      if (key.ctrl && key.name === "u") {
        setSecret("")
        return
      }
      if (key.ctrl && key.name === "w") {
        setSecret((prev) => prev.replace(/\s*\S+\s*$/, ""))
        return
      }
      if (!key.ctrl && !key.meta && !key.option) {
        const ch = key.name === "space" ? " " : key.sequence
        if (ch && ch.length === 1 && ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f) {
          setSecret((prev) => prev + ch)
          setError(null)
        }
      }
    }
  })

  const cardWidth = () => Math.max(40, Math.min(62, dims().width - 4))
  const compact = () => dims().height <= 21
  const secretPlaceholder = () =>
    authMethod() === "password" ? "Account password" : "Instance invite key"

  const displayedSecret = () => {
    const val = secret()
    if (!val) return ""
    const raw = revealSecret() ? val : "•".repeat(val.length)
    const maxChars = Math.max(12, cardWidth() - 8)
    return raw.length > maxChars ? raw.slice(raw.length - maxChars) : raw
  }

  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
      backgroundColor={props.theme.bg}
      justifyContent="center"
      alignItems="center"
      padding={1}
    >
      <box
        flexDirection="column"
        width={cardWidth()}
        maxWidth="96%"
        backgroundColor={props.theme.bgElevated}
        border
        borderStyle="rounded"
        borderColor={props.theme.borderStrong}
        paddingLeft={2}
        paddingRight={2}
        paddingTop={1}
        paddingBottom={1}
        gap={0}
      >
        <box flexDirection="row" justifyContent="space-between" alignItems="center">
          <text wrapMode="none" truncate>
            <span style={{ fg: props.theme.prismCyan, bold: true }}>◉ </span>
            <span style={{ fg: props.theme.text, bold: true }}>{APP_NAME}</span>
            <span style={{ fg: props.theme.textMuted }}> v{APP_VERSION}</span>
          </text>
          <text wrapMode="none">
            <For each={[...PRISM_SPECTRUM]}>
              {(c) => <span style={{ fg: c }}>━</span>}
            </For>
          </text>
        </box>

        <Show when={!compact()}>
          <text fg={props.theme.textMuted} wrapMode="none" truncate>
            Sign in to connect this terminal to your Persona server.
          </text>
        </Show>

        <box flexDirection="column" gap={0} marginTop={1}>
          <text fg={focusIdx() === 0 ? props.theme.accent : props.theme.textSoft} wrapMode="none" truncate>
            Server URL {focusIdx() === 0 ? "▸" : ""}
          </text>
          <input
            value={serverUrl()}
            placeholder="https://persona.example.com"
            focused={focusIdx() === 0}
            backgroundColor={props.theme.bgComposer}
            focusedBackgroundColor={props.theme.bgComposer}
            textColor={props.theme.text}
            placeholderColor={props.theme.textDim}
            onInput={setServerUrl}
            onSubmit={() => setFocusIdx(1)}
          />
        </box>

        <box flexDirection="column" gap={0} marginTop={1}>
          <text fg={focusIdx() === 1 ? props.theme.accent : props.theme.textSoft} wrapMode="none" truncate>
            Username {focusIdx() === 1 ? "▸" : ""}
          </text>
          <input
            value={username()}
            placeholder="alice"
            focused={focusIdx() === 1}
            backgroundColor={props.theme.bgComposer}
            focusedBackgroundColor={props.theme.bgComposer}
            textColor={props.theme.text}
            placeholderColor={props.theme.textDim}
            onInput={setUsername}
            onSubmit={() => setFocusIdx(2)}
          />
        </box>

        <box flexDirection="column" gap={0} marginTop={1}>
          <box flexDirection="row" justifyContent="space-between" gap={1}>
            <text fg={focusIdx() === 2 ? props.theme.accent : props.theme.textSoft} wrapMode="none" truncate>
              {authMethod() === "password" ? "Password" : "Invite Key"} {focusIdx() === 2 ? "▸" : ""}
            </text>
            <text fg={props.theme.textDim} wrapMode="none" truncate>
              ^T {authMethod() === "password" ? "invite" : "pass"} · ^R {revealSecret() ? "hide" : "show"}
            </text>
          </box>
          <box
            width="100%"
            height={1}
            backgroundColor={props.theme.bgComposer}
          >
            <text wrapMode="none" truncate>
              <Show
                when={secret().length > 0}
                fallback={
                  <>
                    <Show when={focusIdx() === 2}>
                      <span style={{ fg: props.theme.prismCyan, bold: true }}>▏</span>
                    </Show>
                    <span style={{ fg: props.theme.textDim }}>{secretPlaceholder()}</span>
                  </>
                }
              >
                <span style={{ fg: props.theme.text }}>{displayedSecret()}</span>
                <Show when={focusIdx() === 2}>
                  <span style={{ fg: props.theme.prismCyan, bold: true }}>▏</span>
                </Show>
              </Show>
            </text>
          </box>
        </box>

        <Show when={error()}>
          <text fg={props.theme.bad} marginTop={1} wrapMode="none" truncate>
            ✕ {error()}
          </text>
        </Show>

        <box flexDirection="row" justifyContent="space-between" gap={1} marginTop={1}>
          <text fg={props.theme.textMuted} wrapMode="none" truncate flexShrink={1}>
            {busy() ? "Authenticating…" : "Tab next · Enter submit · ^C quit"}
          </text>
          <text fg={props.theme.prismViolet} wrapMode="none" flexShrink={0}>
            {authMethod() === "password" ? "Password" : "Invite"}
          </text>
        </box>
      </box>
    </box>
  )
}
