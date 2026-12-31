// Builds synthetic Google Recorder-like .m4a bytes for tests.

export interface FixtureWord {
  text: string
  display?: string
  startMs: number
  endMs: number
}

export interface FixtureSample {
  words: FixtureWord[]
  language?: string
}

const enc = new TextEncoder()

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n)
  return b
}

function u64(n: number): Uint8Array {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, BigInt(n))
  return b
}

function box(type: string, ...children: Uint8Array[]): Uint8Array {
  const body = concat(children)
  return concat([u32(8 + body.length), enc.encode(type), body])
}

function fullBox(type: string, ...children: Uint8Array[]): Uint8Array {
  return box(type, u32(0), ...children)
}

function varint(n: number): Uint8Array {
  const out: number[] = []
  while (n >= 0x80) {
    out.push((n % 0x80) | 0x80)
    n = Math.floor(n / 0x80)
  }
  out.push(n)
  return Uint8Array.from(out)
}

function lenField(field: number, payload: Uint8Array): Uint8Array {
  return concat([varint((field << 3) | 2), varint(payload.length), payload])
}

function varintField(field: number, n: number): Uint8Array {
  return concat([varint(field << 3), varint(n)])
}

export function encodeSample(sample: FixtureSample): Uint8Array {
  const words = sample.words.map((w) => {
    const parts = [lenField(1, enc.encode(w.text))]
    if (w.display !== undefined) parts.push(lenField(2, enc.encode(w.display)))
    parts.push(varintField(3, w.startMs), varintField(4, w.endMs))
    // Unknown fields the reader must skip: field 7 (varint), field 9 (fixed64).
    parts.push(varintField(7, 1), concat([varint((9 << 3) | 1), new Uint8Array(8)]))
    return lenField(1, concat(parts))
  })
  const fixed32 = concat([varint((2 << 3) | 5), u32(12345)])
  const lang = sample.language ? [lenField(3, enc.encode(sample.language))] : []
  const message = concat([...words, fixed32, ...lang])
  return concat([u32(message.length), message])
}

function stsdEntry(format: string, mime?: string): Uint8Array {
  // 6 reserved bytes + data reference index, then format-specific fields.
  // `mett` carries content_encoding and mime_format as null-terminated strings.
  const payload = mime ? enc.encode(`${mime}\0${mime}\0`) : new Uint8Array(8)
  return box(format, new Uint8Array(6), Uint8Array.of(0, 1), payload)
}

function trak(
  handler: string,
  format: string,
  sizes: number[],
  offsets: number[],
  co64: boolean,
  mime?: string,
): Uint8Array {
  const stsd = fullBox("stsd", u32(1), stsdEntry(format, mime))
  const stsz = fullBox("stsz", u32(0), u32(sizes.length), ...sizes.map(u32))
  // One sample per chunk so each sample has its own offset.
  const stsc = fullBox("stsc", u32(1), u32(1), u32(1), u32(1))
  const chunkOffsets = co64
    ? fullBox("co64", u32(offsets.length), ...offsets.map(u64))
    : fullBox("stco", u32(offsets.length), ...offsets.map(u32))
  const stts = fullBox("stts", u32(0))
  const stbl = box("stbl", stsd, stts, stsc, stsz, chunkOffsets)
  const hdlr = fullBox("hdlr", u32(0), enc.encode(handler), new Uint8Array(13))
  const mdhd = fullBox("mdhd", u32(0), u32(0), u32(90000), u32(0), u32(0))
  return box("trak", box("mdia", mdhd, hdlr, box("minf", stbl)))
}

export const TRANSCRIPTION_MIME = "application/transcription_2"

export function buildM4a(
  samples: Uint8Array[],
  opts: {
    withMett?: boolean
    co64?: boolean
    truncateLast?: number
    /** Samples of an `application/audio_tags_2` mett track placed before the transcript. */
    decoy?: Uint8Array[]
  } = {},
): ArrayBuffer {
  const { withMett = true, co64 = false, truncateLast = 0, decoy } = opts
  const ftyp = box("ftyp", enc.encode("M4A "), u32(0), enc.encode("isomM4A "))
  const audio = Uint8Array.of(1, 2, 3, 4)
  const build = (base: number) => {
    let o = base + 8 + audio.length
    const place = (list: Uint8Array[]) =>
      list.map((s) => {
        const at = o
        o += s.length
        return at
      })
    const traks = [trak("soun", "mp4a", [audio.length], [base + 8], co64)]
    if (decoy) {
      const sizes = decoy.map((s) => s.length)
      traks.push(trak("meta", "mett", sizes, place(decoy), co64, "application/audio_tags_2"))
    }
    if (withMett) {
      const sizes = samples.map((s) => s.length)
      traks.push(trak("meta", "mett", sizes, place(samples), co64, TRANSCRIPTION_MIME))
    }
    return box("moov", ...traks)
  }
  // mdat follows moov; moov size doesn't depend on offset values.
  const moovSize = build(0).length
  const moov = build(ftyp.length + moovSize)
  const mdat = box("mdat", audio, ...(decoy ?? []), ...samples)
  const all = concat([ftyp, moov, mdat])
  return all.slice(0, all.length - truncateLast).buffer
}
