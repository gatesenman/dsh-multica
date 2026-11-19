/**
 * Storage domains of the dispatch package: private chat sessions with their
 * messages (`team_chat`), and the write-back ledger that makes `writeBack`
 * idempotent across restarts (`team_dispatch`).
 * @module @deepseek-ai/dsh-team-dispatch/src/spec
 */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { ChatMessage, ChatSession } from '@deepseek-ai/dsh-team-contracts'
import type { ChatSessionId, RunId } from '@deepseek-ai/dsh-team-contracts'
import { z } from 'zod'

export const teamChatDomain = defineDomain({
  name: 'team_chat',
  version: 1,
  tables: {
    chats: domainTable<ChatSessionId, ChatSession>(ChatSession),
    /** Key: `<chatSessionId>/<index padded to 8 digits>`. */
    messages: domainTable<string, ChatMessage>(ChatMessage),
  },
})

export const WriteBackRecord = z.object({
  runId: z.string().min(1),
  status: z.enum(['completed', 'failed', 'cancelled']),
  at: z.iso.datetime(),
})
export type WriteBackRecord = z.infer<typeof WriteBackRecord>

export const teamDispatchDomain = defineDomain({
  name: 'team_dispatch',
  version: 1,
  tables: {
    writebacks: domainTable<RunId, WriteBackRecord>(WriteBackRecord),
  },
})
