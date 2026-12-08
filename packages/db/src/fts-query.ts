const MAX_SEARCH_CLAUSES = 24
const WORD_RUNS = /[\p{L}\p{N}]+/gu

export function extractWordTokens(input: string): string[] {
  return input.match(WORD_RUNS) ?? []
}

/**
 * Turns untrusted user search text into a safe FTS5 `MATCH` expression.
 *
 * - Balanced `"quoted phrases"` become exact FTS5 phrase queries.
 * - Unquoted word runs become `("token" OR "token"*)` for tokens of length >= 2:
 *   the bare `"token"` branch passes through the Porter stemmer (matching
 *   inflections like `monitoring` ↔ `monitor` and `agencies` ↔ `agency`), while
 *   `"token"*` handles prefix matches (like `cited-url-needle` → `cited-url-needle-path`
 *   and `roof` → `rooftop`). Single-character tokens use exact `"token"` only.
 * - Every token is double-quoted so operators (`AND`, `OR`, `NOT`), hyphens,
 *   dots, slashes, colons, and wildcards never raise an FTS5 syntax error.
 * - Returns `null` when the input contains no searchable word tokens (e.g. `%%`).
 */
export function buildUserFtsExpression(rawQuery: string): string | null {
  const clauses: string[] = []
  const seen = new Set<string>()
  const pushClause = (clause: string) => {
    if (clauses.length >= MAX_SEARCH_CLAUSES || seen.has(clause)) return
    seen.add(clause)
    clauses.push(clause)
  }

  const pushUnquotedSegment = (segment: string) => {
    for (const token of extractWordTokens(segment)) {
      const clause = token.length >= 2 ? `("${token}" OR "${token}"*)` : `"${token}"`
      pushClause(clause)
    }
  }

  let cursor = 0
  while (cursor < rawQuery.length && clauses.length < MAX_SEARCH_CLAUSES) {
    const openQuote = rawQuery.indexOf('"', cursor)
    if (openQuote === -1) {
      pushUnquotedSegment(rawQuery.slice(cursor))
      break
    }
    const closeQuote = rawQuery.indexOf('"', openQuote + 1)
    if (closeQuote === -1) {
      pushUnquotedSegment(rawQuery.slice(cursor))
      break
    }
    pushUnquotedSegment(rawQuery.slice(cursor, openQuote))
    const phraseTokens = extractWordTokens(rawQuery.slice(openQuote + 1, closeQuote))
    if (phraseTokens.length > 0) {
      pushClause(`"${phraseTokens.join(' ')}"`)
    }
    cursor = closeQuote + 1
  }

  return clauses.length > 0 ? clauses.join(' AND ') : null
}

/**
 * Combines a user FTS5 expression restricted to `contentColumnFilter` with a
 * `project_id` postings-list filter (callers still enforce exact `project_id = ?`).
 */
export function buildScopedFtsQuery(
  projectId: string,
  rawQuery: string,
  contentColumnFilter: string,
): string | null {
  const userExpr = buildUserFtsExpression(rawQuery)
  if (!userExpr) return null
  const scopedUserExpr = `${contentColumnFilter} : (${userExpr})`
  const projectTokens = extractWordTokens(projectId)
  if (projectTokens.length === 0) return scopedUserExpr
  return `project_id : "${projectTokens.join(' ')}" AND ${scopedUserExpr}`
}
