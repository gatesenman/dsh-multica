import { describe, expect, it } from 'vitest'
import { RunEvent } from '@deepseek-ai/dsh-team-contracts'
import { assistantText, TOOL_OUTPUT_LIMIT, toRunEvents, UsageAccumulator } from '../src/events.ts'

const AT = '2026-10-10T00:00:00.000Z'

describe('dsh Session events → RunEvent', () => {
  it('maps an assistant message to reasoning, text, then usage, all contract-valid', () => {
    const events = toRunEvents({
      type: 'assistant/message',
      data: {
        message: { content: [{ type: 'reasoning', text: 'think' }, { type: 'text', text: 'hello' }] },
        usage: { inputTokens: 3, outputTokens: 4, cacheReadTokens: 1 },
      },
    }, AT)
    expect(events.map(event => event.type)).toEqual(['reasoning', 'assistant-text', 'usage'])
    for (const event of events) expect(RunEvent.parse(JSON.parse(JSON.stringify(event)))).toEqual(event)
    expect(assistantText({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'hello' }] } } })).toBe('hello')
    expect(assistantText({ type: 'tool/call' })).toBeUndefined()
  })

  it('maps tool calls and bounded tool results', () => {
    expect(toRunEvents({ type: 'tool/call', data: { callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' } }, AT))
      .toEqual([{ type: 'tool-call', callId: 'c1', name: 'bash', input: { command: 'ls' }, at: AT }])
    const [result] = toRunEvents({
      type: 'tool/result',
      data: { message: { toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'x'.repeat(TOOL_OUTPUT_LIMIT + 10) }] } },
    }, AT)
    expect(result).toMatchObject({ type: 'tool-result', callId: 'c1', ok: false })
    expect(RunEvent.parse(result)).toBeDefined()
  })

  it('surfaces a failed turn as an error event and ignores unrelated events', () => {
    expect(toRunEvents({ type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'AUTH', message: 'bad key' } } } }, AT))
      .toEqual([{ type: 'error', message: 'AUTH: bad key', at: AT }])
    expect(toRunEvents({ type: 'turn/end', data: { reason: { kind: 'stop' } } }, AT)).toEqual([])
    expect(toRunEvents({ type: 'step/start' }, AT)).toEqual([])
  })

  it('accumulates usage across steps', () => {
    const usage = new UsageAccumulator()
    expect(usage.value).toBeNull()
    usage.add({ inputTokens: 1, outputTokens: 2 })
    usage.add({ inputTokens: 3, cacheReadTokens: 5 })
    usage.add(null)
    expect(usage.value).toEqual({ inputTokens: 4, outputTokens: 2, cachedInputTokens: 5, costUsd: null })
  })
})
