/**
 * Server-sent events fan-out of `team/*` events. Each frame is delivered only
 * to principals that are members of the event's workspace at send time;
 * personal events (inbox items, private chat messages) only to their user, and
 * agent changes only to principals whose Access lets them view the agent.
 */
import type { ServerResponse } from 'node:http'
import type { Principal, TeamEvents, UserId, WorkspaceId } from '@deepseek-ai/dsh-team-contracts'
import { isMember, userIdOf, type TeamServices } from './services.ts'

export type TeamEventName = keyof TeamEvents

/** Every event the stream forwards. */
export const TEAM_EVENT_NAMES = [
  'team/issue-created', 'team/issue-updated', 'team/issue-deleted', 'team/comment-created', 'team/activity', 'team/inbox-item',
  'team/agent-changed', 'team/squad-changed', 'team/run-changed', 'team/run-events', 'team/runtime-changed', 'team/autopilot-run',
  'team/autopilot-changed', 'team/pull-request-changed', 'team/chat-message',
] as const satisfies readonly TeamEventName[]

type Args<N extends TeamEventName> = Parameters<TeamEvents[N]>

/** Who may receive one event. */
interface Audience {
  readonly workspaceIds: readonly WorkspaceId[]
  /** Restrict to one member (inbox, private chat). */
  readonly userId?: UserId
  /** Additional per-principal predicate (agent visibility). */
  readonly visible?: (principal: Principal) => boolean
}

/** Named JSON payload for one event (positional Cordis args → object). */
function payloadOf(name: TeamEventName, args: readonly unknown[]): Record<string, unknown> {
  switch (name) {
    case 'team/issue-created':
    case 'team/issue-deleted': return { issue: args[0], actor: args[1] }
    case 'team/issue-updated': return { issue: args[0], previous: args[1], actor: args[2] }
    case 'team/comment-created': return { comment: args[0], issue: args[1] }
    case 'team/activity': return { entry: args[0] }
    case 'team/inbox-item': return { item: args[0] }
    case 'team/agent-changed': return { agent: args[0] }
    case 'team/squad-changed': return { squad: args[0] }
    case 'team/run-changed': return { run: args[0], previous: args[1] ?? null }
    case 'team/run-events': return { run: args[0], events: args[1] }
    case 'team/runtime-changed': return { runtime: args[0] }
    case 'team/autopilot-run': return { run: args[0] }
    case 'team/autopilot-changed': return { autopilot: args[0] }
    case 'team/pull-request-changed': return { pullRequest: args[0] }
    case 'team/chat-message': return { message: args[0] }
  }
}

/** Resolve the audience of an event from its payload and the current service state. */
export function audienceOf(services: TeamServices, name: TeamEventName, args: readonly unknown[]): Audience | null {
  const a = args as Args<TeamEventName>
  switch (name) {
    case 'team/issue-created':
    case 'team/issue-updated':
    case 'team/issue-deleted': return { workspaceIds: [(a as Args<'team/issue-created'>)[0].workspaceId] }
    case 'team/comment-created': return { workspaceIds: [(a as Args<'team/comment-created'>)[0].workspaceId] }
    case 'team/activity': {
      const issue = services.teamBoard?.getIssue((a as Args<'team/activity'>)[0].issueId)
      return issue === undefined ? null : { workspaceIds: [issue.workspaceId] }
    }
    case 'team/inbox-item': {
      const item = (a as Args<'team/inbox-item'>)[0]
      return { workspaceIds: [item.workspaceId], userId: item.userId }
    }
    case 'team/agent-changed': {
      const agent = (a as Args<'team/agent-changed'>)[0]
      return {
        workspaceIds: [agent.workspaceId],
        visible: principal => services.teamAccess?.canViewAgent(principal, agent) ?? false,
      }
    }
    case 'team/squad-changed': return { workspaceIds: [(a as Args<'team/squad-changed'>)[0].workspaceId] }
    case 'team/run-changed': return { workspaceIds: [(a as Args<'team/run-changed'>)[0].workspaceId] }
    case 'team/run-events': return { workspaceIds: [(a as Args<'team/run-events'>)[0].workspaceId] }
    case 'team/runtime-changed': return { workspaceIds: [(a as Args<'team/runtime-changed'>)[0].workspaceId] }
    case 'team/autopilot-changed': return { workspaceIds: [(a as Args<'team/autopilot-changed'>)[0].workspaceId] }
    case 'team/autopilot-run': {
      const autopilot = services.teamAutopilots?.get((a as Args<'team/autopilot-run'>)[0].autopilotId)
      return autopilot === undefined ? null : { workspaceIds: [autopilot.workspaceId] }
    }
    case 'team/pull-request-changed': {
      const pr = (a as Args<'team/pull-request-changed'>)[0]
      const workspaceIds = new Set<WorkspaceId>()
      for (const issueId of pr.linkedIssueIds) {
        const issue = services.teamBoard?.getIssue(issueId)
        if (issue !== undefined) workspaceIds.add(issue.workspaceId)
      }
      return workspaceIds.size === 0 ? null : { workspaceIds: [...workspaceIds] }
    }
    case 'team/chat-message': {
      const chat = services.teamChat?.get((a as Args<'team/chat-message'>)[0].chatSessionId)
      return chat === undefined ? null : { workspaceIds: [chat.workspaceId], userId: chat.ownerId }
    }
  }
}

interface Subscriber {
  readonly res: ServerResponse
  readonly principal: Principal
  /** Optional `?workspaceId=` narrowing. */
  readonly workspaceId: WorkspaceId | undefined
}

/** In-process SSE hub. One instance per mounted API. */
export class TeamEventHub {
  private readonly subscribers = new Set<Subscriber>()
  private seq = 0
  private timer: ReturnType<typeof setInterval> | undefined

  /**
   * @param services - per-call service resolver (membership is evaluated at send time).
   * @param heartbeatMs - interval of `: ping` comments keeping proxies from closing idle streams.
   */
  constructor(private readonly services: () => TeamServices, private readonly heartbeatMs: number) {}

  /** Number of open streams (tests, diagnostics). */
  get size(): number {
    return this.subscribers.size
  }

  /** Open one stream on an already-authenticated response. */
  attach(res: ServerResponse, principal: Principal, workspaceId: WorkspaceId | undefined): void {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write(': connected\nretry: 3000\n\n')
    const subscriber: Subscriber = { res, principal, workspaceId }
    this.subscribers.add(subscriber)
    res.on('close', () => {
      this.subscribers.delete(subscriber)
      this.updateTimer()
    })
    this.updateTimer()
  }

  /** Deliver one Cordis event to every subscriber in its audience. */
  publish(name: TeamEventName, args: readonly unknown[]): void {
    if (this.subscribers.size === 0) return
    const services = this.services()
    let audience: Audience | null
    try {
      audience = audienceOf(services, name, args)
    } catch {
      return
    }
    if (audience === null) return
    const id = ++this.seq
    const frame = `id: ${id}\nevent: ${name}\ndata: ${JSON.stringify(payloadOf(name, args))}\n\n`
    for (const subscriber of this.subscribers) {
      if (!this.allowed(services, subscriber, audience)) continue
      subscriber.res.write(frame)
    }
  }

  /** Close every stream (plugin disposal). */
  close(): void {
    for (const subscriber of this.subscribers) subscriber.res.end()
    this.subscribers.clear()
    this.updateTimer()
  }

  private allowed(services: TeamServices, subscriber: Subscriber, audience: Audience): boolean {
    const { principal } = subscriber
    if (audience.userId !== undefined && userIdOf(principal) !== audience.userId) return false
    const workspaces = audience.workspaceIds.filter(ws => subscriber.workspaceId === undefined || ws === subscriber.workspaceId)
    if (!workspaces.some(ws => isMember(services, principal, ws))) return false
    return audience.visible === undefined || audience.visible(principal)
  }

  private updateTimer(): void {
    if (this.subscribers.size > 0 && this.timer === undefined) {
      this.timer = setInterval(() => {
        for (const subscriber of this.subscribers) subscriber.res.write(': ping\n\n')
      }, this.heartbeatMs)
      this.timer.unref()
    } else if (this.subscribers.size === 0 && this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }
}
