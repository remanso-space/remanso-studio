import { describe, expect, it } from "vitest"

import { addTake, newSession } from "./edl"
import { keptRangesForTake, rejectTakeRange } from "./derush"
import type { Take, TranscriptWord } from "./edl.types"
import {
  cutFlags,
  groupParagraphs,
  longGaps,
  selectionRange,
  selectionTitle,
  wordIndexAt,
  wordIndexFrom,
} from "./transcriptView"

const w = (text: string, startSec: number, endSec: number, paragraphStart = false) => ({
  text,
  startSec,
  endSec,
  paragraphStart,
})

const words: TranscriptWord[] = [
  w("Line", 0.9, 1.92, true),
  w("est", 1.92, 2.3),
  w("là", 2.3, 2.8),
  w("L'objectif", 25, 25.6, true),
  w("final", 25.6, 26),
]

const take: Take = {
  id: "t1",
  opfsPath: "takes/t1.m4a",
  durationSec: 30,
  peaksPath: "",
  flags: [],
  label: "t1",
}

describe("groupParagraphs", () => {
  it("starts a paragraph at each marked word, and at the first word regardless", () => {
    expect(groupParagraphs(words).map((p) => p.indices)).toEqual([
      [0, 1, 2],
      [3, 4],
    ])
    expect(groupParagraphs([w("a", 0, 1), w("b", 1, 2)]).map((p) => p.indices)).toEqual([[0, 1]])
    expect(groupParagraphs([])).toEqual([])
  })
})

describe("cutFlags", () => {
  it("marks words whose midpoint left every kept range", () => {
    const s = addTake(newSession("s", "e"), take, "c1")
    expect(cutFlags(words, keptRangesForTake(s, "t1"))).toEqual([false, false, false, false, false])

    const cut = rejectTakeRange(s, "t1", 1.92, 2.8)
    expect(cutFlags(words, keptRangesForTake(cut, "t1"))).toEqual([false, true, true, false, false])
  })

  it("treats a muted range as cut", () => {
    const kept = [{ clipId: "c1", inSec: 0, outSec: 30, muted: true }]
    expect(cutFlags(words, kept).every(Boolean)).toBe(true)
  })
})

describe("wordIndexAt", () => {
  it("finds the word under the playhead, and nothing in a pause", () => {
    expect(wordIndexAt(words, 0)).toBe(-1)
    expect(wordIndexAt(words, 0.9)).toBe(0)
    expect(wordIndexAt(words, 1.92)).toBe(1)
    expect(wordIndexAt(words, 10)).toBe(-1)
    expect(wordIndexAt(words, 25.7)).toBe(4)
    expect(wordIndexAt(words, 26)).toBe(-1)
    expect(wordIndexAt([], 1)).toBe(-1)
  })
})

describe("longGaps", () => {
  it("lists silences longer than the threshold with their length", () => {
    const gaps = longGaps(words)
    expect(gaps).toHaveLength(1)
    expect(gaps[0].afterIndex).toBe(2)
    expect(gaps[0].lengthSec).toBeCloseTo(22.2, 6)
    expect(longGaps(words, 30)).toEqual([])
  })
})

describe("selection", () => {
  it("maps a word selection, in either direction, to take seconds", () => {
    expect(selectionRange(words, 1, 2)).toEqual({ fromSec: 1.92, toSec: 2.8 })
    expect(selectionRange(words, 2, 1)).toEqual({ fromSec: 1.92, toSec: 2.8 })
  })

  it("titles a chapter with the selected words, capped", () => {
    expect(selectionTitle(words, 3, 4)).toBe("L'objectif final")
    const long = Array.from({ length: 40 }, (_, i) => w("mot", i, i + 1))
    const title = selectionTitle(long, 0, 39)
    expect(title.length).toBeLessThanOrEqual(80)
    expect(title.endsWith("…")).toBe(true)
  })

  it("places a chapter heading at the word it was dropped on", () => {
    expect(wordIndexFrom(words, 25)).toBe(3)
    expect(wordIndexFrom(words, 1.92)).toBe(1)
    expect(wordIndexFrom(words, 99)).toBe(-1)
  })
})
