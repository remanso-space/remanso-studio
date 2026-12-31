import { describe, expect, it } from "vitest"
import { buildM4a, encodeSample } from "./recorderTranscript.fixture"
import { readRecorderTranscript } from "./recorderTranscript"

const first = encodeSample({
  language: "fr-FR",
  words: [
    { text: "bonjour", display: "\nBonjour", startMs: 900, endMs: 1920 },
    { text: "à", startMs: 2000, endMs: 2100 },
    { text: "tous", display: "tous.", startMs: 2100, endMs: 2500 },
  ],
})
const second = encodeSample({
  words: [
    { text: "l'objectif", display: "\nL'objectif ", startMs: 204150, endMs: 204800 },
    { text: "fin", startMs: 289000, endMs: 289410 },
  ],
})

describe("readRecorderTranscript", () => {
  it("reads words, paragraph starts and language from the mett track", () => {
    const t = readRecorderTranscript(buildM4a([first, second]))
    expect(t).toEqual({
      source: "google-recorder",
      language: "fr-FR",
      words: [
        { text: "Bonjour", startSec: 0.9, endSec: 1.92, paragraphStart: true },
        { text: "à", startSec: 2, endSec: 2.1, paragraphStart: false },
        { text: "tous.", startSec: 2.1, endSec: 2.5, paragraphStart: false },
        { text: "L'objectif", startSec: 204.15, endSec: 204.8, paragraphStart: true },
        { text: "fin", startSec: 289, endSec: 289.41, paragraphStart: false },
      ],
    })
  })

  it("sorts words by start across out-of-order samples", () => {
    const t = readRecorderTranscript(buildM4a([second, first]))
    expect(t?.words.map((w) => w.text)).toEqual(["Bonjour", "à", "tous.", "L'objectif", "fin"])
    expect(t?.language).toBe("fr-FR")
  })

  it("reads chunk offsets from co64", () => {
    const t = readRecorderTranscript(buildM4a([first, second], { co64: true }))
    expect(t?.words).toHaveLength(5)
  })

  it("reads the transcription mett track, not other mett tracks", () => {
    const decoy = [encodeSample({ words: [{ text: "decoy", startMs: 0, endMs: 10 }] })]
    const t = readRecorderTranscript(buildM4a([first, second], { decoy }))
    expect(t?.words.map((w) => w.text)).toEqual(["Bonjour", "à", "tous.", "L'objectif", "fin"])
  })

  it("returns null when only non-transcription mett tracks exist", () => {
    expect(readRecorderTranscript(buildM4a([], { withMett: false, decoy: [first] }))).toBeNull()
  })

  it("returns null without a mett track", () => {
    expect(readRecorderTranscript(buildM4a([first], { withMett: false }))).toBeNull()
  })

  it("returns null on a truncated sample", () => {
    expect(readRecorderTranscript(buildM4a([first, second], { truncateLast: 3 }))).toBeNull()
  })

  it("returns null on non-MP4 bytes", () => {
    expect(readRecorderTranscript(new TextEncoder().encode("RIFF....WAVEfmt ").buffer)).toBeNull()
    expect(readRecorderTranscript(new ArrayBuffer(0))).toBeNull()
  })

  it("returns null on an empty mett track", () => {
    expect(readRecorderTranscript(buildM4a([]))).toBeNull()
    expect(readRecorderTranscript(buildM4a([encodeSample({ words: [] })]))).toBeNull()
  })
})
