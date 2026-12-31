import type { TakeTranscript, TranscriptWord } from "./edl.types"

// Google Recorder keeps its transcript in an .m4a as a timed-metadata track: sample entry `mett`,
// mime `application/transcription_2`. Each sample is a 4-byte big-endian length, then a protobuf
// message. Field 1 repeats once per word; field 3 is the language tag.

interface Box {
  type: string
  start: number
  end: number
}

function* boxes(view: DataView, start: number, end: number): Generator<Box> {
  let pos = start
  while (pos + 8 <= end) {
    let size = view.getUint32(pos)
    const type = String.fromCharCode(
      view.getUint8(pos + 4),
      view.getUint8(pos + 5),
      view.getUint8(pos + 6),
      view.getUint8(pos + 7),
    )
    let header = 8
    if (size === 1) {
      size = Number(view.getBigUint64(pos + 8))
      header = 16
    } else if (size === 0) {
      size = end - pos
    }
    if (size < header || pos + size > end) throw new Error(`bad box ${type}`)
    yield { type, start: pos + header, end: pos + size }
    pos += size
  }
}

function child(view: DataView, parent: Box, type: string): Box | undefined {
  for (const b of boxes(view, parent.start, parent.end)) if (b.type === type) return b
  return undefined
}

function must(box: Box | undefined): Box {
  if (!box) throw new Error("missing box")
  return box
}

function isTranscriptTrack(view: DataView, stbl: Box): boolean {
  const stsd = must(child(view, stbl, "stsd"))
  // Skip the full-box header (4) and the entry count (4); sample entries follow as boxes.
  for (const entry of boxes(view, stsd.start + 8, stsd.end)) {
    if (entry.type !== "mett") continue
    // After 6 reserved bytes and the data reference index come content_encoding and
    // mime_format, null-terminated. Recorder also writes audio_tags and waveform mett
    // tracks; only the transcription one has words.
    const fields = new TextDecoder()
      .decode(new Uint8Array(view.buffer, entry.start + 8, entry.end - entry.start - 8))
      .split("\0")
    if (fields.some((f) => f.startsWith("application/transcription"))) return true
  }
  return false
}

function sampleRanges(view: DataView, stbl: Box): Array<[number, number]> {
  const stsz = must(child(view, stbl, "stsz"))
  const fixedSize = view.getUint32(stsz.start + 4)
  const count = view.getUint32(stsz.start + 8)
  const sizes = Array.from({ length: count }, (_, i) =>
    fixedSize !== 0 ? fixedSize : view.getUint32(stsz.start + 12 + 4 * i),
  )

  const stco = child(view, stbl, "stco")
  const co64 = child(view, stbl, "co64")
  const offsetBox = must(stco ?? co64)
  const chunkCount = view.getUint32(offsetBox.start + 4)
  const chunkOffsets = Array.from({ length: chunkCount }, (_, i) =>
    stco
      ? view.getUint32(offsetBox.start + 8 + 4 * i)
      : Number(view.getBigUint64(offsetBox.start + 8 + 8 * i)),
  )

  // stsc runs: from `firstChunk` (1-based) on, each chunk holds `perChunk` samples.
  const stsc = must(child(view, stbl, "stsc"))
  const runs = Array.from({ length: view.getUint32(stsc.start + 4) }, (_, i) => ({
    firstChunk: view.getUint32(stsc.start + 8 + 12 * i),
    perChunk: view.getUint32(stsc.start + 12 + 12 * i),
  }))

  const ranges: Array<[number, number]> = []
  let sample = 0
  let runIndex = -1
  for (let chunk = 0; chunk < chunkCount && sample < count; chunk++) {
    while (runIndex + 1 < runs.length && runs[runIndex + 1]!.firstChunk <= chunk + 1) runIndex++
    const run = runs[runIndex]
    if (!run) throw new Error("bad stsc")
    let offset = chunkOffsets[chunk]!
    for (let k = 0; k < run.perChunk && sample < count; k++, sample++) {
      ranges.push([offset, sizes[sample]!])
      offset += sizes[sample]!
    }
  }
  if (sample < count) throw new Error("samples beyond chunks")
  return ranges
}

class ProtoReader {
  private bytes: Uint8Array
  pos: number
  readonly end: number

  constructor(bytes: Uint8Array, start: number, end: number) {
    this.bytes = bytes
    this.pos = start
    this.end = end
  }

  get done(): boolean {
    return this.pos >= this.end
  }

  varint(): number {
    let result = 0
    let scale = 1
    for (;;) {
      if (this.pos >= this.end) throw new Error("truncated varint")
      const byte = this.bytes[this.pos++]!
      result += (byte & 0x7f) * scale
      if (byte < 0x80) return result
      scale *= 0x80
    }
  }

  skip(n: number): void {
    if (this.pos + n > this.end) throw new Error("truncated field")
    this.pos += n
  }

  /** Returns a sub-reader over a length-delimited payload. */
  sub(): ProtoReader {
    const len = this.varint()
    const start = this.pos
    this.skip(len)
    return new ProtoReader(this.bytes, start, start + len)
  }

  string(): string {
    const r = this.sub()
    return new TextDecoder().decode(this.bytes.subarray(r.pos, r.end))
  }

  skipField(wireType: number): void {
    if (wireType === 0) this.varint()
    else if (wireType === 1) this.skip(8)
    else if (wireType === 2) this.sub()
    else if (wireType === 5) this.skip(4)
    else throw new Error(`unsupported wire type ${wireType}`)
  }
}

function readWord(r: ProtoReader): TranscriptWord {
  let normalised = ""
  let display: string | undefined
  let startMs = 0
  let endMs = 0
  while (!r.done) {
    const key = r.varint()
    const field = Math.floor(key / 8)
    const wire = key & 7
    if (field === 1 && wire === 2) normalised = r.string()
    else if (field === 2 && wire === 2) display = r.string()
    else if (field === 3 && wire === 0) startMs = r.varint()
    else if (field === 4 && wire === 0) endMs = r.varint()
    else r.skipField(wire)
  }
  const raw = display ?? normalised
  return {
    text: raw.trim(),
    startSec: startMs / 1000,
    endSec: endMs / 1000,
    paragraphStart: raw.startsWith("\n"),
  }
}

function readMessage(r: ProtoReader, words: TranscriptWord[]): string | undefined {
  let language: string | undefined
  while (!r.done) {
    const key = r.varint()
    const field = Math.floor(key / 8)
    const wire = key & 7
    if (field === 1 && wire === 2) words.push(readWord(r.sub()))
    else if (field === 3 && wire === 2) language = r.string()
    else r.skipField(wire)
  }
  return language
}

function parse(buffer: ArrayBuffer): TakeTranscript | null {
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  const file: Box = { type: "", start: 0, end: buffer.byteLength }
  if (child(view, file, "ftyp") === undefined) return null
  const moov = must(child(view, file, "moov"))

  for (const trak of boxes(view, moov.start, moov.end)) {
    if (trak.type !== "trak") continue
    const mdia = must(child(view, trak, "mdia"))
    const stbl = must(child(view, must(child(view, mdia, "minf")), "stbl"))
    if (!isTranscriptTrack(view, stbl)) continue

    const words: TranscriptWord[] = []
    let language: string | undefined
    for (const [offset, size] of sampleRanges(view, stbl)) {
      if (offset + size > buffer.byteLength) throw new Error("truncated sample")
      let pos = offset
      while (pos < offset + size) {
        if (pos + 4 > offset + size) throw new Error("truncated length prefix")
        const len = view.getUint32(pos)
        if (pos + 4 + len > offset + size) throw new Error("truncated message")
        language = readMessage(new ProtoReader(bytes, pos + 4, pos + 4 + len), words) ?? language
        pos += 4 + len
      }
    }
    if (words.length === 0) return null
    words.sort((a, b) => a.startSec - b.startSec)
    return { words, ...(language ? { language } : {}), source: "google-recorder" }
  }
  return null
}

export function readRecorderTranscript(bytes: ArrayBuffer): TakeTranscript | null {
  try {
    return parse(bytes)
  } catch {
    return null
  }
}
