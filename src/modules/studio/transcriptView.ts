import type { KeptClipRange } from "./derush"
import type { TranscriptWord } from "./edl.types"

export const LONG_GAP_SEC = 2
export const CHAPTER_TITLE_MAX = 80

export interface TranscriptParagraph {
  /** Index of each word in the transcript's flat word list, so selections stay flat too. */
  indices: number[]
}

export const groupParagraphs = (words: TranscriptWord[]): TranscriptParagraph[] => {
  const paragraphs: TranscriptParagraph[] = []
  words.forEach((word, index) => {
    const current = paragraphs.at(-1)
    if (!current || word.paragraphStart) paragraphs.push({ indices: [index] })
    else current.indices.push(index)
  })
  return paragraphs
}

/** A word is cut when its midpoint falls outside every kept, unmuted range of its take. */
export const cutFlags = (words: TranscriptWord[], kept: KeptClipRange[]): boolean[] => {
  const live = kept.filter((r) => !r.muted)
  return words.map((w) => {
    const mid = (w.startSec + w.endSec) / 2
    return !live.some((r) => mid >= r.inSec && mid < r.outSec)
  })
}

/** The word being spoken at `sec`, or -1 between words. Words are sorted by start. */
export const wordIndexAt = (words: TranscriptWord[], sec: number): number => {
  let lo = 0
  let hi = words.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (words[mid].startSec <= sec) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  if (found < 0 || sec >= words[found].endSec) return -1
  return found
}

export interface TranscriptGap {
  /** The gap sits between this word and the next. */
  afterIndex: number
  lengthSec: number
}

export const longGaps = (words: TranscriptWord[], thresholdSec = LONG_GAP_SEC): TranscriptGap[] => {
  const gaps: TranscriptGap[] = []
  for (let i = 0; i < words.length - 1; i += 1) {
    const lengthSec = words[i + 1].startSec - words[i].endSec
    if (lengthSec > thresholdSec) gaps.push({ afterIndex: i, lengthSec })
  }
  return gaps
}

const ordered = (a: number, b: number): [number, number] => (a <= b ? [a, b] : [b, a])

export const selectionRange = (
  words: TranscriptWord[],
  a: number,
  b: number,
): { fromSec: number; toSec: number } => {
  const [first, last] = ordered(a, b)
  return { fromSec: words[first].startSec, toSec: words[last].endSec }
}

export const selectionTitle = (
  words: TranscriptWord[],
  a: number,
  b: number,
  max = CHAPTER_TITLE_MAX,
): string => {
  const [first, last] = ordered(a, b)
  const text = words
    .slice(first, last + 1)
    .map((w) => w.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
  if (text.length <= max) return text
  return `${text.slice(0, max - 1).trimEnd()}…`
}

/** The first word at or after a chapter mark, where its heading is drawn. -1 past the end. */
export const wordIndexFrom = (words: TranscriptWord[], atTakeSec: number): number =>
  words.findIndex((w) => w.endSec > atTakeSec)
