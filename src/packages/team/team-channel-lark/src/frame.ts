/**
 * Minimal protobuf codec for the Feishu/Lark long-connection frame
 * (`pbbp2.Frame`). Written from the public wire description; only the fields
 * the transport uses are modeled. Field numbers:
 * 1 SeqID (uint64) · 2 LogID (uint64) · 3 service (int32) · 4 method (int32) ·
 * 5 headers (repeated {1 key, 2 value}) · 6 payload_encoding · 7 payload_type ·
 * 8 payload (bytes) · 9 LogIDNew (string).
 */

/** `method` values. */
export const FrameMethod = { control: 0, data: 1 } as const

export interface LarkFrame {
  seqId: bigint
  logId: bigint
  service: number
  method: number
  headers: Record<string, string>
  payloadEncoding?: string
  payloadType?: string
  payload?: Uint8Array
  logIdNew?: string
}

class Writer {
  private readonly bytes: number[] = []
  varint(value: bigint): void {
    let v = BigInt.asUintN(64, value)
    while (v > 0x7fn) {
      this.bytes.push(Number(v & 0x7fn) | 0x80)
      v >>= 7n
    }
    this.bytes.push(Number(v))
  }
  tag(field: number, wire: number): void {
    this.varint(BigInt((field << 3) | wire))
  }
  lengthDelimited(field: number, data: Uint8Array): void {
    this.tag(field, 2)
    this.varint(BigInt(data.length))
    for (const byte of data) this.bytes.push(byte)
  }
  finish(): Uint8Array {
    return Uint8Array.from(this.bytes)
  }
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export function encodeFrame(frame: LarkFrame): Uint8Array {
  const w = new Writer()
  w.tag(1, 0); w.varint(frame.seqId)
  w.tag(2, 0); w.varint(frame.logId)
  w.tag(3, 0); w.varint(BigInt(frame.service))
  w.tag(4, 0); w.varint(BigInt(frame.method))
  for (const [key, value] of Object.entries(frame.headers)) {
    const h = new Writer()
    h.lengthDelimited(1, encoder.encode(key))
    h.lengthDelimited(2, encoder.encode(value))
    w.lengthDelimited(5, h.finish())
  }
  if (frame.payloadEncoding !== undefined) w.lengthDelimited(6, encoder.encode(frame.payloadEncoding))
  if (frame.payloadType !== undefined) w.lengthDelimited(7, encoder.encode(frame.payloadType))
  if (frame.payload !== undefined) w.lengthDelimited(8, frame.payload)
  if (frame.logIdNew !== undefined) w.lengthDelimited(9, encoder.encode(frame.logIdNew))
  return w.finish()
}

class Reader {
  pos = 0
  constructor(private readonly buf: Uint8Array) {}
  get done(): boolean { return this.pos >= this.buf.length }
  varint(): bigint {
    let result = 0n
    let shift = 0n
    for (;;) {
      if (this.pos >= this.buf.length) throw new RangeError('truncated varint')
      const byte = this.buf[this.pos++] ?? 0
      result |= BigInt(byte & 0x7f) << shift
      if ((byte & 0x80) === 0) return result
      shift += 7n
      if (shift > 63n) throw new RangeError('varint too long')
    }
  }
  bytes(): Uint8Array {
    const length = Number(this.varint())
    if (this.pos + length > this.buf.length) throw new RangeError('truncated field')
    const out = this.buf.subarray(this.pos, this.pos + length)
    this.pos += length
    return out
  }
  skip(wire: number): void {
    if (wire === 0) this.varint()
    else if (wire === 2) this.bytes()
    else if (wire === 1) this.pos += 8
    else if (wire === 5) this.pos += 4
    else throw new RangeError(`unsupported wire type ${wire}`)
  }
}

export function decodeFrame(buf: Uint8Array): LarkFrame {
  const r = new Reader(buf)
  const frame: LarkFrame = { seqId: 0n, logId: 0n, service: 0, method: 0, headers: {} }
  while (!r.done) {
    const tag = Number(r.varint())
    const field = tag >> 3
    const wire = tag & 7
    switch (field) {
      case 1: frame.seqId = r.varint(); break
      case 2: frame.logId = r.varint(); break
      case 3: frame.service = Number(BigInt.asIntN(32, r.varint())); break
      case 4: frame.method = Number(BigInt.asIntN(32, r.varint())); break
      case 5: {
        const h = new Reader(r.bytes())
        let key = ''
        let value = ''
        while (!h.done) {
          const htag = Number(h.varint())
          if (htag >> 3 === 1) key = decoder.decode(h.bytes())
          else if (htag >> 3 === 2) value = decoder.decode(h.bytes())
          else h.skip(htag & 7)
        }
        frame.headers[key] = value
        break
      }
      case 6: frame.payloadEncoding = decoder.decode(r.bytes()); break
      case 7: frame.payloadType = decoder.decode(r.bytes()); break
      case 8: frame.payload = r.bytes().slice(); break
      case 9: frame.logIdNew = decoder.decode(r.bytes()); break
      default: r.skip(wire)
    }
  }
  return frame
}
