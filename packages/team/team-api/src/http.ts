/** Small node:http helpers: JSON bodies with a byte cap, JSON responses, and header access. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { ApiError } from './errors.ts'

/**
 * Read and parse a JSON request body.
 * @param req - the incoming request.
 * @param maxBytes - complete-body ceiling; larger bodies answer 400 `invalid` before parsing.
 * @returns the parsed value, or `undefined` for an empty body.
 */
export async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > maxBytes) throw new ApiError('invalid', `request body exceeds ${maxBytes} bytes`)
    chunks.push(chunk)
  }
  if (size === 0) return undefined
  const type = header(req, 'content-type') ?? ''
  if (!/^application\/json\b/i.test(type)) throw new ApiError('invalid', 'request body must be application/json')
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new ApiError('invalid', 'request body is not valid JSON')
  }
}

/** Write one JSON response. */
export function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

/** First value of a request header. */
export function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}

/** Whether the TCP peer is a loopback address. */
export function isLoopbackPeer(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress ?? ''
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.')
}
