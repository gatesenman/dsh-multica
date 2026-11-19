/**
 * Pure line parsers turning each CLI's machine output into contract
 * `RunEvent`s plus the facts a run outcome needs (session id, final text,
 * usage, error text).
 */
import type { RunEvent, RunUsage } from '@deepseek-ai/dsh-team-contracts'

/** Contract bound for `tool-result.output`. */
const TOOL_OUTPUT_LIMIT = 65536

/** Mutable facts gathered while parsing one run's output. */
export class RunTranscript {
  readonly events: RunEvent[] = []
  sessionId: string | undefined
  finalText: string | undefined
  errorText: string | undefined
  /** Whether the CLI reported an explicit terminal result. */
  resultSeen = false
  resultIsError = false
  private usageTotal: RunUsage | undefined
  private readonly textByMessage = new Map<string, string>()

  addUsage(input: number, output: number, cached: number): void {
    const usage = { inputTokens: input, outputTokens: output, cachedInputTokens: cached, costUsd: null }
    this.usageTotal = usage
    this.events.push({ type: 'usage', usage, at: now() })
  }

  get usage(): RunUsage | null {
    return this.usageTotal ?? null
  }

  text(text: string): void {
    if (text === '') return
    this.finalText = text
    this.events.push({ type: 'assistant-text', text, at: now() })
  }

  /** Accumulate chunked text under one message id; the joined text becomes the final text. */
  chunk(messageId: string, text: string): void {
    if (text === '') return
    const joined = (this.textByMessage.get(messageId) ?? '') + text
    this.textByMessage.set(messageId, joined)
    this.finalText = joined
    this.events.push({ type: 'assistant-text', text, at: now() })
  }

  reasoning(text: string): void {
    if (text !== '') this.events.push({ type: 'reasoning', text, at: now() })
  }

  toolCall(callId: string, name: string, input: unknown): void {
    this.events.push({ type: 'tool-call', callId, name, input: input ?? null, at: now() })
  }

  toolResult(callId: string, output: unknown, ok: boolean): void {
    const text = typeof output === 'string' ? output : JSON.stringify(output ?? null)
    this.events.push({
      type: 'tool-result', callId, ok, at: now(),
      output: text.length <= TOOL_OUTPUT_LIMIT ? text : `${text.slice(0, TOOL_OUTPUT_LIMIT - 1)}…`,
    })
  }

  error(message: string): void {
    this.errorText = message
    this.events.push({ type: 'error', message: message.slice(0, 8000), at: now() })
  }

  /** Remove and return the events gathered since the last drain. */
  drain(): RunEvent[] {
    return this.events.splice(0)
  }
}

function now(): string {
  return new Date().toISOString()
}

function parse(line: string): Record<string, unknown> | undefined {
  if (!line.startsWith('{')) return undefined
  try {
    const value: unknown = JSON.parse(line)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0
}

function blockText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(item => str(record(item)['text']) ?? '').join('')
}

/**
 * Claude-style stream-json: `system` (session id), `assistant` / `user`
 * messages with text, thinking, tool_use, and tool_result blocks, and a final
 * `result`. Cursor Agent, Copilot, and Grok CLIs emit the same envelope
 * (Cursor adds `tool_call` started/completed lines, handled here too).
 */
export function parseStreamJson(line: string, transcript: RunTranscript): void {
  const message = parse(line)
  if (message === undefined) return
  const type = str(message['type'])
  const sessionId = str(message['session_id']) ?? str(message['sessionId'])
  if (sessionId !== undefined) transcript.sessionId = sessionId
  switch (type) {
    case 'assistant':
    case 'user': {
      const content = record(message['message'])['content']
      if (typeof content === 'string') {
        if (type === 'assistant') transcript.text(content)
        return
      }
      if (!Array.isArray(content)) return
      for (const item of content) {
        const block = record(item)
        switch (block['type']) {
          case 'text':
            if (type === 'assistant') transcript.text(str(block['text']) ?? '')
            break
          case 'thinking':
            transcript.reasoning(str(block['thinking']) ?? str(block['text']) ?? '')
            break
          case 'tool_use':
            transcript.toolCall(str(block['id']) ?? '', str(block['name']) ?? 'tool', block['input'])
            break
          case 'tool_result':
            transcript.toolResult(str(block['tool_use_id']) ?? '', blockText(block['content']), block['is_error'] !== true)
            break
          default:
            break
        }
      }
      return
    }
    case 'tool_call': {
      const callId = str(message['call_id']) ?? ''
      const call = record(message['tool_call'])
      const name = Object.keys(call)[0] ?? 'tool'
      const detail = record(call[name])
      if (message['subtype'] === 'started') transcript.toolCall(callId, name, detail['args'] ?? null)
      else if (message['subtype'] === 'completed') {
        const result = record(detail['result'])
        transcript.toolResult(callId, result['success'] ?? result['error'] ?? result, result['error'] === undefined)
      }
      return
    }
    case 'result': {
      transcript.resultSeen = true
      const isError = message['is_error'] === true || (str(message['subtype']) ?? 'success') !== 'success'
      transcript.resultIsError = isError
      const result = str(message['result'])
      if (isError) transcript.error(result ?? str(message['error']) ?? `result ${str(message['subtype']) ?? 'error'}`)
      else if (result !== undefined && result !== '') transcript.finalText = result
      const usage = record(message['usage'])
      if (Object.keys(usage).length > 0) {
        transcript.addUsage(
          num(usage['input_tokens']) + num(usage['cache_creation_input_tokens']),
          num(usage['output_tokens']),
          num(usage['cache_read_input_tokens']),
        )
      }
      return
    }
    case 'error':
      transcript.error(str(message['message']) ?? str(record(message['error'])['message']) ?? 'CLI error')
      return
    default:
      return
  }
}

/** Codex `app-server` JSON-RPC notifications. Requests and responses are ignored. */
export function parseCodexAppServer(line: string, transcript: RunTranscript): void {
  const message = parse(line)
  if (message === undefined) return
  const method = str(message['method'])
  const params = record(message['params'])
  if (method === undefined) {
    const thread = record(record(message['result'])['thread'])
    const id = str(thread['id'])
    if (id !== undefined) transcript.sessionId = id
    return
  }
  switch (method) {
    case 'item/started':
    case 'item/completed': {
      const item = record(params['item'])
      const id = str(item['id']) ?? ''
      switch (item['type']) {
        case 'agentMessage':
          if (method === 'item/completed') transcript.text(str(item['text']) ?? '')
          break
        case 'reasoning':
          if (method === 'item/completed') transcript.reasoning(blockText(item['summary']) || (str(item['text']) ?? ''))
          break
        case 'commandExecution':
          if (method === 'item/started') transcript.toolCall(id, 'command', { command: item['command'] ?? null })
          else transcript.toolResult(id, str(item['aggregatedOutput']) ?? '', item['exitCode'] === 0 || item['status'] === 'completed')
          break
        case 'fileChange':
        case 'mcpToolCall':
          if (method === 'item/started') transcript.toolCall(id, String(item['type']), item['changes'] ?? item['arguments'] ?? null)
          else transcript.toolResult(id, item['result'] ?? item['status'] ?? '', item['status'] !== 'failed')
          break
        default:
          break
      }
      return
    }
    case 'thread/tokenUsage/updated': {
      const total = record(record(params['tokenUsage'])['total'])
      transcript.addUsage(num(total['inputTokens']), num(total['outputTokens']), num(total['cachedInputTokens']))
      return
    }
    case 'turn/completed': {
      transcript.resultSeen = true
      const turn = record(params['turn'])
      if (turn['status'] === 'failed') {
        transcript.resultIsError = true
        transcript.error(str(record(turn['error'])['message']) ?? 'codex turn failed')
      }
      return
    }
    case 'error':
      transcript.error(str(record(params['error'])['message']) ?? 'codex error')
      return
    default:
      return
  }
}

/** ACP agent → client traffic: `session/update` notifications and the session id. */
export function parseAcp(line: string, transcript: RunTranscript): void {
  const message = parse(line)
  if (message === undefined) return
  const result = record(message['result'])
  const sessionId = str(result['sessionId'])
  if (sessionId !== undefined) transcript.sessionId = sessionId
  if (str(result['stopReason']) !== undefined) transcript.resultSeen = true
  const error = record(message['error'])
  if (str(error['message']) !== undefined) transcript.error(str(error['message']) ?? '')
  if (message['method'] !== 'session/update') return
  const update = record(record(message['params'])['update'])
  switch (update['sessionUpdate']) {
    case 'agent_message_chunk':
      transcript.chunk(str(update['messageId']) ?? 'message', str(record(update['content'])['text']) ?? '')
      return
    case 'agent_thought_chunk':
      transcript.reasoning(str(record(update['content'])['text']) ?? '')
      return
    case 'tool_call':
      transcript.toolCall(str(update['toolCallId']) ?? '', str(update['title']) ?? str(update['kind']) ?? 'tool', update['rawInput'] ?? null)
      return
    case 'tool_call_update': {
      const status = str(update['status'])
      if (status !== 'completed' && status !== 'failed') return
      transcript.toolResult(str(update['toolCallId']) ?? '', update['rawOutput'] ?? blockText(update['content']), status === 'completed')
      return
    }
    default:
      return
  }
}
