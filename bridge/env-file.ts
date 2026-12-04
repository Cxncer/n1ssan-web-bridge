/**
 * Loads KEY=VALUE lines from an environment file into process.env.
 *
 * The administrator credentials for Rada must live server-side, never in the
 * React bundle, so they are read here rather than by the UI. An explicit
 * process environment always wins over the file: an operator or the launcher
 * can override the file without editing it.
 *
 * No dotenv dependency: the Bridge's production dependency list is express only
 * (runtime/package.json), and one 20-line parser does not justify a new one.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Parses one environment file body. Blank lines and `#` comments are skipped;
 * `export ` prefixes are tolerated; a value may be single- or double-quoted.
 * A line with no `=` is ignored rather than treated as a name with no value,
 * because a truncated file (an editor crash mid-save) must not be read as
 * "the administrator user is the empty string".
 */
export function parseEnvLines(body: string): Record<string, string> {
  const values: Record<string, string> = {}

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue

    const withoutExport = line.startsWith('export ') ? line.slice(7).trim() : line
    const separator = withoutExport.indexOf('=')
    if (separator <= 0) continue

    const name = withoutExport.slice(0, separator).trim()
    if (!name) continue

    let value = withoutExport.slice(separator + 1).trim()
    if (value.length >= 2) {
      const quote = value[0]
      if (quote === '"' || quote === "'") {
        if (value[value.length - 1] === quote) value = value.slice(1, -1)
      }
    }

    values[name] = value
  }

  return values
}

/**
 * Reads the file into process.env without overwriting anything already set.
 * Returns the path only when a file was actually read; the caller never logs
 * the file contents, so a credential can never reach the Bridge's log - which
 * the launcher captures, and the launcher's log is a file on disk.
 */
export function loadEnvFile(filePath: string): { path: string; keys: string[] } | null {
  let body: string

  try {
    body = readFileSync(filePath, 'utf8')
  } catch {
    return null
  }

  const values = parseEnvLines(body)
  const keys: string[] = []

  for (const [name, value] of Object.entries(values)) {
    if (process.env[name] === undefined) {
      process.env[name] = value
      keys.push(name)
    }
  }

  return { path: filePath, keys }
}

/**
 * The default environment file for the Bridge: `./.env` beside the project.
 * Callers keep the path out of Git (see .gitignore) and commit only the
 * `.env.example` template.
 */
export function defaultEnvFilePath(): string {
  return path.resolve(process.env.N1SSAN_ENV_FILE ?? path.join(process.cwd(), '.env'))
}
