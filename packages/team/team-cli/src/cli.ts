/**
 * The `dsh-team` command table and runner. Every command is a thin call to the
 * `/api/team/v1` REST surface; `--output json` prints the server's JSON
 * verbatim, otherwise a plain-text rendering.
 */
import { readFile } from 'node:fs/promises'
import type {
  Actor, AgentDefinition, Autopilot, AutopilotRun, Comment, Issue, Run, RunEvent, Runtime, Skill, Squad, User, Workspace,
} from '@deepseek-ai/dsh-team-contracts'
import { parseArgs, UsageError, type ParsedArgs } from './args.ts'
import { TeamApiError, TeamClient, type FetchLike, type Page } from './client.ts'
import { configPath, readConfig, writeConfig, type CliConfig } from './config.ts'
import { clip, fields, table } from './format.ts'

/** Process seams, injected so tests run the CLI in-process. */
export interface CliIo {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly stdout: (text: string) => void
  readonly stderr: (text: string) => void
  readonly fetch: FetchLike
  /** Read all of stdin (login token, `-` bodies); undefined when stdin is a TTY. */
  readonly readStdin?: () => Promise<string | undefined>
  /** Run a child process with inherited stdio; resolves its exit code. */
  readonly spawn?: (command: string, args: readonly string[], env: Readonly<Record<string, string | undefined>>) => Promise<number>
  /** Poll interval for `run logs --follow` (ms). */
  readonly pollMs?: number
  readonly sleep?: (ms: number) => Promise<void>
}

/** Exit codes. */
export const EXIT = { ok: 0, error: 1, usage: 2, auth: 3, notFound: 4 } as const

export const VERSION = '0.2.1-alpha.2'

interface Member { readonly userId: string; readonly role: string; readonly user: Pick<User, 'id' | 'email' | 'displayName'> | null }

interface Run$ {
  readonly args: ParsedArgs
  readonly io: CliIo
  readonly json: boolean
  /** Positional after the command words. */
  arg(index: number, name: string): string
  flag(name: string): string | undefined
  client(): Promise<TeamClient>
  config(): Promise<CliConfig>
  saveConfig(patch: { [K in keyof CliConfig]?: CliConfig[K] | undefined }): Promise<void>
  workspace(): Promise<Workspace>
  print(json: unknown, human: string | (() => string)): void
}

interface Command {
  readonly group: string
  /** Sub-command word; '' for single-word commands. */
  readonly name: string
  readonly usage: string
  readonly summary: string
  readonly options?: readonly (readonly [string, string])[]
  readonly run: (c: Run$) => Promise<number | void>
}

const GLOBAL_OPTIONS: readonly (readonly [string, string])[] = [
  ['--server <url>', 'Team server origin (env DSH_TEAM_SERVER_URL)'],
  ['--token <token>', 'Bearer token (env DSH_TEAM_TOKEN)'],
  ['-w, --workspace <slug|id>', 'Workspace (env DSH_TEAM_WORKSPACE; default from `workspace use`)'],
  ['-o, --output <text|json>', 'Output format (default text)'],
  ['-h, --help', 'Show help'],
]

const GROUP_SUMMARY = {
  login: 'Sign in to a team server and remember it',
  logout: 'Forget the stored token',
  whoami: 'Show the authenticated principal',
  workspace: 'List, create, select, and inspect workspaces',
  issue: 'Create, list, view, comment on, assign, and rerun issues',
  agent: 'List, create, configure, and archive agents',
  squad: 'List and create squads',
  skill: 'List and import skills',
  runtime: 'List runtimes and their models',
  run: 'Inspect runs: list, logs, cancel, retry',
  autopilot: 'Scheduled and webhook-triggered automations',
  daemon: 'Run the local agent daemon (`dsh --profile team-daemon`)',
} as const satisfies Readonly<Record<string, string>>
const groupSummary = (group: string): string | undefined => (GROUP_SUMMARY as Readonly<Record<string, string>>)[group]

// ── helpers ───────────────────────────────────────────────────────────────

const enc = encodeURIComponent

function issueKey(ws: Workspace, issue: Pick<Issue, 'number'>): string {
  return `${ws.issuePrefix}-${issue.number}`
}

async function agentsOf(c: Run$, ws: Workspace): Promise<AgentDefinition[]> {
  return (await c.client()).all<AgentDefinition>(`/workspaces/${enc(ws.id)}/agents`)
}

function findByName<T extends { readonly id: string; readonly name: string }>(items: readonly T[], ref: string, kind: string): T {
  const lower = ref.toLowerCase()
  const hit = items.find(i => i.id === ref) ?? items.find(i => i.name.toLowerCase() === lower)
  if (hit === undefined) throw new TeamApiError(404, 'not_found', `${kind} "${ref}" not found`)
  return hit
}

async function resolveAgent(c: Run$, ws: Workspace, ref: string): Promise<AgentDefinition> {
  return findByName(await agentsOf(c, ws), ref.replace(/^@/, ''), 'agent')
}

async function resolveSquad(c: Run$, ws: Workspace, ref: string): Promise<Squad> {
  return findByName(await (await c.client()).all<Squad>(`/workspaces/${enc(ws.id)}/squads`), ref.replace(/^@/, ''), 'squad')
}

async function resolveMember(c: Run$, ws: Workspace, ref: string): Promise<Member> {
  const members = await (await c.client()).all<Member>(`/workspaces/${enc(ws.id)}/members`)
  const lower = ref.replace(/^@/, '').toLowerCase()
  const hit = members.find(m => m.userId === ref || m.user?.email.toLowerCase() === lower || m.user?.displayName.toLowerCase() === lower)
  if (hit === undefined) throw new TeamApiError(404, 'not_found', `member "${ref}" not found`)
  return hit
}

/** `none` | `me` | `agent:<ref>` | `squad:<ref>` | `member:<ref>` | bare ref (agent → squad → member). */
async function resolveAssignee(c: Run$, ws: Workspace, target: string): Promise<Issue['assignee']> {
  if (target === 'none') return null
  const client = await c.client()
  if (target === 'me') {
    const me = await client.get<{ user: User | null }>('/me')
    if (me.user === null) throw new UsageError('`me` needs a member token')
    return { kind: 'member', userId: me.user.id }
  }
  const [prefix, rest] = target.includes(':') ? [target.slice(0, target.indexOf(':')), target.slice(target.indexOf(':') + 1)] : ['', target]
  if (prefix === 'agent') return { kind: 'agent', agentId: (await resolveAgent(c, ws, rest)).id }
  if (prefix === 'squad') return { kind: 'squad', squadId: (await resolveSquad(c, ws, rest)).id }
  if (prefix === 'member') return { kind: 'member', userId: (await resolveMember(c, ws, rest)).userId as never }
  if (prefix !== '') throw new UsageError(`unknown assignee kind "${prefix}" (agent, squad, member)`)
  for (const attempt of [
    async () => ({ kind: 'agent' as const, agentId: (await resolveAgent(c, ws, rest)).id }),
    async () => ({ kind: 'squad' as const, squadId: (await resolveSquad(c, ws, rest)).id }),
    async () => ({ kind: 'member' as const, userId: (await resolveMember(c, ws, rest)).userId as never }),
  ]) {
    try {
      return await attempt()
    } catch (error) {
      if (!(error instanceof TeamApiError) || error.status !== 404) throw error
    }
  }
  throw new TeamApiError(404, 'not_found', `no agent, squad, or member named "${rest}"`)
}

function assigneeLabel(assignee: Issue['assignee'], names: ReadonlyMap<string, string>): string {
  if (assignee === null) return '-'
  if (assignee.kind === 'agent') return `@${names.get(assignee.agentId) ?? assignee.agentId}`
  if (assignee.kind === 'squad') return `squad:${names.get(assignee.squadId) ?? assignee.squadId}`
  return `member:${names.get(assignee.userId) ?? assignee.userId}`
}

async function nameIndex(c: Run$, ws: Workspace): Promise<Map<string, string>> {
  const client = await c.client()
  const [agents, squads, members] = await Promise.all([
    client.all<AgentDefinition>(`/workspaces/${enc(ws.id)}/agents`).catch(() => []),
    client.all<Squad>(`/workspaces/${enc(ws.id)}/squads`).catch(() => []),
    client.all<Member>(`/workspaces/${enc(ws.id)}/members`).catch(() => []),
  ])
  return new Map<string, string>([
    ...agents.map(a => [a.id, a.name] as [string, string]),
    ...squads.map(s => [s.id, s.name] as [string, string]),
    ...members.map(m => [m.userId, m.user?.displayName ?? m.userId] as [string, string]),
  ])
}

function runLine(run: Run, names: ReadonlyMap<string, string>): string[] {
  const trigger = run.trigger.kind
  return [run.id, run.status, `@${names.get(run.agentId) ?? run.agentId}`, trigger, run.createdAt, run.failureReason ?? '']
}

function eventLine(event: RunEvent): string {
  switch (event.type) {
    case 'status': return `[status] ${event.status}`
    case 'assistant-text': return event.text
    case 'reasoning': return `[thinking] ${clip(event.text, 200)}`
    case 'tool-call': return `→ ${event.name} ${clip(JSON.stringify(event.input ?? null), 120)}`
    case 'tool-result': return `← ${event.ok ? 'ok' : 'error'} ${clip(event.output, 200)}`
    case 'error': return `[error] ${event.message}`
    case 'usage': return `[usage] in=${event.usage.inputTokens} out=${event.usage.outputTokens}`
  }
}

function actorLabel(actor: Actor, names: ReadonlyMap<string, string>): string {
  if (actor.kind === 'agent') return `@${names.get(actor.agentId) ?? actor.agentId}`
  if (actor.kind === 'member') return names.get(actor.userId) ?? actor.userId
  return actor.source
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled'])

function parseAccess(value: string): AgentDefinition['access'] {
  if (value === 'owner-only' || value === 'workspace') return { mode: value }
  throw new UsageError('--access must be owner-only or workspace (use `--access-member <email>` for a member list)')
}

async function bodyText(c: Run$, value: string): Promise<string> {
  if (value !== '-') return value
  const text = await c.io.readStdin?.()
  if (text === undefined) throw new UsageError('`-` reads the text from stdin, but stdin is a terminal')
  return text.trimEnd()
}

// ── commands ──────────────────────────────────────────────────────────────

export const COMMANDS: readonly Command[] = [
  {
    group: 'login', name: '', usage: 'dsh-team login --server <url> [--token <token>]',
    summary: GROUP_SUMMARY.login,
    options: [['--server <url>', 'Team server origin'], ['--token <token>', 'Personal access token; omitted → DSH_TEAM_TOKEN, else read from stdin']],
    run: async (c) => {
      const server = c.flag('server') ?? c.io.env['DSH_TEAM_SERVER_URL'] ?? (await c.config()).server
      if (server === undefined) throw new UsageError('login needs --server <url>')
      let token = c.flag('token') ?? c.io.env['DSH_TEAM_TOKEN']
      const explicit = c.flag('token') !== undefined || token === undefined
      if (token === undefined) token = (await c.io.readStdin?.())?.trim()
      if (token === undefined || token === '') throw new UsageError('login needs --token <token> (or DSH_TEAM_TOKEN, or the token on stdin)')
      const me = await new TeamClient({ serverUrl: server, token, fetch: c.io.fetch }).get<{ user: User | null }>('/me')
      await c.saveConfig(explicit ? { server, token } : { server })
      c.print({ server, user: me.user }, `Logged in to ${server} as ${me.user?.displayName ?? 'agent'}${me.user === null ? '' : ` <${me.user.email}>`}`)
    },
  },
  {
    group: 'logout', name: '', usage: 'dsh-team logout', summary: GROUP_SUMMARY.logout,
    run: async (c) => {
      await c.saveConfig({ token: undefined })
      c.print({ ok: true }, 'Logged out')
    },
  },
  {
    group: 'whoami', name: '', usage: 'dsh-team whoami', summary: GROUP_SUMMARY.whoami,
    run: async (c) => {
      const me = await (await c.client()).get<{ principal: { kind: string }; user: User | null }>('/me')
      c.print(me, () => me.user === null ? `principal: ${me.principal.kind}` : `${me.user.displayName} <${me.user.email}> (${me.principal.kind})`)
    },
  },

  // workspace
  {
    group: 'workspace', name: 'list', usage: 'dsh-team workspace list', summary: 'List your workspaces',
    run: async (c) => {
      const items = await (await c.client()).all<Workspace>('/workspaces')
      const current = (await c.config()).workspace
      c.print(items, () => table(['', 'slug', 'prefix', 'name', 'id'], items.map(w => [
        w.slug === current || w.id === current ? '*' : '', w.slug, w.issuePrefix, w.name, w.id,
      ])))
    },
  },
  {
    group: 'workspace', name: 'create', usage: 'dsh-team workspace create <slug> --name <name> --prefix <PREFIX>', summary: 'Create a workspace',
    options: [['--name <name>', 'Display name (default: the slug)'], ['--prefix <PREFIX>', 'Issue key prefix, e.g. ENG']],
    run: async (c) => {
      const slug = c.arg(0, 'slug')
      const ws = await (await c.client()).post<Workspace>('/workspaces', {
        slug, name: c.flag('name') ?? slug, issuePrefix: c.flag('prefix') ?? slug.replace(/[^a-z0-9]/gi, '').slice(0, 6).toUpperCase(),
      })
      c.print(ws, `Created workspace ${ws.slug} (${ws.issuePrefix})`)
    },
  },
  {
    group: 'workspace', name: 'use', usage: 'dsh-team workspace use <slug|id>', summary: 'Set the default workspace',
    run: async (c) => {
      const ref = c.arg(0, 'workspace')
      const items = await (await c.client()).all<Workspace>('/workspaces')
      const ws = items.find(w => w.slug === ref || w.id === ref)
      if (ws === undefined) throw new TeamApiError(404, 'not_found', `workspace "${ref}" not found`)
      await c.saveConfig({ workspace: ws.slug })
      c.print(ws, `Using workspace ${ws.slug}`)
    },
  },
  {
    group: 'workspace', name: 'view', usage: 'dsh-team workspace view', summary: 'Show the current workspace',
    run: async (c) => {
      const ws = await c.workspace()
      c.print(ws, () => fields([['name', ws.name], ['slug', ws.slug], ['prefix', ws.issuePrefix], ['id', ws.id], ['description', ws.description]]))
    },
  },
  {
    group: 'workspace', name: 'members', usage: 'dsh-team workspace members', summary: 'List members and roles',
    run: async (c) => {
      const ws = await c.workspace()
      const items = await (await c.client()).all<Member>(`/workspaces/${enc(ws.id)}/members`)
      c.print(items, () => table(['name', 'email', 'role'], items.map(m => [m.user?.displayName ?? m.userId, m.user?.email ?? '', m.role])))
    },
  },
  {
    group: 'workspace', name: 'invite', usage: 'dsh-team workspace invite <email> [--role member|admin]', summary: 'Invite a member',
    options: [['--role <role>', 'member (default) or admin']],
    run: async (c) => {
      const ws = await c.workspace()
      const result = await (await c.client()).post(`/workspaces/${enc(ws.id)}/invitations`, { email: c.arg(0, 'email'), role: c.flag('role') ?? 'member' })
      c.print(result, `Invited ${c.arg(0, 'email')}`)
    },
  },

  // issue
  {
    group: 'issue', name: 'list', usage: 'dsh-team issue list [--status <s,…>] [--assignee <target>] [--project <id>] [--limit <n>]',
    summary: 'List issues',
    options: [
      ['--status <s,…>', 'backlog, todo, in_progress, in_review, blocked, done, cancelled'],
      ['--assignee <target>', 'me, agent:<name>, squad:<name>, member:<email>, or a bare name'],
      ['--project <id>', 'Only issues of this project'],
      ['--search <text>', 'Full-text filter'],
      ['--limit <n>', 'Page size (default 50)'],
    ],
    run: async (c) => {
      const ws = await c.workspace()
      const q = new URLSearchParams()
      if (c.flag('status') !== undefined) q.set('status', (c.flag('status') ?? ''))
      if (c.flag('project') !== undefined) q.set('projectId', (c.flag('project') ?? ''))
      if (c.flag('search') !== undefined) q.set('search', (c.flag('search') ?? ''))
      q.set('limit', c.flag('limit') ?? '50')
      const assignee = c.flag('assignee')
      if (assignee !== undefined) {
        const a = await resolveAssignee(c, ws, assignee)
        if (a !== null) q.set('assignee', `${a.kind}:${a.kind === 'agent' ? a.agentId : a.kind === 'squad' ? a.squadId : a.userId}`)
      }
      const page = await (await c.client()).get<Page<Issue>>(`/workspaces/${enc(ws.id)}/issues?${q.toString()}`)
      const names = c.json ? new Map<string, string>() : await nameIndex(c, ws)
      c.print(page, () => table(['key', 'status', 'priority', 'assignee', 'title'], page.items.map(i => [
        issueKey(ws, i), i.status, i.priority, assigneeLabel(i.assignee, names), clip(i.title, 70),
      ])) + (page.nextCursor === null ? '' : '\n… more (use --limit)'))
    },
  },
  {
    group: 'issue', name: 'create', usage: 'dsh-team issue create <title> [--description <text|->] [--priority <p>] [--assign <target>]',
    summary: 'Create an issue (assigning an agent starts a run)',
    options: [
      ['--description <text|->', 'Markdown body; `-` reads stdin'],
      ['--priority <p>', 'urgent, high, medium, low, none'],
      ['--status <s>', 'Initial status (default todo)'],
      ['--assign <target>', 'agent:<name>, squad:<name>, member:<email>, me, or a bare name'],
      ['--project <id>', 'Project id'],
      ['--parent <key>', 'Parent issue key or id'],
    ],
    run: async (c) => {
      const ws = await c.workspace()
      const client = await c.client()
      const body: Record<string, unknown> = { title: c.arg(0, 'title') }
      if (c.flag('description') !== undefined) body['description'] = await bodyText(c, (c.flag('description') ?? ''))
      if (c.flag('priority') !== undefined) body['priority'] = c.flag('priority')
      if (c.flag('status') !== undefined) body['status'] = c.flag('status')
      if (c.flag('project') !== undefined) body['projectId'] = c.flag('project')
      if (c.flag('parent') !== undefined) body['parentId'] = (await client.get<Issue>(`/workspaces/${enc(ws.id)}/issues/${enc((c.flag('parent') ?? ''))}`)).id
      if (c.flag('assign') !== undefined) body['assignee'] = await resolveAssignee(c, ws, (c.flag('assign') ?? ''))
      const issue = await client.post<Issue>(`/workspaces/${enc(ws.id)}/issues`, body)
      c.print(issue, `Created ${issueKey(ws, issue)}: ${issue.title}`)
    },
  },
  {
    group: 'issue', name: 'view', usage: 'dsh-team issue view <key|id>', summary: 'Show an issue with its comments and runs',
    run: async (c) => {
      const ws = await c.workspace()
      const client = await c.client()
      const base = `/workspaces/${enc(ws.id)}/issues/${enc(c.arg(0, 'issue'))}`
      const issue = await client.get<Issue>(base)
      const [comments, runs] = await Promise.all([client.all<Comment>(`${base}/comments`), client.get<Page<Run>>(`${base}/runs`)])
      const names = await nameIndex(c, ws)
      c.print({ issue, comments, runs: runs.items }, () => [
        `${issueKey(ws, issue)}  ${issue.title}`,
        fields([['status', issue.status], ['priority', issue.priority], ['assignee', assigneeLabel(issue.assignee, names)], ['created', issue.createdAt]]),
        '',
        issue.description === '' ? '(no description)' : issue.description,
        '',
        `Comments (${comments.length})`,
        ...comments.map(cm => `  ${actorLabel(cm.author, names)}: ${clip(cm.body, 200)}`),
        '',
        `Runs (${runs.items.length})`,
        ...runs.items.map(r => `  ${runLine(r, names).filter(Boolean).join('  ')}`),
      ].join('\n'))
    },
  },
  {
    group: 'issue', name: 'comment', usage: 'dsh-team issue comment <key|id> <text|->', summary: 'Comment on an issue (@mentions trigger agents)',
    run: async (c) => {
      const ws = await c.workspace()
      const comment = await (await c.client()).post<Comment>(`/workspaces/${enc(ws.id)}/issues/${enc(c.arg(0, 'issue'))}/comments`, {
        body: await bodyText(c, c.arg(1, 'text')),
      })
      c.print(comment, `Commented on ${c.arg(0, 'issue')}`)
    },
  },
  {
    group: 'issue', name: 'assign', usage: 'dsh-team issue assign <key|id> <target>', summary: 'Assign to an agent, squad, or member (`none` unassigns)',
    run: async (c) => {
      const ws = await c.workspace()
      const assignee = await resolveAssignee(c, ws, c.arg(1, 'target'))
      const issue = await (await c.client()).patch<Issue>(`/workspaces/${enc(ws.id)}/issues/${enc(c.arg(0, 'issue'))}`, { assignee })
      c.print(issue, `${issueKey(ws, issue)} assigned to ${assignee === null ? 'nobody' : c.arg(1, 'target')}`)
    },
  },
  {
    group: 'issue', name: 'status', usage: 'dsh-team issue status <key|id> <status>', summary: 'Move an issue to a status',
    run: async (c) => {
      const ws = await c.workspace()
      const issue = await (await c.client()).patch<Issue>(`/workspaces/${enc(ws.id)}/issues/${enc(c.arg(0, 'issue'))}`, { status: c.arg(1, 'status') })
      c.print(issue, `${issueKey(ws, issue)} → ${issue.status}`)
    },
  },
  {
    group: 'issue', name: 'rerun', usage: 'dsh-team issue rerun <key|id> [--agent <name>]', summary: 'Queue a fresh run of the assigned (or named) agent',
    options: [['--agent <name>', 'Run this agent instead of the assignee']],
    run: async (c) => {
      const ws = await c.workspace()
      const body: Record<string, unknown> = {}
      if (c.flag('agent') !== undefined) body['agentId'] = (await resolveAgent(c, ws, (c.flag('agent') ?? ''))).id
      const run = await (await c.client()).post<Run>(`/workspaces/${enc(ws.id)}/issues/${enc(c.arg(0, 'issue'))}/rerun`, body)
      c.print(run, `Queued run ${run.id} (${run.status})`)
    },
  },

  // agent
  {
    group: 'agent', name: 'list', usage: 'dsh-team agent list', summary: 'List agents you can see',
    run: async (c) => {
      const ws = await c.workspace()
      const items = await agentsOf(c, ws)
      c.print(items, () => table(['name', 'provider', 'model', 'access', 'runtime', 'id'], items.map(a => [
        a.name + (a.archived ? ' (archived)' : ''), a.provider, a.model ?? 'default', a.access.mode, a.runtimeId ?? 'any', a.id,
      ])))
    },
  },
  {
    group: 'agent', name: 'view', usage: 'dsh-team agent view <name|id>', summary: 'Show one agent',
    run: async (c) => {
      const ws = await c.workspace()
      const a = await resolveAgent(c, ws, c.arg(0, 'agent'))
      c.print(a, () => fields([
        ['name', a.name], ['id', a.id], ['provider', a.provider], ['model', a.model ?? 'default'], ['thinking', a.thinkingLevel],
        ['runtime', a.runtimeId ?? 'any'], ['access', a.access.mode === 'members' ? `members (${a.access.userIds.length})` : a.access.mode],
        ['concurrency', a.maxConcurrentRuns], ['skills', a.skillIds.length], ['description', a.description],
      ]))
    },
  },
  {
    group: 'agent', name: 'create', usage: 'dsh-team agent create <name> --provider <kind> [--runtime <id>] [--model <id>] [--access <mode>]',
    summary: 'Create an agent',
    options: [
      ['--provider <kind>', 'dsh, claude, codex, … (default dsh)'],
      ['--runtime <id>', 'Pin to a runtime (default: any eligible)'],
      ['--model <id>', 'Model id (dsh: provider/model)'],
      ['--access <mode>', 'owner-only (default) or workspace'],
      ['--access-member <email>', 'Repeatable: restrict runs to these members'],
      ['--instructions <text|->', 'System instructions'],
      ['--description <text>', 'Display description'],
    ],
    run: async (c) => {
      const ws = await c.workspace()
      const body: Record<string, unknown> = { name: c.arg(0, 'name'), provider: c.flag('provider') ?? 'dsh' }
      await applyAgentFlags(c, ws, body)
      const agent = await (await c.client()).post<AgentDefinition>(`/workspaces/${enc(ws.id)}/agents`, body)
      c.print(agent, `Created agent ${agent.name} (${agent.id})`)
    },
  },
  {
    group: 'agent', name: 'set', usage: 'dsh-team agent set <name|id> [--model <id>] [--runtime <id|none>] [--access <mode>] …',
    summary: 'Update agent settings',
    options: [
      ['--model <id|default>', 'Model id'], ['--runtime <id|none>', 'Runtime pin'], ['--access <mode>', 'owner-only or workspace'],
      ['--access-member <email>', 'Repeatable member allow-list'], ['--instructions <text|->', 'System instructions'],
      ['--description <text>', 'Display description'], ['--name <name>', 'Rename'],
    ],
    run: async (c) => {
      const ws = await c.workspace()
      const agent = await resolveAgent(c, ws, c.arg(0, 'agent'))
      const body: Record<string, unknown> = {}
      if (c.flag('name') !== undefined) body['name'] = c.flag('name')
      await applyAgentFlags(c, ws, body)
      if (Object.keys(body).length === 0) throw new UsageError('nothing to change')
      const updated = await (await c.client()).patch<AgentDefinition>(`/workspaces/${enc(ws.id)}/agents/${enc(agent.id)}`, body)
      c.print(updated, `Updated agent ${updated.name}`)
    },
  },
  {
    group: 'agent', name: 'archive', usage: 'dsh-team agent archive <name|id> [--no-archived]', summary: 'Archive (or restore) an agent',
    run: async (c) => {
      const ws = await c.workspace()
      const agent = await resolveAgent(c, ws, c.arg(0, 'agent'))
      const archived = c.flag('archived') !== 'false'
      const updated = await (await c.client()).post<AgentDefinition>(`/workspaces/${enc(ws.id)}/agents/${enc(agent.id)}/archive`, { archived })
      c.print(updated, `${archived ? 'Archived' : 'Restored'} agent ${updated.name}`)
    },
  },

  // squad
  {
    group: 'squad', name: 'list', usage: 'dsh-team squad list', summary: 'List squads',
    run: async (c) => {
      const ws = await c.workspace()
      const items = await (await c.client()).all<Squad>(`/workspaces/${enc(ws.id)}/squads`)
      const names = await nameIndex(c, ws)
      c.print(items, () => table(['name', 'leader', 'members', 'id'], items.map(s => [
        s.name, `@${names.get(s.leaderAgentId) ?? s.leaderAgentId}`, String(s.members.length), s.id,
      ])))
    },
  },
  {
    group: 'squad', name: 'view', usage: 'dsh-team squad view <name|id>', summary: 'Show one squad',
    run: async (c) => {
      const ws = await c.workspace()
      const squad = await resolveSquad(c, ws, c.arg(0, 'squad'))
      const names = await nameIndex(c, ws)
      c.print(squad, () => [
        fields([['name', squad.name], ['id', squad.id], ['leader', `@${names.get(squad.leaderAgentId) ?? squad.leaderAgentId}`]]),
        'members:',
        ...squad.members.map(m => `  ${m.kind === 'agent' ? `@${names.get(m.agentId) ?? m.agentId}` : names.get(m.userId) ?? m.userId}${m.role === '' ? '' : ` — ${m.role}`}`),
      ].join('\n'))
    },
  },
  {
    group: 'squad', name: 'create', usage: 'dsh-team squad create <name> --leader <agent> [--member <agent:name|member:email>]…',
    summary: 'Create a squad',
    options: [['--leader <agent>', 'Leader agent'], ['--member <target>', 'Repeatable: agent:<name> or member:<email>'], ['--instructions <text>', 'Leader routing notes']],
    run: async (c) => {
      const ws = await c.workspace()
      const leader = c.flag('leader')
      if (leader === undefined) throw new UsageError('squad create needs --leader <agent>')
      const members = []
      for (const ref of c.args.multi.get('member') ?? []) {
        const a = await resolveAssignee(c, ws, ref)
        if (a?.kind === 'agent') members.push({ kind: 'agent', agentId: a.agentId, role: '' })
        else if (a?.kind === 'member') members.push({ kind: 'member', userId: a.userId, role: '' })
        else throw new UsageError(`--member ${ref}: squads hold agents and members`)
      }
      const body: Record<string, unknown> = { name: c.arg(0, 'name'), leaderAgentId: (await resolveAgent(c, ws, leader)).id, members }
      if (c.flag('instructions') !== undefined) body['instructions'] = c.flag('instructions')
      const squad = await (await c.client()).post<Squad>(`/workspaces/${enc(ws.id)}/squads`, body)
      c.print(squad, `Created squad ${squad.name} (${squad.id})`)
    },
  },

  // skill
  {
    group: 'skill', name: 'list', usage: 'dsh-team skill list', summary: 'List workspace skills',
    run: async (c) => {
      const ws = await c.workspace()
      const items = await (await c.client()).all<Skill>(`/workspaces/${enc(ws.id)}/skills`)
      c.print(items, () => table(['name', 'files', 'description', 'id'], items.map(s => [s.name, String(Object.keys(s.files).length), clip(s.description, 50), s.id])))
    },
  },
  {
    group: 'skill', name: 'import', usage: 'dsh-team skill import <url|archive.zip>', summary: 'Import a skill from a URL or a local archive',
    run: async (c) => {
      const ws = await c.workspace()
      const source = c.arg(0, 'source')
      const body = /^https?:\/\//.test(source) ? { url: source } : { archiveBase64: (await readFile(source)).toString('base64') }
      const skill = await (await c.client()).post<Skill>(`/workspaces/${enc(ws.id)}/skills/import`, body)
      c.print(skill, `Imported skill ${skill.name} (${skill.id})`)
    },
  },

  // runtime
  {
    group: 'runtime', name: 'list', usage: 'dsh-team runtime list', summary: 'List runtimes',
    run: async (c) => {
      const ws = await c.workspace()
      const items = await (await c.client()).all<Runtime>(`/workspaces/${enc(ws.id)}/runtimes`)
      c.print(items, () => table(['machine', 'provider', 'availability', 'visibility', 'models', 'id'], items.map(r => [
        r.machineLabel, r.provider, r.availability, r.visibility, String(r.models.length), r.id,
      ])))
    },
  },
  {
    group: 'runtime', name: 'view', usage: 'dsh-team runtime view <id>', summary: 'Show one runtime and its models',
    run: async (c) => {
      const ws = await c.workspace()
      const r = await (await c.client()).get<Runtime>(`/workspaces/${enc(ws.id)}/runtimes/${enc(c.arg(0, 'runtime'))}`)
      c.print(r, () => fields([
        ['id', r.id], ['machine', r.machineLabel], ['provider', r.provider], ['version', r.cliVersion], ['availability', r.availability],
        ['visibility', r.visibility], ['heartbeat', r.lastHeartbeatAt], ['models', r.models.join(', ')],
      ]))
    },
  },
  {
    group: 'runtime', name: 'visibility', usage: 'dsh-team runtime visibility <id> <private|public>', summary: 'Share a runtime with the workspace',
    run: async (c) => {
      const ws = await c.workspace()
      const r = await (await c.client()).patch<Runtime>(`/workspaces/${enc(ws.id)}/runtimes/${enc(c.arg(0, 'runtime'))}`, { visibility: c.arg(1, 'visibility') })
      c.print(r, `Runtime ${r.machineLabel} is ${r.visibility}`)
    },
  },

  // run
  {
    group: 'run', name: 'list', usage: 'dsh-team run list [--issue <key>] [--agent <name>] [--active]', summary: 'List runs',
    options: [['--issue <key|id>', 'Runs of one issue'], ['--agent <name>', 'Runs of one agent'], ['--active', 'Only unfinished runs'], ['--limit <n>', 'Page size']],
    run: async (c) => {
      const ws = await c.workspace()
      const client = await c.client()
      const q = new URLSearchParams()
      if (c.flag('issue') !== undefined) q.set('issueId', (await client.get<Issue>(`/workspaces/${enc(ws.id)}/issues/${enc((c.flag('issue') ?? ''))}`)).id)
      if (c.flag('agent') !== undefined) q.set('agentId', (await resolveAgent(c, ws, (c.flag('agent') ?? ''))).id)
      if (c.flag('active') === 'true') q.set('active', 'true')
      q.set('limit', c.flag('limit') ?? '50')
      const page = await client.get<Page<Run>>(`/workspaces/${enc(ws.id)}/runs?${q.toString()}`)
      const names = c.json ? new Map<string, string>() : await nameIndex(c, ws)
      c.print(page, () => table(['id', 'status', 'agent', 'trigger', 'created', 'failure'], page.items.map(r => runLine(r, names))))
    },
  },
  {
    group: 'run', name: 'logs', usage: 'dsh-team run logs <run-id> [--follow]', summary: 'Print the run transcript (follow until it finishes)',
    options: [['-f, --follow', 'Keep polling until the run reaches a terminal status']],
    run: async (c) => {
      const ws = await c.workspace()
      const client = await c.client()
      const base = `/workspaces/${enc(ws.id)}/runs/${enc(c.arg(0, 'run'))}`
      const follow = c.flag('follow') === 'true'
      let after = -1
      const collected: { index: number; event: RunEvent }[] = []
      for (;;) {
        const page = await client.get<{ items: { index: number; event: RunEvent }[] }>(`${base}/events${after < 0 ? '' : `?after=${after}`}`)
        for (const item of page.items) {
          after = item.index
          if (follow) c.io.stdout(`${c.json ? JSON.stringify(item) : eventLine(item.event)}\n`)
          else collected.push(item)
        }
        if (!follow) break
        const run = await client.get<Run>(base)
        if (TERMINAL.has(run.status) && page.items.length === 0) break
        await (c.io.sleep ?? (ms => new Promise(r => setTimeout(r, ms))))(c.io.pollMs ?? 1000)
      }
      if (!follow) c.print({ items: collected }, () => collected.length === 0 ? '(no events yet)' : collected.map(i => eventLine(i.event)).join('\n'))
    },
  },
  {
    group: 'run', name: 'cancel', usage: 'dsh-team run cancel <run-id>', summary: 'Cancel a queued or running run',
    run: async (c) => {
      const ws = await c.workspace()
      const run = await (await c.client()).post<Run>(`/workspaces/${enc(ws.id)}/runs/${enc(c.arg(0, 'run'))}/cancel`)
      c.print(run, `Run ${run.id} ${run.status}`)
    },
  },
  {
    group: 'run', name: 'retry', usage: 'dsh-team run retry <run-id>', summary: 'Retry a failed or cancelled run',
    run: async (c) => {
      const ws = await c.workspace()
      const run = await (await c.client()).post<Run>(`/workspaces/${enc(ws.id)}/runs/${enc(c.arg(0, 'run'))}/retry`)
      c.print(run, `Queued retry ${run.id} (${run.status})`)
    },
  },

  // autopilot
  {
    group: 'autopilot', name: 'list', usage: 'dsh-team autopilot list', summary: 'List autopilots',
    run: async (c) => {
      const ws = await c.workspace()
      const items = await (await c.client()).all<Autopilot>(`/workspaces/${enc(ws.id)}/autopilots`)
      c.print(items, () => table(['name', 'status', 'mode', 'triggers', 'id'], items.map(a => [
        a.name, a.status, a.mode, a.triggers.map(t => t.kind === 'schedule' ? `cron(${t.cron} ${t.timeZone})` : 'webhook').join(', '), a.id,
      ])))
    },
  },
  {
    group: 'autopilot', name: 'view', usage: 'dsh-team autopilot view <id>', summary: 'Show one autopilot',
    run: async (c) => {
      const ws = await c.workspace()
      const a = await (await c.client()).get<Autopilot>(`/workspaces/${enc(ws.id)}/autopilots/${enc(c.arg(0, 'autopilot'))}`)
      c.print(a, () => [
        fields([['name', a.name], ['id', a.id], ['status', a.status], ['mode', a.mode], ['paused', a.pausedReason]]),
        'triggers:',
        ...a.triggers.map(t => `  ${t.id}  ${t.kind === 'schedule' ? `${t.cron} (${t.timeZone})` : `webhook …${t.tokenHint}`}${t.enabled ? '' : ' [disabled]'}`),
        '', a.runbook,
      ].join('\n'))
    },
  },
  {
    group: 'autopilot', name: 'create',
    usage: 'dsh-team autopilot create <name> (--agent <name>|--squad <name>) --runbook <text|-> [--cron <expr> --tz <zone>] [--webhook]',
    summary: 'Create an autopilot',
    options: [
      ['--agent <name>', 'Assign runs to this agent'], ['--squad <name>', 'Assign runs to this squad'],
      ['--runbook <text|->', 'What the agent should do'], ['--mode <mode>', 'create_issue (default) or run_only'],
      ['--cron <expr>', 'Schedule (5-field cron)'], ['--tz <zone>', 'IANA time zone for --cron (default UTC)'],
      ['--webhook', 'Add a webhook trigger; the URL token prints once'],
    ],
    run: async (c) => {
      const ws = await c.workspace()
      const agent = c.flag('agent')
      const squad = c.flag('squad')
      if ((agent === undefined) === (squad === undefined)) throw new UsageError('pass exactly one of --agent or --squad')
      const assignee = agent !== undefined
        ? { kind: 'agent', agentId: (await resolveAgent(c, ws, agent)).id }
        : { kind: 'squad', squadId: (await resolveSquad(c, ws, squad ?? '')).id }
      const triggers: unknown[] = []
      if (c.flag('cron') !== undefined) triggers.push({ kind: 'schedule', cron: c.flag('cron'), timeZone: c.flag('tz') ?? 'UTC' })
      if (c.flag('webhook') === 'true') triggers.push({ kind: 'webhook' })
      const runbook = c.flag('runbook')
      if (runbook === undefined) throw new UsageError('autopilot create needs --runbook')
      const result = await (await c.client()).post<{ autopilot: Autopilot; webhookTokens: Record<string, string> }>(`/workspaces/${enc(ws.id)}/autopilots`, {
        name: c.arg(0, 'name'), runbook: await bodyText(c, runbook), assignee, mode: c.flag('mode') ?? 'create_issue', triggers,
      })
      c.print(result, () => [
        `Created autopilot ${result.autopilot.name} (${result.autopilot.id})`,
        ...Object.entries(result.webhookTokens).map(([id, token]) => `webhook ${id}: ${token}  (shown once)`),
      ].join('\n'))
    },
  },
  {
    group: 'autopilot', name: 'run', usage: 'dsh-team autopilot run <id>', summary: 'Trigger an autopilot now',
    run: async (c) => {
      const ws = await c.workspace()
      const run = await (await c.client()).post<AutopilotRun>(`/workspaces/${enc(ws.id)}/autopilots/${enc(c.arg(0, 'autopilot'))}/run`)
      c.print(run, `Autopilot run ${run.id}: ${run.status}`)
    },
  },
  ...(['pause', 'resume'] as const).map((verb): Command => ({
    group: 'autopilot', name: verb, usage: `dsh-team autopilot ${verb} <id>`, summary: verb === 'pause' ? 'Pause an autopilot' : 'Resume a paused autopilot',
    run: async (c) => {
      const ws = await c.workspace()
      const a = await (await c.client()).patch<Autopilot>(`/workspaces/${enc(ws.id)}/autopilots/${enc(c.arg(0, 'autopilot'))}`, {
        status: verb === 'pause' ? 'paused' : 'active',
      })
      c.print(a, `Autopilot ${a.name} is ${a.status}`)
    },
  })),
  {
    group: 'autopilot', name: 'runs', usage: 'dsh-team autopilot runs <id>', summary: 'Show the trigger history',
    run: async (c) => {
      const ws = await c.workspace()
      const items = await (await c.client()).all<AutopilotRun>(`/workspaces/${enc(ws.id)}/autopilots/${enc(c.arg(0, 'autopilot'))}/runs`)
      c.print(items, () => table(['at', 'source', 'status', 'issue', 'run', 'reason'], items.map(r => [
        r.at, r.source, r.status, r.issueId ?? '', r.runId ?? '', r.reason ?? '',
      ])))
    },
  },
  {
    group: 'autopilot', name: 'rotate-webhook', usage: 'dsh-team autopilot rotate-webhook <id> <trigger-id>', summary: 'Mint a new webhook token',
    run: async (c) => {
      const ws = await c.workspace()
      const result = await (await c.client()).post<{ token: string; url?: string }>(
        `/workspaces/${enc(ws.id)}/autopilots/${enc(c.arg(0, 'autopilot'))}/triggers/${enc(c.arg(1, 'trigger'))}/rotate`)
      c.print(result, `New webhook token: ${result.token}  (shown once)`)
    },
  },

  // daemon
  {
    group: 'daemon', name: 'start', usage: 'dsh-team daemon start [--dsh-bin <path>] [-- <dsh args>…]',
    summary: 'Run `dsh --profile team-daemon` connected to the server',
    options: [['--dsh-bin <path>', 'dsh executable (env DSH_BIN, default `dsh`)'], ['--dry-run', 'Print the command instead of running it']],
    run: async (c) => {
      const config = await c.config()
      const server = c.flag('server') ?? c.io.env['DSH_TEAM_SERVER_URL'] ?? config.server
      const token = c.flag('token') ?? c.io.env['DSH_TEAM_TOKEN'] ?? config.token
      if (server === undefined) throw new UsageError('daemon start needs a server: run `dsh-team login` or set DSH_TEAM_SERVER_URL')
      const bin = c.flag('dsh-bin') ?? c.io.env['DSH_BIN'] ?? 'dsh'
      const args = ['--profile', 'team-daemon', ...c.args.positionals.slice(2)]
      const env = { ...c.io.env, DSH_TEAM_SERVER_URL: server, ...token === undefined ? {} : { DSH_TEAM_TOKEN: token } }
      if (c.flag('dry-run') === 'true') {
        c.print({ command: bin, args, env: { DSH_TEAM_SERVER_URL: server, DSH_TEAM_TOKEN: token === undefined ? null : '***' } }, `${bin} ${args.join(' ')}`)
        return
      }
      if (c.io.spawn === undefined) throw new UsageError('daemon start is unavailable in this environment')
      return await c.io.spawn(bin, args, env)
    },
  },
]

async function applyAgentFlags(c: Run$, ws: Workspace, body: Record<string, unknown>): Promise<void> {
  if (c.flag('model') !== undefined) body['model'] = c.flag('model') === 'default' ? null : c.flag('model')
  if (c.flag('runtime') !== undefined) body['runtimeId'] = c.flag('runtime') === 'none' ? null : c.flag('runtime')
  if (c.flag('instructions') !== undefined) body['instructions'] = await bodyText(c, (c.flag('instructions') ?? ''))
  if (c.flag('description') !== undefined) body['description'] = c.flag('description')
  const members = c.args.multi.get('access-member')
  if (members !== undefined && members.length > 0) {
    const userIds = []
    for (const ref of members) userIds.push((await resolveMember(c, ws, ref)).userId)
    body['access'] = { mode: 'members', userIds }
  } else if (c.flag('access') !== undefined) {
    body['access'] = parseAccess((c.flag('access') ?? ''))
  }
}

// ── help ──────────────────────────────────────────────────────────────────

function optionLines(options: readonly (readonly [string, string])[]): string[] {
  const width = Math.max(...options.map(([f]) => f.length))
  return options.map(([f, d]) => `  ${f.padEnd(width)}  ${d}`)
}

/** Top-level help. */
export function rootHelp(): string {
  const groups = Object.keys(GROUP_SUMMARY)
  const width = Math.max(...groups.map(g => g.length))
  return [
    'dsh-team — command line for the dsh team plane',
    '',
    'Usage: dsh-team <command> [subcommand] [options]',
    '',
    'Commands:',
    ...groups.map(g => `  ${g.padEnd(width)}  ${groupSummary(g)}`),
    '',
    'Global options:',
    ...optionLines(GLOBAL_OPTIONS),
    '',
    'Environment: DSH_TEAM_SERVER_URL, DSH_TEAM_TOKEN, DSH_TEAM_WORKSPACE, DSH_TEAM_CONFIG.',
    'Run `dsh-team <command> --help` for details.',
  ].join('\n')
}

/** Help for one group (lists its subcommands) or one command. */
export function commandHelp(group: string, name?: string): string | undefined {
  const inGroup = COMMANDS.filter(cmd => cmd.group === group)
  if (inGroup.length === 0) return undefined
  const single = inGroup.length === 1 && inGroup[0]?.name === '' ? inGroup[0] : inGroup.find(cmd => cmd.name === name)
  if (single !== undefined) {
    return [
      single.summary, '', `Usage: ${single.usage}`,
      ...single.options === undefined ? [] : ['', 'Options:', ...optionLines(single.options)],
      '', 'Global options:', ...optionLines(GLOBAL_OPTIONS),
    ].join('\n')
  }
  const width = Math.max(...inGroup.map(cmd => cmd.name.length))
  return [
    groupSummary(group) ?? group, '', `Usage: dsh-team ${group} <subcommand> [options]`, '', 'Subcommands:',
    ...inGroup.map(cmd => `  ${cmd.name.padEnd(width)}  ${cmd.summary}`),
  ].join('\n')
}

/** The leading `<name>` tokens of a usage line after its command words. */
function requiredPositionals(usage: string, skip: number): string[] {
  const tokens = usage.split(' ').slice(skip)
  const end = tokens.findIndex(t => !/^<[^>]+>$/.test(t))
  return end === -1 ? tokens : tokens.slice(0, end)
}

// ── runner ────────────────────────────────────────────────────────────────

/**
 * Run one invocation.
 * @param argv - arguments after the binary name.
 * @param io - process seams.
 * @returns the exit code.
 */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  let args: ParsedArgs
  try {
    args = parseArgs(argv)
  } catch (error) {
    io.stderr(`dsh-team: ${(error as Error).message}\n`)
    return EXIT.usage
  }
  const output = args.flags.get('output') ?? (args.flags.get('json') === 'true' ? 'json' : 'text')
  const json = output === 'json'
  const [group, sub] = args.positionals
  const help = args.flags.get('help') === 'true'
  if (args.flags.get('version') === 'true') {
    io.stdout(json ? `${JSON.stringify({ version: VERSION })}\n` : `dsh-team ${VERSION}\n`)
    return EXIT.ok
  }
  if (group === undefined || group === 'help') {
    const text = sub === undefined ? rootHelp() : commandHelp(sub, args.positionals[2]) ?? rootHelp()
    ;(group === undefined && !help ? io.stderr : io.stdout)(`${text}\n`)
    return group === undefined && !help ? EXIT.usage : EXIT.ok
  }
  const inGroup = COMMANDS.filter(cmd => cmd.group === group)
  if (inGroup.length === 0) {
    io.stderr(`dsh-team: unknown command "${group}"\n\n${rootHelp()}\n`)
    return EXIT.usage
  }
  const single = inGroup.length === 1 && inGroup[0]?.name === ''
  const command = single ? inGroup[0] : inGroup.find(cmd => cmd.name === sub)
  if (help || command === undefined) {
    const text = commandHelp(group, single ? undefined : sub) ?? rootHelp()
    if (command === undefined && !help) {
      io.stderr(`${sub === undefined ? '' : `dsh-team: unknown subcommand "${group} ${sub}"\n\n`}${text}\n`)
      return EXIT.usage
    }
    io.stdout(`${text}\n`)
    return EXIT.ok
  }
  if (output !== 'json' && output !== 'text') {
    io.stderr('dsh-team: --output must be text or json\n')
    return EXIT.usage
  }
  const positionals = args.positionals.slice(single ? 1 : 2)
  const required = requiredPositionals(command.usage, single ? 2 : 3)
  if (positionals.length < required.length) {
    io.stderr(`dsh-team: missing ${required[positionals.length]}\nUsage: ${command.usage}\n`)
    return EXIT.usage
  }
  const path = configPath(io.env)
  let cached: CliConfig | undefined
  const loadConfig = async () => (cached ??= await readConfig(path))
  let client: TeamClient | undefined
  let workspace: Workspace | undefined
  const c: Run$ = {
    args, io, json,
    arg(index, name) {
      const value = positionals[index]
      if (value === undefined) throw new UsageError(`missing <${name}>\nUsage: ${command.usage}`)
      return value
    },
    flag: name => args.flags.get(name),
    config: async () => ({ ...await loadConfig() }),
    async saveConfig(patch) {
      const merged: Record<string, string | undefined> = { ...await loadConfig(), ...patch }
      const next = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined)) as CliConfig
      await writeConfig(path, next)
      cached = next
    },
    async client() {
      if (client !== undefined) return client
      const config = await loadConfig()
      const server = args.flags.get('server') ?? io.env['DSH_TEAM_SERVER_URL'] ?? config.server
      if (server === undefined || server === '') throw new UsageError('no server: run `dsh-team login --server <url>` or set DSH_TEAM_SERVER_URL')
      const token = args.flags.get('token') ?? io.env['DSH_TEAM_TOKEN'] ?? config.token
      client = new TeamClient({ serverUrl: server, token, fetch: io.fetch })
      return client
    },
    async workspace() {
      if (workspace !== undefined) return workspace
      const ref = args.flags.get('workspace') ?? io.env['DSH_TEAM_WORKSPACE'] ?? (await loadConfig()).workspace
      const items = await (await c.client()).all<Workspace>('/workspaces')
      const hit = ref === undefined ? (items.length === 1 ? items[0] : undefined) : items.find(w => w.slug === ref || w.id === ref)
      if (hit === undefined) {
        if (ref !== undefined) throw new TeamApiError(404, 'not_found', `workspace "${ref}" not found`)
        throw new UsageError('pick a workspace: --workspace <slug>, DSH_TEAM_WORKSPACE, or `dsh-team workspace use <slug>`')
      }
      workspace = hit
      return hit
    },
    print(value, human) {
      io.stdout(`${json ? JSON.stringify(value, null, 2) : typeof human === 'string' ? human : human()}\n`)
    },
  }
  try {
    const code = await command.run(c)
    return typeof code === 'number' ? code : EXIT.ok
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`dsh-team: ${error.message}\n`)
      return EXIT.usage
    }
    if (error instanceof TeamApiError) {
      io.stderr(json
        ? `${JSON.stringify({ error: { code: error.code, status: error.status, message: error.message } })}\n`
        : `dsh-team: ${error.message} (${error.code}${error.status === 0 ? '' : `, HTTP ${error.status}`})\n`)
      if (error.status === 401 || error.status === 403) return EXIT.auth
      if (error.status === 404) return EXIT.notFound
      return EXIT.error
    }
    io.stderr(`dsh-team: ${error instanceof Error ? error.message : String(error)}\n`)
    return EXIT.error
  }
}
