import { BoxRenderable, RGBA, StyledText, SyntaxStyle, TextRenderable } from "@opentui/core"
import type { CliRenderer, MarkdownBlock, MarkdownTableOptions, TextChunk } from "@opentui/core"
import type { PersonaPalette } from "../theme.ts"

/**
 * Trim leading blank lines so assistant messages never begin with an awkward empty line.
 */
export function sanitizeMarkdown(text: string): string {
  return String(text ?? "").replace(/^\n+/, "")
}

/**
 * Build a theme-matched OpenTUI SyntaxStyle for `<markdown>` rendering.
 * Caller owns lifecycle via `style.destroy()` when theme changes or unmounts.
 */
export function createMarkdownSyntaxStyle(theme: PersonaPalette, renderer: CliRenderer): SyntaxStyle {
  return SyntaxStyle.fromStyles(
    {
      default: { fg: theme.textSoft },
      "markup.heading": { fg: theme.text, bold: true },
      "markup.heading.1": { fg: theme.prismViolet, bold: true },
      "markup.heading.2": { fg: theme.prismCyan, bold: true },
      "markup.heading.3": { fg: theme.text, bold: true },
      "markup.heading.4": { fg: theme.textSoft, bold: true },
      "markup.heading.5": { fg: theme.textMuted, bold: true },
      "markup.heading.6": { fg: theme.textDim, bold: true },
      "markup.strong": { fg: theme.text, bold: true },
      "markup.italic": { fg: theme.textSoft, italic: true },
      "markup.strikethrough": { fg: theme.textMuted, strikethrough: true },
      "markup.raw": { fg: theme.prismCyan, bg: theme.bgCard },
      "markup.raw.inline": { fg: theme.prismCyan, bg: theme.bgCard },
      "markup.raw.block": { fg: theme.textSoft, bg: theme.bgCard },
      "markup.list": { fg: theme.prismViolet, bold: true },
      "markup.quote": { fg: theme.textMuted, italic: true },
      "markup.link.label": { fg: theme.prismBlue, underline: true },
      "markup.link.url": { fg: theme.textDim },
      "string.special.url": { fg: theme.prismBlue, underline: true },
      "punctuation.special": { fg: theme.borderStrong },
    },
    renderer.nativeScene,
  )
}

export interface MarkdownBlockRendererOptions {
  /** Wrap mode for code blocks. Defaults to `"char"` so code never breaks awkwardly mid-word. */
  codeWrapMode?: "char" | "word" | "none"
}

type LangFamily = "js" | "py" | "bash" | "json" | "rust" | "go" | "yaml" | "sql" | "diff" | "plain"

function detectLangFamily(rawLang: string): LangFamily {
  const lang = rawLang.trim().toLowerCase()
  if (!lang) return "plain"
  if (
    lang === "js" ||
    lang === "jsx" ||
    lang === "ts" ||
    lang === "tsx" ||
    lang === "javascript" ||
    lang === "typescript" ||
    lang === "mjs" ||
    lang === "cjs"
  ) {
    return "js"
  }
  if (lang === "py" || lang === "python" || lang === "py3") return "py"
  if (
    lang === "sh" ||
    lang === "bash" ||
    lang === "zsh" ||
    lang === "shell" ||
    lang === "console" ||
    lang === "fish"
  ) {
    return "bash"
  }
  if (lang === "json" || lang === "jsonc" || lang === "json5") return "json"
  if (lang === "rs" || lang === "rust") return "rust"
  if (lang === "go" || lang === "golang") return "go"
  if (lang === "yml" || lang === "yaml") return "yaml"
  if (lang === "sql" || lang === "postgres" || lang === "postgresql" || lang === "sqlite" || lang === "mysql") {
    return "sql"
  }
  if (lang === "diff" || lang === "patch") return "diff"
  return "plain"
}

const JS_KEYWORDS = new Set([
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
  "debugger", "default", "delete", "do", "else", "enum", "export", "extends",
  "false", "finally", "for", "from", "function", "get", "if", "implements",
  "import", "in", "infer", "instanceof", "interface", "keyof", "let", "namespace",
  "new", "null", "of", "private", "protected", "public", "readonly", "return",
  "satisfies", "set", "static", "super", "switch", "this", "throw", "true", "try",
  "type", "typeof", "undefined", "var", "void", "while", "with", "yield",
])

const JS_TYPES = new Set([
  "any", "bigint", "boolean", "never", "number", "object", "string", "symbol",
  "unknown", "Array", "Map", "Set", "Promise", "Record", "Partial", "Required",
  "Readonly", "Pick", "Omit", "Error", "Date", "RegExp", "Uint8Array", "Buffer",
])

const PY_KEYWORDS = new Set([
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def",
  "del", "elif", "else", "except", "False", "finally", "for", "from", "global",
  "if", "import", "in", "is", "lambda", "match", "case", "None", "nonlocal", "not",
  "or", "pass", "raise", "return", "True", "try", "while", "with", "yield",
])

const PY_TYPES = new Set([
  "int", "float", "str", "bool", "bytes", "list", "dict", "set", "tuple", "object",
  "Any", "Optional", "Union", "List", "Dict", "Set", "Tuple", "Sequence", "Mapping",
  "Callable", "Iterable", "Iterator", "Literal", "TypedDict", "Protocol", "Self",
])

const BASH_KEYWORDS = new Set([
  "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done",
  "case", "esac", "in", "function", "select", "time", "export", "local", "readonly",
  "declare", "typeset", "return", "exit", "break", "continue", "shift", "source",
  "set", "unset", "trap", "eval", "exec", "true", "false",
])

const BASH_BUILTINS = new Set([
  "echo", "printf", "cd", "pwd", "ls", "cat", "grep", "rg", "sed", "awk", "find",
  "xargs", "head", "tail", "sort", "uniq", "wc", "cut", "tr", "mkdir", "rm", "cp",
  "mv", "chmod", "chown", "curl", "wget", "git", "bun", "npm", "npx", "node",
  "python", "python3", "pip", "cargo", "go", "docker", "kubectl", "ssh", "scp",
])

const RUST_KEYWORDS = new Set([
  "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else",
  "enum", "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop",
  "match", "mod", "move", "mut", "pub", "ref", "return", "self", "Self", "static",
  "struct", "super", "trait", "true", "type", "unsafe", "use", "where", "while",
])

const RUST_TYPES = new Set([
  "bool", "char", "str", "i8", "i16", "i32", "i64", "i128", "isize", "u8", "u16",
  "u32", "u64", "u128", "usize", "f32", "f64", "String", "Vec", "Option", "Result",
  "Box", "Rc", "Arc", "HashMap", "HashSet", "BTreeMap", "Path", "PathBuf",
])

const GO_KEYWORDS = new Set([
  "break", "case", "chan", "const", "continue", "default", "defer", "else",
  "fallthrough", "for", "func", "go", "goto", "if", "import", "interface", "map",
  "package", "range", "return", "select", "struct", "switch", "type", "var",
  "true", "false", "nil", "iota",
])

const GO_TYPES = new Set([
  "any", "bool", "byte", "comparable", "complex64", "complex128", "error",
  "float32", "float64", "int", "int8", "int16", "int32", "int64", "rune", "string",
  "uint", "uint8", "uint16", "uint32", "uint64", "uintptr",
])

const SQL_KEYWORDS = new Set([
  "SELECT", "FROM", "WHERE", "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "OUTER",
  "CROSS", "ON", "AS", "AND", "OR", "NOT", "IN", "IS", "NULL", "TRUE", "FALSE",
  "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "ALTER", "DROP",
  "TABLE", "INDEX", "VIEW", "DATABASE", "SCHEMA", "PRIMARY", "KEY", "FOREIGN",
  "REFERENCES", "UNIQUE", "DEFAULT", "CONSTRAINT", "CHECK", "ORDER", "BY", "GROUP",
  "HAVING", "LIMIT", "OFFSET", "UNION", "ALL", "DISTINCT", "CASE", "WHEN", "THEN",
  "ELSE", "END", "EXISTS", "BETWEEN", "LIKE", "ILIKE", "ASC", "DESC", "WITH",
  "RETURNING", "BEGIN", "COMMIT", "ROLLBACK", "TRANSACTION", "EXPLAIN", "ANALYZE",
])

const SQL_TYPES = new Set([
  "INT", "INTEGER", "BIGINT", "SMALLINT", "SERIAL", "BIGSERIAL", "TEXT", "VARCHAR",
  "CHAR", "BOOLEAN", "BOOL", "FLOAT", "DOUBLE", "REAL", "NUMERIC", "DECIMAL",
  "DATE", "TIME", "TIMESTAMP", "TIMESTAMPTZ", "JSON", "JSONB", "UUID", "BYTEA", "BLOB",
])

interface TokenPalette {
  base: RGBA
  keyword: RGBA
  string: RGBA
  comment: RGBA
  number: RGBA
  type: RGBA
  func: RGBA
  dim: RGBA
  diffAdd: RGBA
  diffRemove: RGBA
  diffAddBg: RGBA
  diffRemoveBg: RGBA
}

function buildTokenPalette(theme: PersonaPalette): TokenPalette {
  return {
    base: RGBA.fromHex(theme.textSoft),
    keyword: RGBA.fromHex(theme.codeKeyword),
    string: RGBA.fromHex(theme.codeString),
    comment: RGBA.fromHex(theme.codeComment),
    number: RGBA.fromHex(theme.codeNumber),
    type: RGBA.fromHex(theme.codeType),
    func: RGBA.fromHex(theme.codeFunc),
    dim: RGBA.fromHex(theme.textDim),
    diffAdd: RGBA.fromHex(theme.diffAddFg),
    diffRemove: RGBA.fromHex(theme.diffRemoveFg),
    diffAddBg: RGBA.fromHex(theme.diffAddBg),
    diffRemoveBg: RGBA.fromHex(theme.diffRemoveBg),
  }
}

function pushChunk(chunks: TextChunk[], text: string, fg: RGBA, bg?: RGBA) {
  if (!text) return
  const prev = chunks[chunks.length - 1]
  if (prev && prev.fg === fg && prev.bg === bg) {
    prev.text += text
    return
  }
  chunks.push(bg ? { __isChunk: true, text, fg, bg } : { __isChunk: true, text, fg })
}

function isIdentStart(ch: string): boolean {
  const c = ch.charCodeAt(0)
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36
}

function isIdentPart(ch: string): boolean {
  const c = ch.charCodeAt(0)
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 36
}

function isDigit(ch: string): boolean {
  const c = ch.charCodeAt(0)
  return c >= 48 && c <= 57
}

function scanString(src: string, start: number, quote: string, multiline: boolean): number {
  let i = start + (multiline ? 3 : 1)
  while (i < src.length) {
    const ch = src[i]!
    if (ch === "\\") {
      i += 2
      continue
    }
    if (multiline) {
      if (src.startsWith(quote + quote + quote, i)) return i + 3
      i++
      continue
    }
    if (ch === quote) return i + 1
    if (ch === "\n" && quote !== "`") return i
    i++
  }
  return src.length
}

function scanNumber(src: string, start: number): number {
  let i = start
  if (src[i] === "0" && (src[i + 1] === "x" || src[i + 1] === "X" || src[i + 1] === "b" || src[i + 1] === "o")) {
    i += 2
    while (i < src.length && /[0-9a-fA-F_]/.test(src[i]!)) i++
    return i
  }
  while (i < src.length && /[0-9_]/.test(src[i]!)) i++
  if (src[i] === "." && src[i + 1] && isDigit(src[i + 1]!)) {
    i++
    while (i < src.length && /[0-9_]/.test(src[i]!)) i++
  }
  if (src[i] === "e" || src[i] === "E") {
    let j = i + 1
    if (src[j] === "+" || src[j] === "-") j++
    if (j < src.length && isDigit(src[j]!)) {
      i = j
      while (i < src.length && /[0-9_]/.test(src[i]!)) i++
    }
  }
  // Optional numeric suffix (e.g. 10n, 42u32, 1.5f64)
  if (i < src.length && (src[i] === "n" || /^[iu]\d+$|^f(?:32|64)$/.test(src.slice(i, i + 4)))) {
    while (i < src.length && /[a-zA-Z0-9]/.test(src[i]!)) i++
  }
  return i
}

function highlightDiff(code: string, pal: TokenPalette): TextChunk[] {
  const chunks: TextChunk[] = []
  const lines = code.split("\n")
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!
    const suffix = idx < lines.length - 1 ? "\n" : ""
    if (line.startsWith("@@")) {
      pushChunk(chunks, line + suffix, pal.type)
    } else if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git ")) {
      pushChunk(chunks, line + suffix, pal.dim)
    } else if (line.startsWith("+")) {
      pushChunk(chunks, line, pal.diffAdd, pal.diffAddBg)
      if (suffix) pushChunk(chunks, suffix, pal.base)
    } else if (line.startsWith("-")) {
      pushChunk(chunks, line, pal.diffRemove, pal.diffRemoveBg)
      if (suffix) pushChunk(chunks, suffix, pal.base)
    } else {
      pushChunk(chunks, line + suffix, pal.base)
    }
  }
  return chunks
}

function highlightJson(code: string, pal: TokenPalette): TextChunk[] {
  const chunks: TextChunk[] = []
  let i = 0
  while (i < code.length) {
    const ch = code[i]!
    if (ch === "/" && code[i + 1] === "/") {
      const end = code.indexOf("\n", i)
      const next = end === -1 ? code.length : end
      pushChunk(chunks, code.slice(i, next), pal.comment)
      i = next
      continue
    }
    if (ch === '"') {
      const end = scanString(code, i, '"', false)
      // Look ahead past whitespace to distinguish object keys from string values
      let j = end
      while (j < code.length && (code[j] === " " || code[j] === "\t")) j++
      const isKey = code[j] === ":"
      pushChunk(chunks, code.slice(i, end), isKey ? pal.type : pal.string)
      i = end
      continue
    }
    if (isDigit(ch) || (ch === "-" && code[i + 1] && isDigit(code[i + 1]!))) {
      const start = i
      if (ch === "-") i++
      const end = scanNumber(code, i)
      pushChunk(chunks, code.slice(start, end), pal.number)
      i = end
      continue
    }
    if (isIdentStart(ch)) {
      let end = i + 1
      while (end < code.length && isIdentPart(code[end]!)) end++
      const word = code.slice(i, end)
      const color = word === "true" || word === "false" || word === "null" ? pal.keyword : pal.base
      pushChunk(chunks, word, color)
      i = end
      continue
    }
    pushChunk(chunks, ch, pal.base)
    i++
  }
  return chunks
}

function highlightYaml(code: string, pal: TokenPalette): TextChunk[] {
  const chunks: TextChunk[] = []
  const lines = code.split("\n")
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!
    const suffix = idx < lines.length - 1 ? "\n" : ""
    const trimmed = line.trimStart()
    if (trimmed.startsWith("#")) {
      pushChunk(chunks, line + suffix, pal.comment)
      continue
    }
    const keyMatch = /^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)(\s*:)(.*)$/.exec(line)
    if (keyMatch) {
      pushChunk(chunks, keyMatch[1]!, pal.base)
      pushChunk(chunks, keyMatch[2]!, pal.type)
      pushChunk(chunks, keyMatch[3]!, pal.base)
      const rest = keyMatch[4]!
      const commentIdx = rest.indexOf(" #")
      const valuePart = commentIdx >= 0 ? rest.slice(0, commentIdx) : rest
      const commentPart = commentIdx >= 0 ? rest.slice(commentIdx) : ""
      const vTrim = valuePart.trim()
      if (!vTrim) {
        pushChunk(chunks, valuePart, pal.base)
      } else if (vTrim === "true" || vTrim === "false" || vTrim === "null" || vTrim === "~") {
        pushChunk(chunks, valuePart, pal.keyword)
      } else if (/^-?\d+(?:\.\d+)?$/.test(vTrim)) {
        pushChunk(chunks, valuePart, pal.number)
      } else {
        pushChunk(chunks, valuePart, pal.string)
      }
      if (commentPart) pushChunk(chunks, commentPart, pal.comment)
      if (suffix) pushChunk(chunks, suffix, pal.base)
      continue
    }
    pushChunk(chunks, line + suffix, pal.base)
  }
  return chunks
}

function highlightBash(code: string, pal: TokenPalette): TextChunk[] {
  const chunks: TextChunk[] = []
  let i = 0
  let atCommandStart = true
  while (i < code.length) {
    const ch = code[i]!
    if (ch === "\n") {
      pushChunk(chunks, ch, pal.base)
      atCommandStart = true
      i++
      continue
    }
    if (ch === " " || ch === "\t") {
      pushChunk(chunks, ch, pal.base)
      i++
      continue
    }
    if (ch === "|" || ch === ";" || ch === "&") {
      pushChunk(chunks, ch, pal.base)
      atCommandStart = true
      i++
      continue
    }
    if (ch === "#" && (i === 0 || /\s/.test(code[i - 1]!))) {
      const end = code.indexOf("\n", i)
      const next = end === -1 ? code.length : end
      pushChunk(chunks, code.slice(i, next), pal.comment)
      i = next
      continue
    }
    if (ch === '"' || ch === "'") {
      const end = scanString(code, i, ch, false)
      pushChunk(chunks, code.slice(i, end), pal.string)
      atCommandStart = false
      i = end
      continue
    }
    if (ch === "$") {
      let end = i + 1
      if (code[end] === "{") {
        const close = code.indexOf("}", end + 1)
        end = close === -1 ? code.length : close + 1
      } else {
        while (end < code.length && /[A-Za-z0-9_?@#*$!]/.test(code[end]!)) end++
      }
      pushChunk(chunks, code.slice(i, end), pal.type)
      atCommandStart = false
      i = end
      continue
    }
    if (ch === "-" && code[i + 1] && /[A-Za-z0-9-]/.test(code[i + 1]!) && (i === 0 || /\s/.test(code[i - 1]!))) {
      let end = i + 1
      while (end < code.length && /[A-Za-z0-9_-]/.test(code[end]!)) end++
      pushChunk(chunks, code.slice(i, end), pal.number)
      atCommandStart = false
      i = end
      continue
    }
    if (isDigit(ch) && (i === 0 || /[\s=:(,]/.test(code[i - 1]!))) {
      const end = scanNumber(code, i)
      pushChunk(chunks, code.slice(i, end), pal.number)
      atCommandStart = false
      i = end
      continue
    }
    if (isIdentStart(ch)) {
      let end = i + 1
      while (end < code.length && (isIdentPart(code[end]!) || code[end] === "-")) end++
      const word = code.slice(i, end)
      if (code[end] === "=") {
        pushChunk(chunks, word, pal.type)
      } else if (BASH_KEYWORDS.has(word)) {
        pushChunk(chunks, word, pal.keyword)
      } else if (atCommandStart && BASH_BUILTINS.has(word)) {
        pushChunk(chunks, word, pal.func)
      } else {
        pushChunk(chunks, word, pal.base)
      }
      atCommandStart = false
      i = end
      continue
    }
    pushChunk(chunks, ch, pal.base)
    atCommandStart = false
    i++
  }
  return chunks
}

function highlightCodeFamily(code: string, family: "js" | "py" | "rust" | "go" | "sql", pal: TokenPalette): TextChunk[] {
  const chunks: TextChunk[] = []
  const keywords =
    family === "js"
      ? JS_KEYWORDS
      : family === "py"
        ? PY_KEYWORDS
        : family === "rust"
          ? RUST_KEYWORDS
          : family === "go"
            ? GO_KEYWORDS
            : SQL_KEYWORDS
  const types =
    family === "js"
      ? JS_TYPES
      : family === "py"
        ? PY_TYPES
        : family === "rust"
          ? RUST_TYPES
          : family === "go"
            ? GO_TYPES
            : SQL_TYPES

  let i = 0
  while (i < code.length) {
    const ch = code[i]!
    const next = code[i + 1]

    // Comments
    if ((family === "py" && ch === "#") || (family === "sql" && ch === "-" && next === "-")) {
      const nl = code.indexOf("\n", i)
      const end = nl === -1 ? code.length : nl
      pushChunk(chunks, code.slice(i, end), pal.comment)
      i = end
      continue
    }
    if ((family === "js" || family === "rust" || family === "go") && ch === "/" && next === "/") {
      const nl = code.indexOf("\n", i)
      const end = nl === -1 ? code.length : nl
      pushChunk(chunks, code.slice(i, end), pal.comment)
      i = end
      continue
    }
    if ((family === "js" || family === "rust" || family === "go" || family === "sql") && ch === "/" && next === "*") {
      const close = code.indexOf("*/", i + 2)
      const end = close === -1 ? code.length : close + 2
      pushChunk(chunks, code.slice(i, end), pal.comment)
      i = end
      continue
    }

    // Strings
    if (family === "py" && (ch === '"' || ch === "'") && code[i + 1] === ch && code[i + 2] === ch) {
      const end = scanString(code, i, ch, true)
      pushChunk(chunks, code.slice(i, end), pal.string)
      i = end
      continue
    }
    if (ch === '"' || ch === "'" || ((family === "js" || family === "go") && ch === "`")) {
      // Avoid treating Rust lifetimes like `'a` as unterminated strings
      if (family === "rust" && ch === "'" && next && isIdentStart(next) && code[i + 2] !== "'") {
        let end = i + 2
        while (end < code.length && isIdentPart(code[end]!)) end++
        pushChunk(chunks, code.slice(i, end), pal.type)
        i = end
        continue
      }
      const end = scanString(code, i, ch, false)
      pushChunk(chunks, code.slice(i, end), pal.string)
      i = end
      continue
    }

    // Python decorators (`@decorator`)
    if (family === "py" && ch === "@" && next && isIdentStart(next)) {
      let end = i + 2
      while (end < code.length && (isIdentPart(code[end]!) || code[end] === ".")) end++
      pushChunk(chunks, code.slice(i, end), pal.type)
      i = end
      continue
    }

    // Numbers
    if (isDigit(ch) && (i === 0 || !isIdentPart(code[i - 1]!))) {
      const end = scanNumber(code, i)
      pushChunk(chunks, code.slice(i, end), pal.number)
      i = end
      continue
    }

    // Identifiers, keywords, types, function calls
    if (isIdentStart(ch)) {
      let end = i + 1
      while (end < code.length && isIdentPart(code[end]!)) end++
      const word = code.slice(i, end)
      const lookup = family === "sql" ? word.toUpperCase() : word

      // Look ahead for function call `foo(` or Rust macro `println!(`
      let j = end
      while (j < code.length && code[j] === " ") j++
      const isCall = code[j] === "(" || (family === "rust" && code[end] === "!")

      if (keywords.has(lookup)) {
        pushChunk(chunks, word, pal.keyword)
      } else if (types.has(lookup)) {
        pushChunk(chunks, word, pal.type)
      } else if (isCall) {
        const consumed = family === "rust" && code[end] === "!" ? end + 1 : end
        pushChunk(chunks, code.slice(i, consumed), pal.func)
        i = consumed
        continue
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && family !== "sql") {
        // PascalCase symbol -> type/class color
        pushChunk(chunks, word, pal.type)
      } else {
        pushChunk(chunks, word, pal.base)
      }
      i = end
      continue
    }

    pushChunk(chunks, ch, pal.base)
    i++
  }

  return chunks
}

/**
 * Offline, zero-dependency syntax highlighter returning OpenTUI `StyledText`.
 * Covers JS/TS/TSX, Python, Bash/Sh, JSON, Rust, Go, YAML, SQL, and Diff.
 */
export function highlightCodeBlock(code: string, lang: string, theme: PersonaPalette): StyledText {
  const pal = buildTokenPalette(theme)
  const family = detectLangFamily(lang)

  let chunks: TextChunk[]
  switch (family) {
    case "diff":
      chunks = highlightDiff(code, pal)
      break
    case "json":
      chunks = highlightJson(code, pal)
      break
    case "yaml":
      chunks = highlightYaml(code, pal)
      break
    case "bash":
      chunks = highlightBash(code, pal)
      break
    case "js":
    case "py":
    case "rust":
    case "go":
    case "sql":
      chunks = highlightCodeFamily(code, family, pal)
      break
    case "plain":
    default:
      chunks = [{ __isChunk: true, text: code, fg: pal.base }]
      break
  }

  if (chunks.length === 0) {
    chunks = [{ __isChunk: true, text: " ", fg: pal.base }]
  }
  return new StyledText(chunks)
}

/**
 * Custom block renderer for `<markdown>` that renders fenced code blocks cleanly
 * with offline multi-language token highlighting, avoiding tree-sitter (which is
 * unavailable in standalone Bun binaries and can fail with EACCES / missing grammars).
 */
export function createMarkdownBlockRenderer(
  theme: PersonaPalette,
  renderer: CliRenderer,
  opts?: MarkdownBlockRendererOptions,
) {
  const wrapMode = opts?.codeWrapMode ?? "char"

  return (block: MarkdownBlock) => {
    if (block.kind === "code") {
      const box = new BoxRenderable(renderer, {
        flexDirection: "column",
        backgroundColor: theme.bgCard,
        border: ["left"],
        borderColor: theme.borderStrong,
        paddingLeft: 1,
        paddingRight: 1,
      })

      const lang = (block.lang || "").trim()
      if (lang) {
        box.add(
          new TextRenderable(renderer, {
            content: lang,
            fg: theme.textDim,
            wrapMode: "none",
            truncate: true,
          }),
        )
      }

      const codeText = block.text.replace(/\n$/, "")
      const styled = highlightCodeBlock(codeText || " ", lang, theme)
      box.add(
        new TextRenderable(renderer, {
          content: styled,
          fg: theme.textSoft,
          wrapMode,
        }),
      )
      return box
    }
    return undefined
  }
}

/**
 * Responsive table styling for `<markdown>`:
 * - Narrow terminals (`< 96` columns): borderless `"columns"` layout prevents squashed grids.
 * - Wide terminals (`>= 96` columns): rounded `"grid"` with content-sized columns and word wrap.
 */
export function getMarkdownTableOptions(theme: PersonaPalette, width?: number): MarkdownTableOptions {
  if ((width ?? 100) < 96) {
    return {
      style: "columns",
      widthMode: "content",
      wrapMode: "word",
      cellPaddingX: 1,
      borders: false,
      borderColor: theme.borderStrong,
    }
  }
  return {
    style: "grid",
    widthMode: "content",
    wrapMode: "word",
    cellPaddingX: 1,
    borderStyle: "rounded",
    borderColor: theme.borderStrong,
  }
}

export function truncateSingleLine(text: string, maxChars: number): string {
  const flat = String(text || "").replace(/\s+/g, " ").trim()
  if (maxChars <= 1) return flat.slice(0, Math.max(0, maxChars))
  if (flat.length <= maxChars) return flat
  return `${flat.slice(0, maxChars - 1)}…`
}
