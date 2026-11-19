/**
 * Branded identifiers shared by every `team-*` package.
 *
 * Every identifier is an opaque non-empty string. Brands are compile-time only;
 * the `parse*` helpers validate at trust boundaries (HTTP, storage, daemon wire).
 */
import { z } from 'zod'

const opaqueId = z.string().min(1).max(128)

export const WorkspaceId = opaqueId.brand<'TeamWorkspaceId'>()
export type WorkspaceId = z.infer<typeof WorkspaceId>
export const UserId = opaqueId.brand<'TeamUserId'>()
export type UserId = z.infer<typeof UserId>
export const AgentId = opaqueId.brand<'TeamAgentId'>()
export type AgentId = z.infer<typeof AgentId>
export const SquadId = opaqueId.brand<'TeamSquadId'>()
export type SquadId = z.infer<typeof SquadId>
export const SkillId = opaqueId.brand<'TeamSkillId'>()
export type SkillId = z.infer<typeof SkillId>
export const IssueId = opaqueId.brand<'TeamIssueId'>()
export type IssueId = z.infer<typeof IssueId>
export const ProjectId = opaqueId.brand<'TeamProjectId'>()
export type ProjectId = z.infer<typeof ProjectId>
export const CommentId = opaqueId.brand<'TeamCommentId'>()
export type CommentId = z.infer<typeof CommentId>
export const LabelId = opaqueId.brand<'TeamLabelId'>()
export type LabelId = z.infer<typeof LabelId>
export const InboxItemId = opaqueId.brand<'TeamInboxItemId'>()
export type InboxItemId = z.infer<typeof InboxItemId>
export const ChatSessionId = opaqueId.brand<'TeamChatSessionId'>()
export type ChatSessionId = z.infer<typeof ChatSessionId>
export const RunId = opaqueId.brand<'TeamRunId'>()
export type RunId = z.infer<typeof RunId>
export const RuntimeId = opaqueId.brand<'TeamRuntimeId'>()
export type RuntimeId = z.infer<typeof RuntimeId>
export const MachineId = opaqueId.brand<'TeamMachineId'>()
export type MachineId = z.infer<typeof MachineId>
export const AutopilotId = opaqueId.brand<'TeamAutopilotId'>()
export type AutopilotId = z.infer<typeof AutopilotId>
export const AutopilotTriggerId = opaqueId.brand<'TeamAutopilotTriggerId'>()
export type AutopilotTriggerId = z.infer<typeof AutopilotTriggerId>
export const AutopilotRunId = opaqueId.brand<'TeamAutopilotRunId'>()
export type AutopilotRunId = z.infer<typeof AutopilotRunId>
export const WebhookDeliveryId = opaqueId.brand<'TeamWebhookDeliveryId'>()
export type WebhookDeliveryId = z.infer<typeof WebhookDeliveryId>
export const VcsConnectionId = opaqueId.brand<'TeamVcsConnectionId'>()
export type VcsConnectionId = z.infer<typeof VcsConnectionId>
export const PullRequestId = opaqueId.brand<'TeamPullRequestId'>()
export type PullRequestId = z.infer<typeof PullRequestId>
export const ChannelInstallationId = opaqueId.brand<'TeamChannelInstallationId'>()
export type ChannelInstallationId = z.infer<typeof ChannelInstallationId>
export const ApiTokenId = opaqueId.brand<'TeamApiTokenId'>()
export type ApiTokenId = z.infer<typeof ApiTokenId>
