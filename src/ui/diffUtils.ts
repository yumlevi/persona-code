/**
 * Pure TypeScript unified diff generator compatible with OpenTUI `<diff>` (`parsePatch`).
 * Produces strictly valid `--- a/...`, `+++ b/...`, and `@@ -a,b +c,d @@` hunks with
 * accurate line counts across new files, deleted files, single-line edits, multi-hunk edits,
 * files without trailing newlines, and large truncated diffs.
 */

export interface UnifiedDiffResult {
  patch: string
  added: number
  removed: number
}

interface DiffOp {
  type: "equal" | "insert" | "delete"
  line: string
  oldLineNo: number // 1-based line number in old file (or current position for insert)
  newLineNo: number // 1-based line number in new file (or current position for delete)
}

const DEFAULT_MAX_DIFF_LINES = 120
const MAX_LCS_CELLS = 400_000

/**
 * Split file content into lines while tracking whether a trailing newline was present.
 * Empty string yields `{ lines: [], hasTrailingNewline: true }` so empty files have 0 lines.
 */
function splitLines(text: string): { lines: string[]; hasTrailingNewline: boolean } {
  const normalized = text.replace(/\r\n/g, "\n")
  if (normalized.length === 0) {
    return { lines: [], hasTrailingNewline: true }
  }
  const hasTrailingNewline = normalized.endsWith("\n")
  const body = hasTrailingNewline ? normalized.slice(0, -1) : normalized
  return {
    lines: body.split("\n"),
    hasTrailingNewline,
  }
}

/**
 * Normalize a file path for unified diff headers (`a/...`, `b/...`).
 */
function normalizeDiffPath(filePath: string): string {
  const cleaned = String(filePath || "file")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/[\r\n\t]/g, "_")
  return cleaned || "file"
}

/**
 * Compute line-level edit operations using prefix/suffix trimming + exact LCS DP
 * (with a bounded greedy fallback for huge files so diffs never stall).
 */
function computeLineOps(oldLines: string[], newLines: string[]): DiffOp[] {
  const ops: DiffOp[] = []

  // Fast-path common prefix
  let prefix = 0
  const minLen = Math.min(oldLines.length, newLines.length)
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    ops.push({
      type: "equal",
      line: oldLines[prefix]!,
      oldLineNo: prefix + 1,
      newLineNo: prefix + 1,
    })
    prefix++
  }

  // Fast-path common suffix
  let suffix = 0
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix)
  const midNew = newLines.slice(prefix, newLines.length - suffix)

  if (midOld.length === 0 && midNew.length === 0) {
    // identical content
  } else if (midOld.length === 0) {
    for (let j = 0; j < midNew.length; j++) {
      ops.push({
        type: "insert",
        line: midNew[j]!,
        oldLineNo: prefix + 1,
        newLineNo: prefix + j + 1,
      })
    }
  } else if (midNew.length === 0) {
    for (let i = 0; i < midOld.length; i++) {
      ops.push({
        type: "delete",
        line: midOld[i]!,
        oldLineNo: prefix + i + 1,
        newLineNo: prefix + 1,
      })
    }
  } else if (midOld.length * midNew.length <= MAX_LCS_CELLS) {
    // Exact LCS DP table (bottom-up suffix LCS so backtracking emits forward order)
    const m = midOld.length
    const n = midNew.length
    const cols = n + 1
    const dp = new Int32Array((m + 1) * cols)

    for (let i = m - 1; i >= 0; i--) {
      const rowOffset = i * cols
      const nextRowOffset = (i + 1) * cols
      const oldLine = midOld[i]!
      for (let j = n - 1; j >= 0; j--) {
        if (oldLine === midNew[j]!) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1
        } else {
          const down = dp[nextRowOffset + j]!
          const right = dp[rowOffset + j + 1]!
          dp[rowOffset + j] = down >= right ? down : right
        }
      }
    }

    let i = 0
    let j = 0
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        ops.push({
          type: "equal",
          line: midOld[i]!,
          oldLineNo: prefix + i + 1,
          newLineNo: prefix + j + 1,
        })
        i++
        j++
      } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
        ops.push({
          type: "delete",
          line: midOld[i]!,
          oldLineNo: prefix + i + 1,
          newLineNo: prefix + j + 1,
        })
        i++
      } else {
        ops.push({
          type: "insert",
          line: midNew[j]!,
          oldLineNo: prefix + i + 1,
          newLineNo: prefix + j + 1,
        })
        j++
      }
    }
    while (i < m) {
      ops.push({
        type: "delete",
        line: midOld[i]!,
        oldLineNo: prefix + i + 1,
        newLineNo: prefix + j + 1,
      })
      i++
    }
    while (j < n) {
      ops.push({
        type: "insert",
        line: midNew[j]!,
        oldLineNo: prefix + i + 1,
        newLineNo: prefix + j + 1,
      })
      j++
    }
  } else {
    // Bounded fallback for massive differing middle regions: emit deletes then inserts
    for (let i = 0; i < midOld.length; i++) {
      ops.push({
        type: "delete",
        line: midOld[i]!,
        oldLineNo: prefix + i + 1,
        newLineNo: prefix + 1,
      })
    }
    for (let j = 0; j < midNew.length; j++) {
      ops.push({
        type: "insert",
        line: midNew[j]!,
        oldLineNo: prefix + midOld.length + 1,
        newLineNo: prefix + j + 1,
      })
    }
  }

  // Append common suffix
  const oldSuffixStart = oldLines.length - suffix
  const newSuffixStart = newLines.length - suffix
  for (let k = 0; k < suffix; k++) {
    ops.push({
      type: "equal",
      line: oldLines[oldSuffixStart + k]!,
      oldLineNo: oldSuffixStart + k + 1,
      newLineNo: newSuffixStart + k + 1,
    })
  }

  return ops
}

interface BuiltHunk {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: string[]
}

/**
 * Group edit operations into unified diff hunks with `contextLines` surrounding context.
 * Adjacent hunks whose context windows overlap or touch are merged into a single hunk.
 */
function buildHunks(
  ops: DiffOp[],
  contextLines: number,
  oldLineCount: number,
  newLineCount: number,
  oldHasTrailingNewline: boolean,
  newHasTrailingNewline: boolean,
): BuiltHunk[] {
  const ctx = Math.max(0, Math.floor(contextLines))

  // Find indices of non-equal ops
  const changeIndices: number[] = []
  for (let i = 0; i < ops.length; i++) {
    if (ops[i]!.type !== "equal") changeIndices.push(i)
  }

  // Handle trailing-newline-only change when content lines are identical
  if (changeIndices.length === 0) {
    if (oldLineCount > 0 && newLineCount > 0 && oldHasTrailingNewline !== newHasTrailingNewline) {
      const lastIdx = ops.length - 1
      const start = Math.max(0, lastIdx - ctx)
      const lines: string[] = []
      for (let i = start; i < lastIdx; i++) {
        lines.push(` ${ops[i]!.line}`)
      }
      const lastLine = ops[lastIdx]!.line
      lines.push(`-${lastLine}`)
      if (!oldHasTrailingNewline) lines.push("\\ No newline at end of file")
      lines.push(`+${lastLine}`)
      if (!newHasTrailingNewline) lines.push("\\ No newline at end of file")
      const count = lastIdx - start + 1
      return [
        {
          oldStart: start + 1,
          oldCount: count,
          newStart: start + 1,
          newCount: count,
          lines,
        },
      ]
    }
    return []
  }

  // Merge overlapping [start, end] op ranges
  const ranges: Array<{ start: number; end: number }> = []
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - ctx)
    const end = Math.min(ops.length - 1, idx + ctx)
    const prev = ranges[ranges.length - 1]
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end)
    } else {
      ranges.push({ start, end })
    }
  }

  const hunks: BuiltHunk[] = []
  for (const range of ranges) {
    const slice = ops.slice(range.start, range.end + 1)
    let oldCount = 0
    let newCount = 0
    let oldStart = 0
    let newStart = 0
    const lines: string[] = []

    for (const op of slice) {
      if (op.type === "equal") {
        if (oldStart === 0) oldStart = op.oldLineNo
        if (newStart === 0) newStart = op.newLineNo
        oldCount++
        newCount++
        lines.push(` ${op.line}`)
      } else if (op.type === "delete") {
        if (oldStart === 0) oldStart = op.oldLineNo
        if (newStart === 0) newStart = op.newLineNo
        oldCount++
        lines.push(`-${op.line}`)
        if (!oldHasTrailingNewline && op.oldLineNo === oldLineCount) {
          lines.push("\\ No newline at end of file")
        }
      } else {
        if (oldStart === 0) oldStart = op.oldLineNo
        if (newStart === 0) newStart = op.newLineNo
        newCount++
        lines.push(`+${op.line}`)
        if (!newHasTrailingNewline && op.newLineNo === newLineCount) {
          lines.push("\\ No newline at end of file")
        }
      }
    }

    // Standard unified diff convention for 0-line side (new file / deleted file / pure insertion at start)
    if (oldCount === 0) {
      oldStart = oldLineCount === 0 ? 0 : Math.max(0, oldStart - 1)
    }
    if (newCount === 0) {
      newStart = newLineCount === 0 ? 0 : Math.max(0, newStart - 1)
    }

    // If the hunk ends on the last line of the file as an equal line and trailing newline is missing on both
    const lastOp = slice[slice.length - 1]
    if (
      lastOp &&
      lastOp.type === "equal" &&
      !oldHasTrailingNewline &&
      !newHasTrailingNewline &&
      lastOp.oldLineNo === oldLineCount &&
      lastOp.newLineNo === newLineCount
    ) {
      lines.push("\\ No newline at end of file")
    }

    hunks.push({ oldStart, oldCount, newStart, newCount, lines })
  }

  return hunks
}

/**
 * Truncate hunks to at most `maxDiffLines` body lines while recalculating exact
 * `@@ -oldStart,oldCount +newStart,newCount @@` headers so the resulting patch
 * remains 100% valid for `parsePatch`.
 */
function capHunks(hunks: BuiltHunk[], maxDiffLines: number): BuiltHunk[] {
  const capped: BuiltHunk[] = []
  let remaining = maxDiffLines

  for (const hunk of hunks) {
    if (remaining <= 0) break

    const bodyLines: string[] = []
    let oldCount = 0
    let newCount = 0

    for (const line of hunk.lines) {
      if (line.startsWith("\\")) {
        // Attach no-newline marker only if we already emitted its preceding line
        if (bodyLines.length > 0) {
          bodyLines.push(line)
        }
        continue
      }
      if (remaining <= 0) break
      bodyLines.push(line)
      remaining--
      if (line.startsWith("+")) {
        newCount++
      } else if (line.startsWith("-")) {
        oldCount++
      } else {
        oldCount++
        newCount++
      }
    }

    if (bodyLines.length === 0) continue

    const oldStart = oldCount === 0 ? 0 : hunk.oldStart === 0 ? 1 : hunk.oldStart
    const newStart = newCount === 0 ? 0 : hunk.newStart === 0 ? 1 : hunk.newStart

    capped.push({
      oldStart,
      oldCount,
      newStart,
      newCount,
      lines: bodyLines,
    })
  }

  return capped
}

/**
 * Build a strictly valid unified diff string compatible with OpenTUI `<diff>`.
 * Returns the full added/removed line counts (even when the rendered patch is capped).
 */
export function buildUnifiedDiff(
  filePath: string,
  oldText: string,
  newText: string,
  contextLines = 3,
): UnifiedDiffResult {
  const safePath = normalizeDiffPath(filePath)
  const oldSplit = splitLines(oldText)
  const newSplit = splitLines(newText)

  const ops = computeLineOps(oldSplit.lines, newSplit.lines)

  let totalAdded = 0
  let totalRemoved = 0
  for (const op of ops) {
    if (op.type === "insert") totalAdded++
    else if (op.type === "delete") totalRemoved++
  }

  const hunks = buildHunks(
    ops,
    contextLines,
    oldSplit.lines.length,
    newSplit.lines.length,
    oldSplit.hasTrailingNewline,
    newSplit.hasTrailingNewline,
  )

  if (hunks.length === 0) {
    return { patch: "", added: 0, removed: 0 }
  }

  const cappedHunks = capHunks(hunks, DEFAULT_MAX_DIFF_LINES)
  if (cappedHunks.length === 0) {
    return { patch: "", added: totalAdded, removed: totalRemoved }
  }

  const isNewFile = oldSplit.lines.length === 0 && newSplit.lines.length > 0
  const isDeletedFile = newSplit.lines.length === 0 && oldSplit.lines.length > 0

  const out: string[] = [
    isNewFile ? "--- /dev/null" : `--- a/${safePath}`,
    isDeletedFile ? "+++ /dev/null" : `+++ b/${safePath}`,
  ]

  for (const hunk of cappedHunks) {
    out.push(`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`)
    for (const line of hunk.lines) {
      out.push(line)
    }
  }

  return {
    patch: `${out.join("\n")}\n`,
    added: totalAdded,
    removed: totalRemoved,
  }
}

/**
 * Count added (`+`) and removed (`-`) content lines in a unified diff string,
 * excluding file headers (`+++`, `---`).
 */
export function countPatchStats(patch: string): { added: number; removed: number } {
  if (!patch) return { added: 0, removed: 0 }
  let added = 0
  let removed = 0
  const lines = patch.replace(/\r\n/g, "\n").split("\n")
  let inHunk = false

  for (const line of lines) {
    if (line.startsWith("@@ ")) {
      inHunk = true
      continue
    }
    if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("diff --git ")) {
      inHunk = false
      continue
    }
    if (!inHunk) continue
    if (line.startsWith("+")) added++
    else if (line.startsWith("-")) removed++
  }

  return { added, removed }
}

/**
 * Validate that a raw unified diff is a well-formed, single-file patch whose
 * `@@ -oldStart,oldCount +newStart,newCount @@` hunk line counts match its
 * body lines. Passing invalid or multi-file raw patches to OpenTUI `<diff>`
 * causes `parsePatch` errors and triggers TreeSitter stderr warnings in
 * compiled binaries.
 */
export function isValidSingleFileUnifiedDiff(patch: string): boolean {
  if (!patch || !patch.trim()) return false
  const lines = patch.replace(/\r\n/g, "\n").split("\n")
  // Drop a single trailing empty element from final newline
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()

  let headerCount = 0
  let seenOld = false
  let seenNew = false
  let hunkCount = 0
  let i = 0

  while (i < lines.length) {
    const line = lines[i]!
    if (line.startsWith("diff --git ")) {
      if (headerCount > 0) return false
      i++
      continue
    }
    if (line.startsWith("index ") || line.startsWith("new file mode") || line.startsWith("deleted file mode") || line.startsWith("old mode") || line.startsWith("new mode")) {
      i++
      continue
    }
    if (line.startsWith("--- ")) {
      if (seenOld || headerCount > 0) return false
      seenOld = true
      i++
      continue
    }
    if (line.startsWith("+++ ")) {
      if (!seenOld || seenNew) return false
      seenNew = true
      headerCount++
      i++
      continue
    }
    if (line.startsWith("@@ ")) {
      if (!seenOld || !seenNew) return false
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
      if (!m) return false
      const expectedOld = m[2] !== undefined ? Number(m[2]) : 1
      const expectedNew = m[4] !== undefined ? Number(m[4]) : 1
      let actualOld = 0
      let actualNew = 0
      i++
      while (i < lines.length) {
        const body = lines[i]!
        if (body.startsWith("@@ ") || body.startsWith("--- ") || body.startsWith("diff --git ")) {
          break
        }
        if (body.startsWith("\\ ")) {
          i++
          continue
        }
        if (body.startsWith("+")) {
          actualNew++
        } else if (body.startsWith("-")) {
          actualOld++
        } else if (body.startsWith(" ") || body === "") {
          actualOld++
          actualNew++
        } else {
          return false
        }
        i++
      }
      if (actualOld !== expectedOld || actualNew !== expectedNew) return false
      hunkCount++
      continue
    }
    // Unexpected garbage outside headers/hunks
    if (hunkCount === 0 && !seenOld && line.trim() === "") {
      i++
      continue
    }
    return false
  }

  return headerCount === 1 && hunkCount > 0
}
