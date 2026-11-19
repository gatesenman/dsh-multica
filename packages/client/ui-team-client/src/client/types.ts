/** Wire shapes of `/api/team/v1` as the browser sees them (contract types re-exported for the UI packages). */
import type {
  Actor, ActivityEntry, AgentDefinition, Assignee, Autopilot, SquadMember, AutopilotRun, ChannelInstallation, ChatMessage, ChatSession,
  Comment, InboxItem, Issue,
  Project, PullRequest, Run, RunEvent, Runtime, Skill, Squad, User, VcsConnection, Workspace, WorkspaceRole,
  AutopilotTrigger, AutopilotTriggerDraft, ChannelProviderKind, InboxReason, Invitation, IssueStatus, IssueStatusCategory, ProjectResource,
  ProjectStatus, VcsProviderKind, VcsRepository, WebhookDelivery, ChannelBinding,
} from '@deepseek-ai/dsh-team-contracts'

export type {
  Actor, ActivityEntry, AgentDefinition, Assignee, Autopilot, SquadMember, AutopilotRun, ChannelInstallation, ChatMessage, ChatSession,
  Comment, InboxItem, Issue,
  Project, PullRequest, Run, RunEvent, Runtime, Skill, Squad, User, VcsConnection, Workspace, WorkspaceRole,
  AutopilotTrigger, AutopilotTriggerDraft, ChannelProviderKind, InboxReason, Invitation, IssueStatus, IssueStatusCategory, ProjectResource,
  ProjectStatus, VcsProviderKind, VcsRepository, WebhookDelivery, ChannelBinding,
}

export interface Page<T> {
  readonly items: readonly T[]
  readonly nextCursor: string | null
}

/** `GET /workspaces/:ws/members` row. */
export interface TeamMember {
  readonly workspaceId: string
  readonly userId: string
  readonly role: WorkspaceRole
  readonly joinedAt: string
  readonly user: { readonly id: string; readonly email: string; readonly displayName: string; readonly avatarUrl: string | null } | null
}

/** One agent a draft comment would wake, from `comments/preview`. */
export interface TriggerPreview {
  readonly agentId: string
  readonly via: string
  readonly blockedReason: string | null
}

export interface IssueDetail {
  readonly comments: readonly Comment[]
  readonly activity: readonly ActivityEntry[]
  readonly runs: readonly Run[]
  readonly pullRequests: readonly PullRequest[]
  readonly loading: boolean
  readonly error: string | null
}

/** The whole browser-side team state. Business data mirrors the server; the UI never edits it locally. */
export interface TeamSnapshot {
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly error: string | null
  /** SSE stream connected. */
  readonly live: boolean
  readonly me: { readonly userId: string | null; readonly displayName: string; readonly email: string | null } | null
  readonly workspaces: readonly Workspace[]
  readonly workspaceId: string | null
  readonly members: readonly TeamMember[]
  readonly agents: readonly AgentDefinition[]
  readonly squads: readonly Squad[]
  readonly skills: readonly Skill[]
  readonly runtimes: readonly Runtime[]
  readonly projects: readonly Project[]
  readonly issues: readonly Issue[]
  /** Recent runs of the workspace, newest first. */
  readonly runs: readonly Run[]
  readonly inbox: readonly InboxItem[]
  readonly autopilots: readonly Autopilot[]
  readonly chats: readonly ChatSession[]
  readonly issueDetails: Readonly<Record<string, IssueDetail>>
  readonly runEvents: Readonly<Record<string, readonly RunEvent[]>>
  readonly autopilotRuns: Readonly<Record<string, readonly AutopilotRun[]>>
  readonly chatMessages: Readonly<Record<string, readonly ChatMessage[]>>
  readonly vcsConnections: readonly VcsConnection[]
  readonly channels: readonly ChannelInstallation[]
  /** Issue the board shows in its detail pane; other team pages set it to navigate to an issue. */
  readonly focusedIssueId: string | null
  /** Archived inbox items, loaded on demand (null until the first load). */
  readonly archivedInbox: readonly InboxItem[] | null
  /** Pending invitations (owner/admin only; empty otherwise). */
  readonly invitations: readonly Invitation[]
  readonly vcsProviders: readonly VcsProviderKind[]
  readonly channelProviders: readonly ChannelProviderKind[]
  /** Webhook delivery records per autopilot id, newest first (loaded on demand). */
  readonly autopilotDeliveries: Readonly<Record<string, readonly WebhookDelivery[]>>
  /** Next committed fire instant per schedule trigger id, per autopilot id (loaded on demand). */
  readonly autopilotNextRuns: Readonly<Record<string, Readonly<Record<string, string | null>>>>
  /** Repositories per VCS connection id, by name (loaded on demand). */
  readonly vcsRepositories: Readonly<Record<string, readonly VcsRepository[]>>
  /** Member bindings per channel installation id (loaded on demand; all rows for admins, own rows otherwise). */
  readonly channelBindings: Readonly<Record<string, readonly ChannelBinding[]>>
}

export const EMPTY_SNAPSHOT: TeamSnapshot = {
  status: 'idle', error: null, live: false, me: null, workspaces: [], workspaceId: null, members: [], agents: [], squads: [], skills: [],
  runtimes: [], projects: [], issues: [], runs: [], inbox: [], autopilots: [], chats: [], issueDetails: {}, runEvents: {},
  autopilotRuns: {},
  chatMessages: {}, vcsConnections: [], channels: [], focusedIssueId: null, archivedInbox: null, invitations: [], vcsProviders: [],
  channelProviders: [], autopilotDeliveries: {}, autopilotNextRuns: {}, vcsRepositories: {},
  channelBindings: {},
}
