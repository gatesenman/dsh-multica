/** Agent CLI detection on the runtime machine's PATH. */
import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * Resolve an executable name against `PATH` (or accept an absolute path).
 * @param command - executable name or absolute path.
 * @param env - environment whose `PATH` is searched.
 * @returns the absolute path, or undefined when not found.
 */
export async function resolveExecutable(command: string, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const candidates = isAbsolute(command)
    ? [command]
    : (env['PATH'] ?? '').split(delimiter).filter(dir => dir !== '').flatMap((dir) => {
      const base = join(dir, command)
      return process.platform === 'win32' ? [`${base}.exe`, `${base}.cmd`, base] : [base]
    })
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      // try the next PATH entry
    }
  }
  return undefined
}

/**
 * Detect an installed CLI and its version.
 * @param command - executable name or path.
 * @param versionArgs - arguments printing the version (e.g. `--version`).
 * @param signal - detection cancellation.
 * @returns the resolved path and first version-looking token, or null when absent or broken.
 */
export async function detectCli(
  command: string,
  versionArgs: readonly string[],
  signal: AbortSignal,
): Promise<{ readonly path: string; readonly version: string | null } | null> {
  const path = await resolveExecutable(command)
  if (path === undefined) return null
  try {
    const { stdout, stderr } = await execFileAsync(path, [...versionArgs], { signal, timeout: 15_000, maxBuffer: 1024 * 1024 })
    const text = `${stdout}\n${stderr}`
    return { path, version: /\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/.exec(text)?.[0] ?? null }
  } catch {
    return null
  }
}
