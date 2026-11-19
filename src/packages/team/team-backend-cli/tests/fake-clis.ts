/**
 * Recorded-protocol fake agent CLIs installed on PATH for backend tests. Each
 * is a dependency-free Node script speaking the real CLI's machine protocol.
 * `FAKE_MODE=hang` writes `$FAKE_PID_FILE` and blocks (cancel tests);
 * `FAKE_MODE=auth` fails like a logged-out CLI.
 */
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const prelude = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
const mode = process.env.FAKE_MODE || 'ok'
const out = (message) => process.stdout.write(JSON.stringify(message) + '\n')
if (process.argv.includes('--version')) { console.log(VERSION); process.exit(0) }
if (process.env.FAKE_ARGV_LOG) fs.appendFileSync(process.env.FAKE_ARGV_LOG, JSON.stringify(process.argv.slice(2)) + '\n')
if (mode === 'auth') { process.stderr.write('Error: 401 Unauthorized: invalid api key, please log in\n'); process.exit(1) }
function hang() { fs.writeFileSync(process.env.FAKE_PID_FILE, String(process.pid)); setInterval(() => {}, 1000) }
function lines(onMessage) {
  let buffer = ''
  process.stdin.on('data', (chunk) => {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line) onMessage(JSON.parse(line))
    }
  })
}
`

/** Claude Code `--input-format stream-json` control protocol as driven by the Agent SDK. */
const claude = prelude.replace('VERSION', '\'2.1.263 (Claude Code)\'') + String.raw`
const session = 'claude-session-1'
process.stdin.on('end', () => process.exit(0))
lines((message) => {
  if (message.type === 'control_request') {
    out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: {} } })
    return
  }
  if (message.type !== 'user') return
  if (mode === 'hang') return hang()
  out({ type: 'system', subtype: 'init', session_id: session, uuid: 'u0', cwd: process.cwd(), tools: ['Bash'], mcp_servers: [], model: 'fake', permissionMode: 'bypassPermissions', slash_commands: [], apiKeySource: 'none', output_style: 'default', agents: [], skills: [], plugins: [], claude_code_version: '2.1.263' })
  out({ type: 'assistant', session_id: session, uuid: 'u1', parent_tool_use_id: null, message: { id: 'm1', type: 'message', role: 'assistant', model: 'fake', content: [{ type: 'thinking', thinking: 'plan', signature: 's' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo $DSH_TEAM_RUN_ID' } }], stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } })
  out({ type: 'user', session_id: session, uuid: 'u2', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: String(process.env.DSH_TEAM_RUN_ID) }] } })
  out({ type: 'assistant', session_id: session, uuid: 'u3', parent_tool_use_id: null, message: { id: 'm2', type: 'message', role: 'assistant', model: 'fake', content: [{ type: 'text', text: 'FAKE_CLAUDE_DONE' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'FAKE_CLAUDE_DONE', session_id: session, uuid: 'u4', duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 0 }, modelUsage: {}, permission_denials: [] })
})
`

/** Codex `app-server` JSON-RPC over stdio. */
const codex = prelude.replace('VERSION', '\'codex-cli 0.50.0\'') + String.raw`
process.stdin.on('end', () => process.exit(0))
const thread = { id: 'th_fake', ephemeral: true, preview: '', modelProvider: 'fake', createdAt: 0, updatedAt: 0, path: null, cwd: process.cwd(), cliVersion: '0.50.0', source: 'appServer', gitInfo: null, turns: [] }
lines((message) => {
  if (message.method === 'initialize') return out({ id: message.id, result: { userAgent: 'fake-codex/0.50.0' } })
  if (message.method === 'thread/start') return out({ id: message.id, result: { thread, model: 'fake', modelProvider: 'fake', cwd: process.cwd(), approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' }, reasoningEffort: null } })
  if (message.method === 'turn/start') {
    const turn = { id: 'tu_fake', items: [], status: 'inProgress', error: null }
    out({ id: message.id, result: { turn } })
    if (mode === 'hang') return hang()
    const base = { threadId: thread.id, turnId: turn.id }
    out({ method: 'turn/started', params: { threadId: thread.id, turn } })
    out({ method: 'item/started', params: { ...base, item: { type: 'commandExecution', id: 'c1', command: 'echo hi', cwd: process.cwd(), status: 'inProgress', aggregatedOutput: null, exitCode: null } } })
    out({ method: 'item/completed', params: { ...base, item: { type: 'commandExecution', id: 'c1', command: 'echo hi', cwd: process.cwd(), status: 'completed', aggregatedOutput: 'hi\n', exitCode: 0 } } })
    out({ method: 'item/completed', params: { ...base, item: { type: 'agentMessage', id: 'a1', text: 'FAKE_CODEX_DONE', phase: 'final_answer' } } })
    out({ method: 'thread/tokenUsage/updated', params: { ...base, tokenUsage: { total: { inputTokens: 7, outputTokens: 3, cachedInputTokens: 1, reasoningOutputTokens: 0, totalTokens: 10 }, last: { inputTokens: 7, outputTokens: 3, cachedInputTokens: 1, reasoningOutputTokens: 0, totalTokens: 10 }, modelContextWindow: null } } })
    out({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } })
    return
  }
  if (message.method === 'turn/interrupt') return out({ id: message.id, result: {} })
  if (message.id !== undefined && message.method !== undefined) out({ id: message.id, result: {} })
})
`

/** Agent Client Protocol agent (gemini --experimental-acp, qwen, kimi, opencode acp). */
const acp = prelude.replace('VERSION', '\'0.9.0\'') + String.raw`
process.stdin.on('end', () => process.exit(0))
let pending
lines((message) => {
  const reply = (result) => out({ jsonrpc: '2.0', id: message.id, result })
  if (message.method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] })
  if (message.method === 'session/new') return reply({ sessionId: 'acp-session-1' })
  if (message.method === 'session/cancel') { if (pending) out({ jsonrpc: '2.0', id: pending, result: { stopReason: 'cancelled' } }); return }
  if (message.method === 'session/prompt') {
    if (mode === 'hang') { pending = message.id; return hang() }
    const update = (u) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-session-1', update: u } })
    update({ sessionUpdate: 'tool_call', toolCallId: 'k1', title: 'read_file', kind: 'read', status: 'pending', rawInput: { path: 'README.md' } })
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'k1', status: 'completed', rawOutput: 'contents' })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'FAKE_ACP_' } })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DONE' } })
    return reply({ stopReason: 'end_turn' })
  }
  if (message.id !== undefined && message.method !== undefined) out({ jsonrpc: '2.0', id: message.id, result: null })
})
`

/** One-shot headless CLI printing stream-json (cursor-agent, copilot, grok). */
const streamJson = (tool: string): string => prelude.replace('VERSION', '\'1.4.2\'') + String.raw`
if (mode === 'hang') hang()
else {
  const prompt = process.argv.slice(2).join(' ')
  const session = '${tool}-session-1'
  out({ type: 'system', subtype: 'init', session_id: session, model: 'fake' })
  out({ type: 'tool_call', subtype: 'started', call_id: 'x1', tool_call: { shellToolCall: { args: { command: 'ls' } } }, session_id: session })
  out({ type: 'tool_call', subtype: 'completed', call_id: 'x1', tool_call: { shellToolCall: { args: { command: 'ls' }, result: { success: { stdout: 'a' } } } }, session_id: session })
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'FAKE_${tool.toUpperCase().replace('-', '_')}_DONE' }] }, session_id: session })
  out({ type: 'result', subtype: 'success', is_error: false, result: 'FAKE_${tool.toUpperCase().replace('-', '_')}_DONE ' + (prompt.includes('TASK') ? 'saw-task' : 'no-task'), session_id: session })
}
`

/** Write every fake CLI into a fresh directory; returns that directory (prepend it to PATH). */
export function installFakeClis(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wsc-fake-cli-'))
  const scripts: Record<string, string> = {
    'claude': claude,
    'codex': codex,
    'gemini': acp,
    'qwen': acp,
    'kimi': acp,
    'opencode': acp,
    'cursor-agent': streamJson('cursor-agent'),
    'copilot': streamJson('copilot'),
    'grok': streamJson('grok'),
  }
  for (const [name, script] of Object.entries(scripts)) {
    const path = join(dir, name)
    writeFileSync(path, script)
    chmodSync(path, 0o755)
  }
  return dir
}
