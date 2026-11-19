/** Bounded raw-body intake and JSON answers for the autopilot ingress route. */
import type { IncomingMessage, ServerResponse } from 'node:http'

/** The body exceeded the byte ceiling (declared or streamed). */
export class BodyTooLargeError extends Error {
  override readonly name = 'BodyTooLargeError'
}

/** The body stream ended early or carried an invalid Content-Length. */
export class BodyAbortedError extends Error {
  override readonly name = 'BodyAbortedError'
}

/**
 * Read one request body as bytes, refusing anything above `maxBytes`.
 * @param request - incoming request before any parser consumed it.
 * @param maxBytes - inclusive byte ceiling.
 * @returns the exact body bytes.
 */
export async function readBoundedBody(request: IncomingMessage, maxBytes: number): Promise<Uint8Array> {
  const declared = request.headers['content-length']
  if (declared !== undefined) {
    if (!/^(0|[1-9]\d*)$/.test(declared)) throw new BodyAbortedError('invalid Content-Length')
    if (Number(declared) > maxBytes) {
      request.resume()
      throw new BodyTooLargeError('request body is too large')
    }
  }
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const raw of request) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as string)
      size += chunk.byteLength
      if (size > maxBytes) {
        request.resume()
        throw new BodyTooLargeError('request body is too large')
      }
      chunks.push(chunk)
    }
  } catch (error: unknown) {
    if (error instanceof BodyTooLargeError) throw error
    throw new BodyAbortedError('request body was aborted')
  }
  if (!request.complete) throw new BodyAbortedError('request body was aborted')
  return new Uint8Array(Buffer.concat(chunks, size))
}

/** Write one JSON response exactly once. */
export function respondJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(text)
}

/** Flatten Node's header bag to a lower-case single-value record. */
export function flattenHeaders(request: IncomingMessage): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(request.headers)) {
    out[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value
  }
  return out
}
