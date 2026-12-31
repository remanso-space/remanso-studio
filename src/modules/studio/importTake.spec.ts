import { describe, expect, it } from "vitest"

import type { TakeTranscript } from "./edl.types"
import {
  fitTranscriptToDuration,
  IMPORT_ACCEPT,
  readTranscriptOf,
  takeExtensionFor,
} from "./importTake"
import { buildM4a, encodeSample } from "./recorderTranscript.fixture"

// `importTake` writes to OPFS, which jsdom has no implementation of; it is verified in the
// app. What is testable is the part deciding whether a picked file is readable at all.

const fileOf = (name: string, type = ""): File => new File([new Uint8Array([1])], name, { type })

describe("takeExtensionFor", () => {
  it("takes a phone voice memo by its extension", () => {
    expect(takeExtensionFor(fileOf("Memo 3.m4a", "audio/mp4"))).toBe("m4a")
  })

  it("reads every container mediabunny is loaded with", () => {
    for (const ext of ["mp4", "mov", "mkv", "webm", "weba", "mp3", "wav", "ogg", "opus", "flac"]) {
      expect(takeExtensionFor(fileOf(`take.${ext}`))).toBe(ext)
    }
  })

  it("ignores the case of the extension", () => {
    expect(takeExtensionFor(fileOf("INTERVIEW.M4A"))).toBe("m4a")
  })

  it("falls back to the MIME type when the name lost its extension", () => {
    expect(takeExtensionFor(fileOf("recording", "audio/mpeg"))).toBe("mp3")
    expect(takeExtensionFor(fileOf("recording", "AUDIO/MP4"))).toBe("m4a")
  })

  it("refuses what no demuxer here can open", () => {
    expect(takeExtensionFor(fileOf("notes.pdf", "application/pdf"))).toBe(null)
    expect(takeExtensionFor(fileOf("track.aiff", "audio/aiff"))).toBe(null)
    expect(takeExtensionFor(fileOf("nameless"))).toBe(null)
  })

  it("offers m4a to the picker explicitly, since audio/* alone hides it on some", () => {
    expect(IMPORT_ACCEPT).toContain(".m4a")
    expect(IMPORT_ACCEPT).toContain("audio/*")
  })
})

describe("readTranscriptOf", () => {
  const recorderFile = () =>
    new Blob([
      buildM4a([
        encodeSample({
          words: [{ text: "bonjour", display: "\nBonjour", startMs: 900, endMs: 1920 }],
        }),
      ]),
    ])

  it("attaches the transcript a Recorder m4a carries", async () => {
    const transcript = await readTranscriptOf(recorderFile(), "m4a")
    expect(transcript?.words.map((w) => w.text)).toEqual(["Bonjour"])
    expect(transcript?.source).toBe("google-recorder")
  })

  it("returns null for files without the track or outside the MP4 family", async () => {
    expect(await readTranscriptOf(new Blob([new Uint8Array(64)]), "m4a")).toBeNull()
    expect(await readTranscriptOf(recorderFile(), "mp3")).toBeNull()
  })
})

describe("fitTranscriptToDuration", () => {
  const transcript: TakeTranscript = {
    source: "google-recorder",
    language: "fr-FR",
    words: [
      { text: "a", startSec: 1, endSec: 2, paragraphStart: true },
      { text: "b", startSec: 9, endSec: 11, paragraphStart: false },
      { text: "c", startSec: 12, endSec: 13, paragraphStart: false },
    ],
  }

  it("drops words starting past the take and clamps the one straddling its end", () => {
    const fitted = fitTranscriptToDuration(transcript, 10)!
    expect(fitted.words.map((w) => [w.text, w.endSec])).toEqual([
      ["a", 2],
      ["b", 10],
    ])
    expect(fitted.language).toBe("fr-FR")
  })

  it("keeps no transcript when no word is left", () => {
    expect(fitTranscriptToDuration(transcript, 0.5)).toBeUndefined()
  })
})
