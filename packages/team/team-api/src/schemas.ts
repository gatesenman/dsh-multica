/** Request-body schemas. Entity fields reuse the contract schemas; the shapes here are API-input projections. */
import { z } from 'zod'
import {
  AgentAccess, AgentMcpServer, AgentProviderKind, Assignee, ChannelProviderKind, IssueStatus, Priority, ProjectResource,
  ProjectStatus, SquadMember, VcsProviderKind, WorkspaceRole,
} from '@deepseek-ai/dsh-team-contracts'
import { ApiError } from './errors.ts'

/**
 * Validate a body; failures answer 400 with the first issue path.
 * @param schema - zod schema.
 * @param value - parsed JSON body.
 */
export function parseBody<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value ?? {})
  if (!result.success) {
    const issue = result.error.issues[0]
    const where = issue === undefined || issue.path.length === 0 ? 'body' : issue.path.join('.')
    throw new ApiError('invalid', `${where}: ${issue?.message ?? 'invalid'}`)
  }
  return result.data
}

const id = z.string().min(1).max(128)

export const CreateWorkspaceBody = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  name: z.string().min(1).max(128),
  issuePrefix: z.string().regex(/^[A-Z0-9]{1,10}$/),
}).strict()

export const UpdateWorkspaceBody = z.object({
  name: z.string().min(1).max(128).optional(),
  description: z.string().max(4000).optional(),
  context: z.string().max(64_000).optional(),
  issuePrefix: z.string().regex(/^[A-Z0-9]{1,10}$/).optional(),
}).strict()

export const InviteBody = z.object({ email: z.email(), role: z.enum(['admin', 'member']) }).strict()
export const SetRoleBody = z.object({ role: WorkspaceRole }).strict()

export const CreateIssueBody = z.object({
  title: z.string().min(1).max(512),
  description: z.string().max(256_000).optional(),
  status: IssueStatus.optional(),
  priority: Priority.optional(),
  assignee: Assignee.nullable().optional(),
  projectId: id.nullable().optional(),
  parentId: id.nullable().optional(),
  labelIds: z.array(id).optional(),
}).strict()

export const UpdateIssueBody = z.object({
  title: z.string().min(1).max(512).optional(),
  description: z.string().max(256_000).optional(),
  status: IssueStatus.optional(),
  priority: Priority.optional(),
  assignee: Assignee.nullable().optional(),
  projectId: id.nullable().optional(),
  parentId: id.nullable().optional(),
  labelIds: z.array(id).optional(),
  properties: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  dueDate: z.iso.date().nullable().optional(),
  position: z.string().min(1).optional(),
}).strict()

export const CommentBody = z.object({ body: z.string().min(1).max(256_000), parentId: id.nullable().optional() }).strict()
export const RerunBody = z.object({ agentId: id.optional() }).strict()
export const SubscribeBody = z.object({ subscribed: z.boolean() }).strict()
export const LinkPrBody = z.object({ url: z.url() }).strict()

export const ProjectBody = z.object({
  name: z.string().min(1).max(256),
  description: z.string().max(64_000).optional(),
  status: ProjectStatus.optional(),
  priority: Priority.optional(),
  resources: z.array(ProjectResource).optional(),
  startDate: z.iso.date().nullable().optional(),
  targetDate: z.iso.date().nullable().optional(),
}).strict()
export const UpdateProjectBody = ProjectBody.partial().strict()

export const InboxMarkBody = z.object({
  ids: z.array(z.string().min(1)).min(1).max(500),
  read: z.boolean().optional(),
  archived: z.boolean().optional(),
}).strict()

const agentFields = {
  name: z.string().min(1).max(64),
  avatarUrl: z.url().optional(),
  description: z.string().max(2000).optional(),
  instructions: z.string().max(64_000).optional(),
  conversationStarters: z.array(z.string().max(2000)).max(3).optional(),
  provider: AgentProviderKind,
  runtimeId: id.nullable().optional(),
  model: z.string().max(256).nullable().optional(),
  thinkingLevel: z.enum(['off', 'low', 'medium', 'high', 'max']).nullable().optional(),
  skillIds: z.array(id).optional(),
  access: AgentAccess.optional(),
  maxConcurrentRuns: z.number().int().min(1).max(64).optional(),
  envCredentialRefs: z.record(z.string(), z.string()).optional(),
  extraCliArgs: z.array(z.string()).optional(),
  mcpServers: z.array(AgentMcpServer).optional(),
}
export const CreateAgentBody = z.object(agentFields).strict()
export const UpdateAgentBody = z.object(agentFields).partial().strict()
export const ArchiveBody = z.object({ archived: z.boolean() }).strict()

export const CreateSquadBody = z.object({
  name: z.string().min(1).max(128),
  leaderAgentId: id,
  members: z.array(SquadMember),
  instructions: z.string().max(64_000).optional(),
}).strict()
export const UpdateSquadBody = CreateSquadBody.partial().strict()

export const UpsertSkillBody = z.object({
  id: id.optional(),
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  description: z.string().max(2000).optional(),
  files: z.record(z.string(), z.string()).refine(files => 'SKILL.md' in files, { message: 'A skill needs SKILL.md' }),
}).strict()
export const ImportSkillBody = z.union([
  z.object({ url: z.url() }).strict(),
  z.object({ archiveBase64: z.string().min(4) }).strict(),
])

export const RuntimeVisibilityBody = z.object({ visibility: z.enum(['private', 'public']) }).strict()
export const SteerBody = z.object({ text: z.string().min(1).max(64_000) }).strict()

/** Autopilot trigger drafts: the server mints trigger ids and webhook tokens (see CONTRACT-REQUESTS WS-F #1). */
export const AutopilotTriggerDraft = z.discriminatedUnion('kind', [
  z.object({
    id: id.optional(), kind: z.literal('schedule'), cron: z.string().min(9), timeZone: z.string().min(1), enabled: z.boolean().optional(),
  }).strict(),
  z.object({
    id: id.optional(),
    kind: z.literal('webhook'),
    signingSecretRef: z.string().nullable().optional(),
    filters: z.array(z.object({ event: z.string().min(1), actions: z.array(z.string()).default([]) })).optional(),
    enabled: z.boolean().optional(),
  }).strict(),
])
export const CreateAutopilotBody = z.object({
  name: z.string().min(1).max(256),
  runbook: z.string().max(64_000),
  assignee: Assignee,
  projectId: id.nullable().optional(),
  mode: z.enum(['create_issue', 'run_only']),
  subscriberIds: z.array(id).optional(),
  collaboratorIds: z.array(id).optional(),
  triggers: z.array(AutopilotTriggerDraft),
}).strict()
export const UpdateAutopilotBody = z.object({
  name: z.string().min(1).max(256).optional(),
  runbook: z.string().max(64_000).optional(),
  assignee: Assignee.optional(),
  projectId: id.nullable().optional(),
  mode: z.enum(['create_issue', 'run_only']).optional(),
  subscriberIds: z.array(id).optional(),
  collaboratorIds: z.array(id).optional(),
  status: z.enum(['active', 'paused', 'archived']).optional(),
  /** Replaces the trigger list; existing webhook trigger ids keep their token and signing secret. */
  triggers: z.array(AutopilotTriggerDraft).optional(),
}).strict()
export const SigningSecretBody = z.object({ secret: z.string().min(8).max(4096).nullable() }).strict()
export const VcsSettingsBody = z.object({
  autoLinkPrs: z.boolean().optional(),
  showPrSidebar: z.boolean().optional(),
  mirrorCiAndMergeability: z.boolean().optional(),
  coAuthoredBy: z.boolean().optional(),
  statusOnAllMerged: z.string().nullable().optional(),
}).strict()
/** `enabled` toggles the connection; `agentId` re-points the bot at another agent (contracts v3). At least one. */
export const ChannelUpdateBody = z.object({ enabled: z.boolean().optional(), agentId: id.optional() }).strict()
  .refine(b => b.enabled !== undefined || b.agentId !== undefined, { message: 'pass enabled and/or agentId' })
export const RedeemBindingBody = z.object({ code: z.string().min(4).max(32) }).strict()
export const BindUserBody = z.object({ externalUserId: z.string().min(1).max(256), userId: id }).strict()
export const SchedulePreviewBody = z.object({
  cron: z.string().min(9),
  timeZone: z.string().min(1),
  count: z.number().int().min(1).max(20).optional(),
}).strict()

export const VcsConnectBody = z.object({ provider: VcsProviderKind, baseUrl: z.url(), token: z.string().min(1) }).strict()
export const ChannelInstallBody = z.object({
  provider: ChannelProviderKind,
  agentId: id,
  credentialRefs: z.record(z.string(), z.string()).optional(),
  settings: z.record(z.string(), z.string()).optional(),
  secrets: z.record(z.string(), z.string()),
}).strict()

export const CreateChatBody = z.object({ agentId: id, projectId: id.nullable().optional(), title: z.string().max(256).optional() }).strict()
export const UpdateChatBody = z.object({
  title: z.string().max(256).optional(), pinned: z.boolean().optional(), archived: z.boolean().optional(),
  /** Re-point the chat's project context (null clears it; contracts v3). */
  projectId: id.nullable().optional(),
}).strict()
export const ChatSendBody = z.object({ text: z.string().min(1).max(256_000), attachmentIds: z.array(z.string()).optional() }).strict()

export type AutopilotTriggerDraftT = z.infer<typeof AutopilotTriggerDraft>
