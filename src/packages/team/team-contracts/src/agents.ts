/** Agents as teammates, squads, and reusable skills. */
import { z } from 'zod'
import { AgentId, RuntimeId, SkillId, SquadId, UserId, WorkspaceId } from './ids.ts'

/**
 * Execution backends an agent can be bound to. `dsh` runs the harness itself
 * in-process (or via a daemon) and is the default; the others drive an external
 * agent CLI installed on the runtime machine. New kinds are additive.
 */
export const AgentProviderKind = z.enum([
  'dsh',
  'claude-code',
  'codex',
  'cursor-agent',
  'copilot',
  'gemini',
  'opencode',
  'kimi',
  'qwen',
  'grok',
  /** Any Agent Client Protocol speaker configured with an explicit command. */
  'acp',
])
export type AgentProviderKind = z.infer<typeof AgentProviderKind>

/** Who may run an agent. Workspace owner/admin can see and manage, but cannot bypass Access to run. */
export const AgentAccess = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('owner-only') }),
  z.object({ mode: z.literal('workspace') }),
  z.object({ mode: z.literal('members'), userIds: z.array(UserId) }),
])
export type AgentAccess = z.infer<typeof AgentAccess>

/** An MCP server definition passed to the backend before a run. Secrets are credential *names*, never values. */
export const AgentMcpServer = z.object({
  name: z.string().min(1).max(64),
  command: z.string().min(1).optional(),
  args: z.array(z.string()).default([]),
  url: z.url().optional(),
  envCredentialRefs: z.record(z.string(), z.string()).default({}),
})
export type AgentMcpServer = z.infer<typeof AgentMcpServer>

export const AgentDefinition = z.object({
  id: AgentId,
  workspaceId: WorkspaceId,
  ownerId: UserId,
  name: z.string().min(1).max(64),
  avatarUrl: z.url().optional(),
  /** Display-only; never enters the prompt. */
  description: z.string().max(2000).default(''),
  /** Used on every run (the agent's system-level responsibilities). */
  instructions: z.string().max(64_000).default(''),
  conversationStarters: z.array(z.string().max(2000)).max(3).default([]),
  provider: AgentProviderKind,
  /** Runtime the agent runs on; `null` lets the dispatcher choose any eligible online runtime. */
  runtimeId: RuntimeId.nullable().default(null),
  /** Provider-scoped model id; `null` uses the backend default. For `dsh`, `provider/model`. */
  model: z.string().max(256).nullable().default(null),
  thinkingLevel: z.enum(['off', 'low', 'medium', 'high', 'max']).nullable().default(null),
  skillIds: z.array(SkillId).default([]),
  access: AgentAccess.default({ mode: 'owner-only' }),
  maxConcurrentRuns: z.number().int().min(1).max(64).default(6),
  /** Environment variable name → credential reference name (resolved on the runtime, never stored as value). */
  envCredentialRefs: z.record(z.string(), z.string()).default({}),
  extraCliArgs: z.array(z.string()).default([]),
  mcpServers: z.array(AgentMcpServer).default([]),
  archived: z.boolean().default(false),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type AgentDefinition = z.infer<typeof AgentDefinition>

export const SquadMember = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('agent'), agentId: AgentId, role: z.string().max(1000).default('') }),
  z.object({ kind: z.literal('member'), userId: UserId, role: z.string().max(1000).default('') }),
])
export type SquadMember = z.infer<typeof SquadMember>

/** A leader agent plus members. Assigning a squad wakes only the leader, who routes by @-mention. */
export const Squad = z.object({
  id: SquadId,
  workspaceId: WorkspaceId,
  name: z.string().min(1).max(128),
  leaderAgentId: AgentId,
  members: z.array(SquadMember),
  /** Routing rules and norms; given to the leader only. */
  instructions: z.string().max(64_000).default(''),
  createdBy: UserId,
  archived: z.boolean().default(false),
  createdAt: z.iso.datetime(),
})
export type Squad = z.infer<typeof Squad>

export const SkillSource = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('manual') }),
  z.object({ kind: z.literal('archive') }),
  z.object({ kind: z.literal('url'), url: z.url(), ref: z.string().optional() }),
  z.object({ kind: z.literal('runtime-copy'), runtimeId: RuntimeId, path: z.string() }),
])
export type SkillSource = z.infer<typeof SkillSource>

/**
 * A workspace skill: `SKILL.md` plus supporting files. Materialized into each
 * backend's skill directory (e.g. `.dsh/skills/<name>/`, `.claude/skills/<name>/`)
 * by the runtime before a run.
 */
export const Skill = z.object({
  id: SkillId,
  workspaceId: WorkspaceId,
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  description: z.string().max(2000).default(''),
  /** Relative path → UTF-8 content. Must contain `SKILL.md`. Binary files are base64 with a `.b64` suffix. */
  files: z.record(z.string(), z.string()).refine(files => 'SKILL.md' in files, { message: 'A skill needs SKILL.md' }),
  source: SkillSource.default({ kind: 'manual' }),
  createdBy: UserId,
  updatedAt: z.iso.datetime(),
})
export type Skill = z.infer<typeof Skill>
