/** Pure mapping from dsh Session events to contract `RunEvent`s. */
import type { RunEvent, RunUsage } from '@deepseek-ai/dsh-team-contracts'

/** Contract bound for `tool-result.output`. */
export const TOOL_OUTPUT_LIMIT = 65536

/** Minimal structural view of the Session events this backend reads. */
export interface SessionEventLike {
  readonly type: string
  readonly data?: unknown
}

interface Block { readonly type: string; readonly text?: string }

function blocks(value: unknown): readonly Block[] {
  return Array.isArray(value) ? value.filter((b): b is Block => typeof b === 'object' && b !== null && typeof (b as Block).type === 'string') : []
}

function textOf(content: unknown, type: 'text' | 'reasoning'): string {
  return blocks(content).filter(b => b.type === type && typeof b.text === 'string').map(b => b.text).join('')
}

function bound(text: string): string {
  return text.length <= TOOL_OUTPUT_LIMIT ? text : `${text.slice(0, TOOL_OUTPUT_LIMIT - 1)}…`
}

function parseArguments(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw ?? null
  try { return JSON.parse(raw) } catch { return raw }
}

/** Accumulates usage across steps of one run. */
export class UsageAccumulator {
  private input = 0
  private output = 0
  private cached = 0
  private seen = false

  add(usage: unknown): void {
    if (typeof usage !== 'object' || usage === null) return
    const u = usage as { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number }
    this.seen = true
    this.input += u.inputTokens ?? 0
    this.output += u.outputTokens ?? 0
    this.cached += u.cacheReadTokens ?? 0
  }

  get value(): RunUsage | null {
    return this.seen ? { inputTokens: this.input, outputTokens: this.output, cachedInputTokens: this.cached, costUsd: null } : null
  }
}

/**
 * Translate one Session event. Assistant messages yield reasoning before text,
 * then a `usage` event when the adapter reported usage.
 */
export function toRunEvents(event: SessionEventLike, at: string = new Date().toISOString()): RunEvent[] {
  const data = (event.data ?? {}) as Record<string, unknown>
  switch (event.type) {
    case 'assistant/message': {
      const message = (data['message'] ?? {}) as { content?: unknown }
      const out: RunEvent[] = []
      const reasoning = textOf(message.content, 'reasoning')
      if (reasoning !== '') out.push({ type: 'reasoning', text: reasoning, at })
      const text = textOf(message.content, 'text')
      if (text !== '') out.push({ type: 'assistant-text', text, at })
      const usage = data['usage'] as { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number } | undefined
      if (usage !== undefined) {
        out.push({
          type: 'usage',
          usage: {
            inputTokens: usage.inputTokens ?? 0,
            outputTokens: usage.outputTokens ?? 0,
            cachedInputTokens: usage.cacheReadTokens ?? 0,
            costUsd: null,
          },
          at,
        })
      }
      return out
    }
    case 'tool/call':
      return [{ type: 'tool-call', callId: String(data['callId']), name: String(data['name']), input: parseArguments(data['arguments']), at }]
    case 'tool/result': {
      const message = (data['message'] ?? {}) as { toolCallId?: unknown; isError?: boolean; content?: unknown }
      return [{ type: 'tool-result', callId: String(message.toolCallId), ok: message.isError !== true, output: bound(textOf(message.content, 'text')), at }]
    }
    case 'turn/end': {
      const reason = (data['reason'] ?? {}) as { kind?: string; error?: { message?: string; code?: string } }
      if (reason.kind === 'error') return [{ type: 'error', message: `${reason.error?.code ?? 'UNKNOWN'}: ${reason.error?.message ?? 'turn failed'}`.slice(0, 8000), at }]
      return []
    }
    default:
      return []
  }
}

/** Final assistant text of an assistant/message event, or undefined. */
export function assistantText(event: SessionEventLike): string | undefined {
  if (event.type !== 'assistant/message') return undefined
  const message = ((event.data ?? {}) as { message?: { content?: unknown } }).message
  const text = textOf(message?.content, 'text')
  return text === '' ? undefined : text
}
