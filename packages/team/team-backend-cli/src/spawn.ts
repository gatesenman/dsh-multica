/**
 * Spawn adapter between a CLI driver and `ctx.subprocess`: points argv at the
 * host-detected executable, layers the run environment, and tees the child's
 * stdout/stderr so the backend can stream events and classify failures
 * without changing what the driver reads.
 */
import { basename } from 'node:path'
import { PassThrough, type Readable } from 'node:stream'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'

/** Bytes of stderr kept for failure classification. */
const STDERR_TAIL_BYTES = 16 * 1024

/** Calls `onLine` once per complete newline-terminated line of a byte stream. */
export function lineSplitter(onLine: (line: string) => void): { push(chunk: Buffer | string): void; end(): void } {
  let buffer = ''
  return {
    push(chunk) {
      buffer += chunk.toString()
      let index = buffer.indexOf('\n')
      while (index !== -1) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line !== '') onLine(line)
        index = buffer.indexOf('\n')
      }
    },
    end() {
      const line = buffer.trim()
      buffer = ''
      if (line !== '') onLine(line)
    },
  }
}

const SCRIPT_HOSTS = new Set(['node', 'node.exe', 'bun', 'bun.exe'])

/**
 * Replace the driver's program with `executable`, keeping the protocol
 * arguments. `node script.js args…` and `binary args…` are both understood.
 */
export function retargetArgv(argv: readonly string[], executable: string | undefined): string[] {
  if (executable === undefined) return [...argv]
  const [program = '', second = ''] = argv
  const skip = SCRIPT_HOSTS.has(basename(program)) && /\.(?:c|m)?js$/.test(second) ? 2 : 1
  return [executable, ...argv.slice(skip)]
}

/** Observation hooks for one spawned child. */
export interface SpawnTap {
  /** Host-detected executable replacing the driver's program, when known. */
  readonly executable?: string | undefined
  /** Extra environment layered over the driver's own entries. */
  readonly env: Readonly<Record<string, string>>
  /** Called once per stdout line. */
  readonly onStdoutLine: (line: string) => void
  /** Called with every spawned handle (cancel tests and diagnostics). */
  readonly onSpawn?: ((handle: SubprocessHandle, spec: SubprocessSpawnSpec) => void) | undefined
}

/** Collected stderr tail of every child spawned through one adapter. */
export class StderrTail {
  private text = ''
  push(chunk: Buffer | string): void {
    this.text = (this.text + chunk.toString()).slice(-STDERR_TAIL_BYTES)
  }

  get value(): string {
    return this.text
  }
}

function tee(source: Readable, onChunk: (chunk: Buffer) => void): PassThrough {
  const view = new PassThrough()
  source.on('data', (chunk: Buffer) => { onChunk(chunk) })
  source.pipe(view)
  return view
}

/**
 * Wrap a spawn function.
 * @param spawn - the real `ctx.subprocess.spawn`.
 * @param tap - executable, environment, and observers.
 * @param stderr - receives the tail of every child's stderr.
 */
export function tappedSpawn(
  spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle,
  tap: SpawnTap,
  stderr: StderrTail,
): (spec: SubprocessSpawnSpec) => SubprocessHandle {
  return (spec) => {
    const driverWantsStderr = spec.stdio.stderr === 'pipe'
    const adjusted: SubprocessSpawnSpec = {
      ...spec,
      argv: retargetArgv(spec.argv, tap.executable),
      stdio: { ...spec.stdio, stderr: 'pipe' },
      env: { ...spec.env, ...tap.env },
    }
    const handle = spawn(adjusted)
    tap.onSpawn?.(handle, adjusted)
    const lines = lineSplitter(tap.onStdoutLine)
    const stdout = handle.stdout === undefined ? undefined : tee(handle.stdout, (chunk) => { lines.push(chunk) })
    handle.stdout?.on('end', () => { lines.end() })
    let stderrView: Readable | undefined
    if (handle.stderr !== undefined) {
      if (driverWantsStderr) {
        stderrView = tee(handle.stderr, (chunk) => { stderr.push(chunk) })
      } else {
        handle.stderr.on('data', (chunk: Buffer) => { stderr.push(chunk) })
      }
    }
    return new Proxy(handle, {
      get(target, property) {
        if (property === 'stdout') return stdout
        if (property === 'stderr') return stderrView
        const value: unknown = Reflect.get(target, property, target)
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
      },
    })
  }
}
