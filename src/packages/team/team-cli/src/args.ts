/** Dependency-free argv parsing: positionals plus `--flag value`, `--flag=value`, repeatable flags, and booleans. */

export interface ParsedArgs {
  readonly positionals: readonly string[]
  /** Last value of each flag; booleans are `'true'`. */
  readonly flags: ReadonlyMap<string, string>
  /** Every value of repeatable flags, in order. */
  readonly multi: ReadonlyMap<string, readonly string[]>
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UsageError'
  }
}

/** Flags that never take a value. */
const BOOLEAN_FLAGS = new Set(['help', 'follow', 'json', 'active', 'archived', 'version', 'webhook', 'dry-run'])
const SHORT: Readonly<Record<string, string>> = { h: 'help', o: 'output', w: 'workspace', f: 'follow', m: 'message', V: 'version' }

/**
 * Parse argv. `--` ends flag parsing (the rest are positionals, used by `daemon start -- …`).
 * @param argv - arguments after the binary name.
 */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = []
  const flags = new Map<string, string>()
  const multi = new Map<string, string[]>()
  const set = (name: string, value: string): void => {
    flags.set(name, value)
    multi.set(name, [...multi.get(name) ?? [], value])
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? ''
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    }
    let name: string | undefined
    let inline: string | undefined
    if (arg.startsWith('--') && arg.length > 2) {
      const eq = arg.indexOf('=')
      name = eq === -1 ? arg.slice(2) : arg.slice(2, eq)
      inline = eq === -1 ? undefined : arg.slice(eq + 1)
    } else if (/^-[A-Za-z]$/.test(arg)) {
      name = SHORT[arg.slice(1)]
      if (name === undefined) throw new UsageError(`unknown option ${arg}`)
    }
    if (name === undefined) {
      positionals.push(arg)
      continue
    }
    if (name.startsWith('no-') && inline === undefined) {
      set(name.slice(3), 'false')
      continue
    }
    if (BOOLEAN_FLAGS.has(name)) {
      set(name, inline ?? 'true')
      continue
    }
    const value = inline ?? argv[i + 1]
    if (value === undefined) throw new UsageError(`option --${name} needs a value`)
    if (inline === undefined) i++
    set(name, value)
  }
  return { positionals, flags, multi }
}
