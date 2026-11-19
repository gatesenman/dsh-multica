/**
 * Prompt rendering for run assignments. Every section is plain Markdown; the
 * model sees issue, project, comment, chat, and squad facts only — no
 * transport or storage vocabulary.
 * @module @deepseek-ai/dsh-team-dispatch/src/prompt
 */
import { renderMention } from '@deepseek-ai/dsh-team-contracts'
import type {
  AgentDefinition, ChatMessage, Comment, CommentId, Issue, Project, Skill, Squad, Workspace,
} from '@deepseek-ai/dsh-team-contracts'

/** Per-section bounds keeping one prompt finite. */
export const PROMPT_LIMITS = {
  maxComments: 100,
  maxCommentChars: 8000,
  maxChatMessages: 200,
  maxChatMessageChars: 16_000,
} as const

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…[truncated ${text.length - max} characters]`
}

/** Display name of an actor for transcripts. */
export type NameOf = (actor: Comment['author']) => string

/**
 * The system-managed squad-leader protocol plus roster and squad instructions.
 * Stable text; the roster links are the exact mention links the leader must use.
 * @param squad - The squad the agent leads.
 * @param leader - The leader agent.
 * @param roster - Resolved members with display labels.
 * @returns the Markdown section.
 */
export function renderSquadProtocol(
  squad: Squad, leader: AgentDefinition,
  roster: readonly { label: string; mention: Parameters<typeof renderMention>[1]; role: string; human: boolean }[],
): string {
  const lines = [
    '## Squad protocol (system-managed)',
    '',
    `You are ${leader.name}, the leader of the squad "${squad.name}". You coordinate the squad; members do the work.`,
    '',
    '1. Read the issue and the newest comments, then decide the single next step.',
    '2. To hand off work, post a comment that mentions the member with the exact link from the roster below and states the task and the expected result. Then end your turn; you are woken again when a member posts an update.',
    '3. Never mention yourself. A plain "@name" without the link does not reach anyone.',
    '4. Do the work yourself only when no member fits.',
    '5. When the issue is resolved, post a closing summary without mentioning any member.',
    '',
    '### Roster',
    ...(roster.length === 0
      ? ['(no members)']
      : roster.map(m => `- ${renderMention(m.label, m.mention)}${m.human ? ' (person)' : ''}${m.role === '' ? '' : ` — ${m.role}`}`)),
  ]
  if (squad.instructions.trim() !== '') lines.push('', '### Squad instructions', '', squad.instructions.trim())
  return lines.join('\n')
}

/** Inputs of the system prompt. */
export interface SystemPromptInput {
  readonly agent: AgentDefinition
  readonly workspace: Workspace | undefined
  readonly skills: readonly Skill[]
  readonly squadProtocol: string | null
}

/**
 * System prompt: agent instructions, workspace context, available skills, squad protocol.
 * @param input - Resolved facts.
 * @returns the system prompt text.
 */
export function renderSystemPrompt(input: SystemPromptInput): string {
  const parts: string[] = []
  parts.push(`You are ${input.agent.name}, an agent teammate${input.workspace === undefined ? '' : ` in the workspace "${input.workspace.name}"`}.`)
  if (input.agent.instructions.trim() !== '') parts.push(`## Your instructions\n\n${input.agent.instructions.trim()}`)
  if (input.workspace !== undefined && input.workspace.context.trim() !== '') {
    parts.push(`## Workspace context\n\n${input.workspace.context.trim()}`)
  }
  if (input.skills.length > 0) {
    parts.push(`## Skills\n\nThese skills are installed in your skill directory:\n${input.skills.map(s => `- ${s.name}${s.description === '' ? '' : `: ${s.description}`}`).join('\n')}`)
  }
  if (input.squadProtocol !== null) parts.push(input.squadProtocol)
  return parts.join('\n\n')
}

/** Inputs of an issue-run user prompt. */
export interface IssuePromptInput {
  readonly issueKey: string
  readonly issue: Issue
  readonly project: Project | undefined
  readonly comments: readonly Comment[]
  readonly highlight: ReadonlySet<CommentId>
  readonly reason: string
  readonly nameOf: NameOf
  readonly runbook?: string
}

/**
 * User prompt for an issue-bound run.
 * @param input - Resolved issue facts.
 * @returns the user prompt text.
 */
export function renderIssuePrompt(input: IssuePromptInput): string {
  const { issue } = input
  const parts: string[] = []
  parts.push(`${input.reason}\n\nYour final message is posted as your comment on the issue.`)
  if (input.runbook !== undefined && input.runbook.trim() !== '') parts.push(`## Runbook\n\n${input.runbook.trim()}`)
  parts.push([
    `## Issue ${input.issueKey}: ${issue.title}`,
    '',
    `- Status: ${issue.status}`,
    `- Priority: ${issue.priority}`,
    ...(issue.dueDate === null ? [] : [`- Due: ${issue.dueDate}`]),
    '',
    issue.description.trim() === '' ? '(no description)' : issue.description.trim(),
  ].join('\n'))
  if (input.project !== undefined) {
    const p = input.project
    const resources = p.resources.map(r => r.kind === 'git' ? `- git: ${r.url}${r.ref === undefined ? '' : ` (${r.ref})`}` : `- local directory: ${r.path}`)
    parts.push([`## Project: ${p.name}`, '', p.description.trim() === '' ? '(no description)' : p.description.trim(),
      ...(resources.length === 0 ? [] : ['', 'Resources:', ...resources])].join('\n'))
  }
  const visible = input.comments.filter(c => !c.isNote || input.highlight.has(c.id))
  const shown = visible.slice(-PROMPT_LIMITS.maxComments)
  if (shown.length > 0) {
    const omitted = visible.length - shown.length
    const lines = [`## Comments${omitted > 0 ? ` (${omitted} earlier comments omitted)` : ''}`]
    for (const c of shown) {
      const marker = input.highlight.has(c.id) ? ' [new]' : ''
      const thread = c.parentId === null ? '' : ' (reply)'
      lines.push('', `### ${input.nameOf(c.author)} — ${c.createdAt}${thread}${marker}`, '', clip(c.body, PROMPT_LIMITS.maxCommentChars))
    }
    parts.push(lines.join('\n'))
  }
  return parts.join('\n\n')
}

/**
 * User prompt for a chat run: the agent-visible transcript (after the last
 * `/clear` boundary) ending with the message to answer.
 * @param messages - Visible messages, oldest first, ending with the trigger message.
 * @param nameOf - Display names.
 * @param project - Optional attached project.
 * @returns the user prompt text.
 */
export function renderChatPrompt(messages: readonly ChatMessage[], nameOf: NameOf, project: Project | undefined): string {
  const shown = messages.slice(-PROMPT_LIMITS.maxChatMessages)
  const parts = ['This is a private conversation. Reply to the last message; your final message is sent as your reply.']
  if (project !== undefined) {
    parts.push(`## Project: ${project.name}\n\n${project.description.trim() === '' ? '(no description)' : project.description.trim()}`)
  }
  parts.push(['## Conversation', ...shown.map(m => `\n### ${nameOf(m.author)}\n\n${clip(m.text, PROMPT_LIMITS.maxChatMessageChars)}`)].join('\n'))
  return parts.join('\n\n')
}
