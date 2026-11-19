/**
 * Cordis event names and payloads emitted on the Host context by team services.
 * Emit only after the change is durable (commit point). Consumers: dispatch,
 * inbox, realtime API push, channels, VCS automation.
 */
// Named + re-exported so declaration emit keeps the cordis import (see context.ts).
import type { Events as CordisEvents } from '@deepseek-ai/cordis'
import type { ActivityEntry, Comment, InboxItem, Issue } from './board.ts'
import type { AgentDefinition, Squad } from './agents.ts'
import type { Run, RunEvent } from './runs.ts'
import type { Runtime } from './runtime.ts'
import type { Autopilot, AutopilotRun } from './automation.ts'
import type { PullRequest } from './vcs.ts'
import type { ChatMessage } from './channels.ts'
import type { Actor } from './workspace.ts'

export interface TeamEvents {
  'team/issue-created'(issue: Issue, actor: Actor): void
  /** `previous` is the stored value before the change. */
  'team/issue-updated'(issue: Issue, previous: Issue, actor: Actor): void
  'team/issue-deleted'(issue: Issue, actor: Actor): void
  'team/comment-created'(comment: Comment, issue: Issue): void
  'team/activity'(entry: ActivityEntry): void
  'team/inbox-item'(item: InboxItem): void
  'team/agent-changed'(agent: AgentDefinition): void
  'team/squad-changed'(squad: Squad): void
  'team/run-changed'(run: Run, previous: Run | undefined): void
  'team/run-events'(run: Run, events: readonly RunEvent[]): void
  'team/runtime-changed'(runtime: Runtime): void
  'team/autopilot-run'(run: AutopilotRun): void
  /** Emitted after an autopilot create/update/pause/auto-pause/archive commits. */
  'team/autopilot-changed'(autopilot: Autopilot): void
  'team/pull-request-changed'(pr: PullRequest): void
  'team/chat-message'(message: ChatMessage): void
}

declare module '@deepseek-ai/cordis' {
  interface Events extends TeamEvents {}
}

/** Cordis `Events` including the team-plane events (keeps the cordis import in emitted `.d.ts`). */
export type TeamCordisEvents = CordisEvents
