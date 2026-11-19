/**
 * Per-run working directories: `<root>/<workspace>/<run>` for fresh runs and
 * project checkouts, caller-named paths for reuse and local directories, and
 * exclusive directory locks so two runs never share one directory at once.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, open, readFile, realpath, rm, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { RunAssignment } from '@deepseek-ai/dsh-team-contracts'

const execFileAsync = promisify(execFile)

/** A workdir could not be prepared; the run fails with `environment_prepare_failed`. */
export class PrepareError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PrepareError'
  }
}

/** Held directory lock; release is idempotent. */
export interface DirectoryLease {
  readonly path: string
  release(): Promise<void>
}

/** Options for {@link WorkdirManager}. */
export interface WorkdirOptions {
  /** Root for fresh and checkout directories (`~/dsh_team_workspaces` by default). */
  readonly root: string
  /** Directory for cross-process lock files. */
  readonly lockDir: string
  /** Poll interval while waiting on a lock held by another process. */
  readonly lockPollMs?: number
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error: unknown) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function segment(value: string): string {
  return value.replace(/[^\w.-]/g, '_').slice(0, 128)
}

/** Prepares and locks run working directories for one daemon process. */
export class WorkdirManager {
  private readonly held = new Map<string, Promise<void>>()

  constructor(private readonly options: WorkdirOptions) {}

  /**
   * Resolve, create or check out, and lock the run directory.
   * @param assignment - the run's workdir hint and ids.
   * @param onWaiting - called once if the directory is busy (the run enters `waiting_local_directory`).
   * @param signal - cancellation while waiting or cloning.
   */
  async prepare(
    assignment: RunAssignment,
    onWaiting: (path: string) => Promise<void>,
    signal: AbortSignal,
  ): Promise<DirectoryLease> {
    const hint = assignment.workdir
    const runDir = join(this.options.root, segment(assignment.run.workspaceId), segment(assignment.run.id))
    let path: string
    switch (hint.kind) {
      case 'fresh':
      case 'git':
        path = runDir
        break
      case 'reuse':
        path = isAbsolute(hint.path) && await exists(hint.path) ? hint.path : runDir
        break
      case 'local-directory':
        if (!isAbsolute(hint.path)) throw new PrepareError(`local directory ${JSON.stringify(hint.path)} must be absolute`)
        if (!await exists(hint.path)) throw new PrepareError(`local directory ${hint.path} does not exist on this machine`)
        path = hint.path
        break
    }
    await mkdir(path, { recursive: true })
    const lease = await this.lock(await realpath(path), assignment.run.id, onWaiting, signal)
    try {
      if (hint.kind === 'git') await checkout(hint.url, hint.ref, lease.path, signal)
    } catch (error: unknown) {
      await lease.release()
      throw error
    }
    return lease
  }

  /**
   * Take the exclusive lock on one directory, waiting while another run holds it.
   * @param path - canonical directory path.
   * @param owner - run id recorded in the lock file.
   * @param onWaiting - called once before the first wait.
   * @param signal - aborts the wait.
   */
  async lock(path: string, owner: string, onWaiting: (path: string) => Promise<void>, signal: AbortSignal): Promise<DirectoryLease> {
    let reported = false
    const waitReported = async (): Promise<void> => {
      if (reported) return
      reported = true
      await onWaiting(path)
    }
    // In-process holders first: chain on the current holder's release.
    for (let holder = this.held.get(path); holder !== undefined; holder = this.held.get(path)) {
      await waitReported()
      await abortable(holder, signal)
    }
    const release = Promise.withResolvers<void>()
    this.held.set(path, release.promise)
    const lockFile = join(this.options.lockDir, `${createHash('sha256').update(path).digest('hex').slice(0, 32)}.lock`)
    try {
      await mkdir(this.options.lockDir, { recursive: true })
      for (;;) {
        signal.throwIfAborted()
        try {
          const handle = await open(lockFile, 'wx')
          await handle.writeFile(JSON.stringify({ pid: process.pid, owner, path }))
          await handle.close()
          break
        } catch (error: unknown) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
          const holder = await readLock(lockFile)
          if (holder === undefined || !isAlive(holder.pid) || holder.pid === process.pid) {
            await rm(lockFile, { force: true })
            continue
          }
          await waitReported()
          await abortable(new Promise(resolve => setTimeout(resolve, this.options.lockPollMs ?? 1_000)), signal)
        }
      }
    } catch (error: unknown) {
      this.held.delete(path)
      release.resolve()
      throw error
    }
    let released = false
    return {
      path,
      release: async () => {
        if (released) return
        released = true
        await rm(lockFile, { force: true })
        this.held.delete(path)
        release.resolve()
      },
    }
  }
}

async function readLock(file: string): Promise<{ pid: number } | undefined> {
  try {
    const value = JSON.parse(await readFile(file, 'utf8')) as { pid?: unknown }
    return typeof value.pid === 'number' ? { pid: value.pid } : undefined
  } catch {
    return undefined
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => { signal.removeEventListener('abort', onAbort) })
  })
}

/**
 * Clone (or refresh) a project repository into `dir` and check out `ref`.
 * @param url - repository URL; credentials come from the user's git config.
 * @param ref - branch, tag, or commit; default branch when omitted.
 * @param dir - target directory (empty for a fresh run).
 * @param signal - aborts git.
 */
export async function checkout(url: string, ref: string | undefined, dir: string, signal: AbortSignal): Promise<void> {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  const git = async (args: string[], cwd: string): Promise<void> => {
    try {
      await execFileAsync('git', args, { cwd, env, signal, maxBuffer: 16 * 1024 * 1024 })
    } catch (error: unknown) {
      const stderr = (error as { stderr?: string }).stderr?.trim()
      throw new PrepareError(`git ${args[0]} failed${stderr ? `: ${stderr.split('\n').slice(-3).join(' ')}` : ''}`, { cause: error })
    }
  }
  if (await exists(join(dir, '.git'))) {
    await git(['fetch', '--quiet', 'origin'], dir)
  } else {
    await git(['clone', '--quiet', url, '.'], dir)
  }
  if (ref !== undefined) {
    await git(['checkout', '--quiet', ref], dir)
  }
}
