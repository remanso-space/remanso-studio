import { describe, expect, it, vi } from "vitest"

import { cueTitleFor, importCue, type CueProbe, type CueWrite } from "./importCue"

// The real probe decodes with mediabunny and the real write goes to OPFS, neither of which
// jsdom has; both are injected here so the decisions around them stay testable.

const fileOf = (name: string, type = "audio/mpeg", bytes = 1): File =>
  new File([new Uint8Array(bytes)], name, { type })

const probeOk: CueProbe = async () => ({ durationSec: 42, lufs: -14.5 })
const writeOk: CueWrite = async (id, _file, extension) => `cues/${id}.${extension}`

describe("cueTitleFor", () => {
  it("drops the extension", () => {
    expect(cueTitleFor(fileOf("Warm Drone 02.mp3"))).toBe("Warm Drone 02")
  })

  it("keeps a name that has none", () => {
    expect(cueTitleFor(fileOf("drone", "audio/mpeg"))).toBe("drone")
  })

  it("falls back when the name is nothing but an extension", () => {
    expect(cueTitleFor(fileOf(".mp3"))).toBe(".mp3")
    expect(cueTitleFor(fileOf("  .mp3"))).toBe("imported cue")
  })
})

describe("importCue", () => {
  it("stores the file and credits it to nobody", async () => {
    const outcome = await importCue(fileOf("Bed.mp3"), "cue-1", probeOk, writeOk)

    expect(outcome).toEqual({
      ok: true,
      pick: {
        opfsPath: "cues/cue-1.mp3",
        sourceDurationSec: 42,
        lufs: -14.5,
        credit: {
          title: "Bed",
          creator: "you",
          license: "licensed",
          licenseUrl: "",
          sourceUrl: "cue:cue-1",
        },
      },
    })
  })

  it("keeps the pick when the loudness could not be measured", async () => {
    const probe: CueProbe = async () => ({ durationSec: 10, lufs: null })
    const outcome = await importCue(fileOf("Bed.wav", "audio/wav"), "cue-2", probe, writeOk)

    expect(outcome.ok && outcome.pick.lufs).toBe(null)
  })

  it("refuses a container no demuxer here can open, without decoding it", async () => {
    const probe = vi.fn(probeOk)
    const outcome = await importCue(fileOf("notes.pdf", "application/pdf"), "cue-3", probe, writeOk)

    expect(outcome).toEqual({ ok: false, error: expect.stringContaining("not an audio file") })
    expect(probe).not.toHaveBeenCalled()
  })

  it("refuses an empty file", async () => {
    const outcome = await importCue(fileOf("Bed.mp3", "audio/mpeg", 0), "cue-4", probeOk, writeOk)

    expect(outcome).toEqual({ ok: false, error: expect.stringContaining("is empty") })
  })

  // Without a length there is nothing to trim or loop against, so the slot stays empty
  // rather than holding a cue that cannot be placed.
  it("refuses a file that will not decode, and does not store it", async () => {
    const write = vi.fn(writeOk)
    const outcome = await importCue(fileOf("Bed.mp3"), "cue-5", async () => null, write)

    expect(outcome).toEqual({ ok: false, error: expect.stringContaining("could not be decoded") })
    expect(write).not.toHaveBeenCalled()
  })

  it("refuses a file the decoder reports as zero-length", async () => {
    const outcome = await importCue(
      fileOf("Bed.mp3"),
      "cue-6",
      async () => ({ durationSec: 0, lufs: -14 }),
      writeOk,
    )

    expect(outcome.ok).toBe(false)
  })

  it("reports a decode that threw as a failed import", async () => {
    const outcome = await importCue(
      fileOf("Bed.mp3"),
      "cue-7",
      async () => {
        throw new Error("mediabunny exploded")
      },
      writeOk,
    )

    expect(outcome.ok).toBe(false)
  })

  it("reports a storage failure with its reason", async () => {
    const outcome = await importCue(fileOf("Bed.mp3"), "cue-8", probeOk, async () => {
      throw new Error("quota exceeded")
    })

    expect(outcome).toEqual({ ok: false, error: expect.stringContaining("quota exceeded") })
  })
})
