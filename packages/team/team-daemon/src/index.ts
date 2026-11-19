/**
 * Daemon-side execution plane: `ctx.teamBackends` (the registry backends
 * plug into) plus the daemon loop that serves a team Host.
 *
 * - `remote` mode (the `team-daemon` profile) connects to a Host over
 *   WebSocket or the HTTP fallback with a daemon token.
 * - `embedded` mode (the `team` profile) attaches in-process to
 *   `ctx.teamRuntimes` as the local owner, so one process closes the loop.
 * @module @deepseek-ai/dsh-team-daemon
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {
  RUNTIME_TIMING, TEAM_CONTRACTS_VERSION, type AgentDefinition, type TeamBackendRegistry, type WorkspaceId,
} from '@deepseek-ai/dsh-team-contracts'
import type { TeamRuntimeGateway } from '@deepseek-ai/dsh-team-runtime'
import { DaemonClient } from './client.ts'
import { HttpTransport, InProcessTransport, WebSocketTransport, type DaemonTransport } from './transport.ts'
import type { DaemonRunBackend } from './types.ts'
import { WorkdirManager } from './workdir.ts'

export { DaemonClient, type DaemonClientOptions, type DaemonLogger } from './client.ts'
export { detectCli, resolveExecutable } from './detect.ts'
export { boundMessage, classifyAgentError } from './classify.ts'
export { runEnv } from './env.ts'
export { DEFAULT_SKILL_DIRECTORIES, SKILL_MARKER, materializeSkills } from './skills.ts'
export { HttpTransport, InProcessTransport, WebSocketTransport, type DaemonTransport, type NetworkTransportOptions } from './transport.ts'
export { PrepareError, WorkdirManager, checkout, type DirectoryLease, type WorkdirOptions } from './workdir.ts'
export type * from './types.ts'

/** Contract version this package was written against. */
export const contractsVersion: number = TEAM_CONTRACTS_VERSION

/** Daemon package version advertised at registration. */
export const DAEMON_VERSION = '0.2.1-alpha.2'

/** Plugin configuration. */
export interface Config {
  /** `remote`: connect to `serverUrl`; `embedded`: attach to this process's `ctx.teamRuntimes`; `off`: registry only. */
  mode: 'remote' | 'embedded' | 'off'
  /** Remote Host origin (remote mode). */
  serverUrl?: string
  /** Remote transport (remote mode). */
  transport?: 'websocket' | 'http'
  /** Daemon token; when omitted, read from the `tokenEnv` variable (remote mode). */
  token?: string
  /** Environment variable holding the daemon token. */
  tokenEnv?: string
  /** Workspaces to serve; embedded mode defaults to every workspace of the local owner. */
  workspaceIds?: string[]
  /** Stable machine id; generated once and persisted under `stateDir` when omitted. */
  machineId?: string
  /** Display label; defaults to the host name. */
  machineLabel?: string
  /** Concurrency slots for this daemon. */
  maxConcurrentRuns?: number
  /** Root of fresh run directories and project checkouts. */
  workspacesRoot?: string
  /** Daemon state (machine id, in-flight runs, directory locks). */
  stateDir?: string
  heartbeatIntervalMs?: number
}

export const Config: z<Config> = z.object({
  mode: z.union(['remote', 'embedded', 'off'] as const).default('remote'),
  serverUrl: z.string(),
  transport: z.union(['websocket', 'http'] as const).default('websocket'),
  token: z.string(),
  tokenEnv: z.string().default('DSH_TEAM_DAEMON_TOKEN'),
  workspaceIds: z.array(z.string()),
  machineId: z.string(),
  machineLabel: z.string(),
  maxConcurrentRuns: z.natural().min(1).default(20),
  workspacesRoot: z.string(),
  stateDir: z.string(),
  heartbeatIntervalMs: z.natural().min(1).default(RUNTIME_TIMING.heartbeatIntervalMs),
})

function dshHome(): string {
  return process.env['DSH_HOME'] ?? join(homedir(), '.dsh')
}

async function persistentMachineId(stateDir: string): Promise<string> {
  const file = join(stateDir, 'machine-id')
  try {
    const existing = (await readFile(file, 'utf8')).trim()
    if (existing !== '') return existing
  } catch {
    // first start on this machine
  }
  const id = `m_${randomUUID()}`
  await mkdir(stateDir, { recursive: true })
  await writeFile(file, `${id}\n`)
  return id
}

/** `ctx.teamBackends` plus the daemon loop selected by `mode`. */
export class TeamDaemonService extends Service implements TeamBackendRegistry {
  static Config: z<Config> = Config
  private readonly backends = new Map<AgentDefinition['provider'], DaemonRunBackend>()
  private readonly config: Config
  private client: DaemonClient | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, 'teamBackends')
    this.config = config
  }

  register(backend: DaemonRunBackend): () => void {
    if (this.backends.has(backend.provider)) throw new Error(`team-daemon: a ${backend.provider} backend is already registered`)
    const dispose = this.ctx.effect(() => {
      this.backends.set(backend.provider, backend)
      this.client?.refresh()
      return () => {
        if (this.backends.get(backend.provider) === backend) this.backends.delete(backend.provider)
        this.client?.refresh()
      }
    }, `teamBackends.register(${backend.provider})`)
    return () => { void dispose() }
  }

  get(provider: AgentDefinition['provider']): DaemonRunBackend | undefined {
    return this.backends.get(provider)
  }

  list(): readonly DaemonRunBackend[] {
    return [...this.backends.values()]
  }

  protected async [Service.init](): Promise<void> {
    const config = this.config
    if (config.mode === 'off') return
    const stateDir = config.stateDir ?? join(dshHome(), 'team-daemon')
    const machineId = config.machineId ?? await persistentMachineId(stateDir)
    const base = {
      backends: () => this.list(),
      machineId,
      machineLabel: config.machineLabel ?? hostname(),
      daemonVersion: DAEMON_VERSION,
      maxConcurrentRuns: config.maxConcurrentRuns ?? 20,
      heartbeatIntervalMs: config.heartbeatIntervalMs ?? RUNTIME_TIMING.heartbeatIntervalMs,
      workdirs: new WorkdirManager({
        root: config.workspacesRoot ?? join(homedir(), 'dsh_team_workspaces'),
        lockDir: join(stateDir, 'locks'),
      }),
      stateFile: join(stateDir, `active-runs-${config.mode}.json`),
      logger: this.ctx.logger,
    }
    if (config.mode === 'remote') {
      const token = config.token ?? process.env[config.tokenEnv ?? 'DSH_TEAM_DAEMON_TOKEN']
      if (config.serverUrl === undefined || config.serverUrl === '' || token === undefined || token === '') {
        // A daemon profile booted without a Host is still a valid backend registry (e.g. `--help`).
        this.ctx.logger.warn('team-daemon: remote mode needs serverUrl and a daemon token (config.token or $DSH_TEAM_DAEMON_TOKEN); not connecting')
        return
      }
      const options = { serverUrl: config.serverUrl, token, onError: (error: Error) => { this.ctx.logger.warn('team-daemon: %s', error.message) } }
      const transport: DaemonTransport = config.transport === 'http' ? new HttpTransport(options) : new WebSocketTransport(options)
      const workspaceIds = (config.workspaceIds ?? []) as WorkspaceId[]
      this.startClient(new DaemonClient({ ...base, transport, workspaceIds: () => workspaceIds }))
      return
    }
    // Embedded: wait for the Host registry and identity in this process.
    this.ctx.inject(['teamRuntimes', 'teamAuth'], (hostCtx) => {
      hostCtx.effect(() => {
        let client: DaemonClient | undefined
        let disposed = false
        void hostCtx.teamAuth.ensureLocalOwner().then((owner) => {
          if (disposed) return
          const principal = { kind: 'daemon', userId: owner.id, machineId } as const
          const transport = new InProcessTransport(hostCtx.teamRuntimes as TeamRuntimeGateway, principal)
          const workspaceIds = (): readonly WorkspaceId[] => {
            if (config.workspaceIds !== undefined) return config.workspaceIds as WorkspaceId[]
            return hostCtx.get('teamWorkspaces')?.list({ kind: 'user', userId: owner.id }).map(workspace => workspace.id) ?? []
          }
          client = new DaemonClient({ ...base, transport, workspaceIds })
          this.startClient(client)
        }, (error: unknown) => { this.ctx.logger.warn('team-daemon: embedded start failed: %s', error instanceof Error ? error.message : String(error)) })
        return async () => {
          disposed = true
          if (client !== undefined) await this.stopClient(client)
        }
      }, 'team-daemon: embedded daemon')
    })
  }

  private startClient(client: DaemonClient): void {
    this.client = client
    void client.start().catch((error: unknown) => {
      this.ctx.logger.warn('team-daemon: start failed: %s', error instanceof Error ? error.message : String(error))
    })
    if (this.config.mode === 'remote') this.ctx.effect(() => () => this.stopClient(client), 'team-daemon: remote daemon')
  }

  private async stopClient(client: DaemonClient): Promise<void> {
    if (this.client === client) this.client = undefined
    await client.stop()
  }
}

export default TeamDaemonService
