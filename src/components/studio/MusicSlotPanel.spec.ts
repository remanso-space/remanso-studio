import { mount } from "@vue/test-utils"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { TakeAnalysis } from "../../modules/studio/analyzeTake"
import { addChapter, addTake, newSession } from "../../modules/studio/edl"
import type { MusicPick, Session, Take } from "../../modules/studio/edl.types"
import { addSlot, fillSlot, newSlot } from "../../modules/studio/musicSlots"
import MusicSlotPanel from "./MusicSlotPanel.vue"

const searchMusic = vi.fn()
const fetchToOpfs = vi.fn()
const importCue = vi.fn()

vi.mock("../../modules/studio/openverse", () => ({
  PRESET_QUERIES: ["calm ambient pad", "warm drone"],
  searchMusic: (...args: unknown[]) => searchMusic(...args),
  fetchToOpfs: (...args: unknown[]) => fetchToOpfs(...args),
}))

vi.mock("../../modules/studio/importCue", () => ({
  importCue: (...args: unknown[]) => importCue(...args),
}))

const take: Take = {
  id: "t1",
  opfsPath: "takes/t1.weba",
  durationSec: 30,
  peaksPath: "peaks/t1.peaks",
  flags: [{ atTakeSec: 4, kind: "mark" }],
  label: "t1",
}

const analysis: TakeAnalysis = {
  peaks: { binsPerSec: 100, bins: new Uint8Array(3000) },
  silences: [],
  cuts: [],
  onsets: [0, 5, 12],
  lufs: -18,
}

const result = {
  id: "abc",
  title: "Pad",
  creator: "someone",
  durationSec: 30,
  filetype: "mp3",
  audioUrl: "https://cdn.freesound.org/previews/1/1.mp3",
  credit: {
    title: "Pad",
    creator: "someone",
    license: "by" as const,
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    sourceUrl: "https://freesound.org/1",
  },
}

const otherResult = { ...result, id: "def", title: "Drone", audioUrl: "https://cdn/2.mp3" }

const pick: MusicPick = {
  opfsPath: "cues/abc.mp3",
  sourceDurationSec: 30,
  credit: result.credit,
}

// jsdom's HTMLMediaElement.play() throws "Not implemented", so the preview element is faked
// to the surface the panel uses.
class FakeAudio {
  static made: FakeAudio[] = []
  paused = true
  volume = 1
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  src: string
  constructor(src: string) {
    this.src = src
    FakeAudio.made.push(this)
  }
  play() {
    this.paused = false
    return Promise.resolve()
  }
  pause() {
    this.paused = true
  }
}

const playing = () => FakeAudio.made.filter((a) => !a.paused)

beforeEach(() => {
  FakeAudio.made = []
  vi.clearAllMocks()
  vi.stubGlobal("Audio", FakeAudio)
})

const session = (): Session => addTake(newSession("s", "Episode"), take, "c1")

const mountPanel = (s: Session = session()) =>
  mount(MusicSlotPanel, { props: { session: s, analyses: { t1: analysis } } })

const lastEdit = (w: ReturnType<typeof mountPanel>): Session => {
  const edits = w.emitted("edit") as Session[][]
  return edits[edits.length - 1][0]
}

/** jsdom will not let a test assign `files`, so the list is defined onto the element. */
const pickFile = async (w: ReturnType<typeof mountPanel>, slotId: string, file: File) => {
  const field = w.find(`[data-test="upload-${slotId}"]`)
  Object.defineProperty(field.element, "files", { value: [file], configurable: true })
  await field.trigger("change")
  await w.vm.$nextTick()
}

describe("MusicSlotPanel", () => {
  it("adds a slot of each kind with its own defaults", async () => {
    const w = mountPanel()
    await w.find('[data-test="add-intro"]').trigger("click")
    const intro = lastEdit(w).musicSlots[0]
    expect(intro.kind).toBe("intro")
    expect(intro.duck).toBe(false)
    expect(intro.pick).toBeNull()

    const w2 = mountPanel()
    await w2.find('[data-test="add-break"]').trigger("click")
    expect(lastEdit(w2).musicSlots[0].duck).toBe(true)
  })

  it("will not offer a slot before there is anything to put music under", () => {
    const w = mountPanel(newSession("s", "Episode"))
    expect(w.find('[data-test="add-intro"]').attributes("disabled")).toBeDefined()
  })

  it("searches on a preset chip and fills the slot with what was picked", async () => {
    searchMusic.mockResolvedValue({ ok: true, results: [result] })
    fetchToOpfs.mockResolvedValue(pick)

    const slot = newSlot("intro", "m1")
    const w = mountPanel(addSlot(session(), slot))

    await w.find(`[data-test="find-${slot.id}"]`).trigger("click")
    await w.find(".chip").trigger("click")
    await w.vm.$nextTick()

    expect(searchMusic).toHaveBeenCalledWith("calm ambient pad")
    expect(w.findAll(".result").length).toBe(1)

    const use = w.findAll(".result button").at(-1)!
    await use.trigger("click")
    await w.vm.$nextTick()

    expect(fetchToOpfs).toHaveBeenCalledWith(result)
    expect(lastEdit(w).musicSlots[0].pick).toEqual(pick)
  })

  it("says so when the search is rate limited rather than showing nothing", async () => {
    searchMusic.mockResolvedValue({
      ok: false,
      error: "Too many searches — try again in a minute.",
    })

    const slot = newSlot("intro", "m1")
    const w = mountPanel(addSlot(session(), slot))
    await w.find(`[data-test="find-${slot.id}"]`).trigger("click")
    await w.find(".chip").trigger("click")
    await w.vm.$nextTick()

    expect(w.find(".error").text()).toContain("minute")
  })

  it("fills a slot from a file of the author's own, bypassing the search", async () => {
    const uploaded: MusicPick = {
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
    }
    importCue.mockResolvedValue({ ok: true, pick: uploaded })

    const slot = newSlot("ambient", "m1")
    const w = mountPanel(addSlot(session(), slot))
    await w.find(`[data-test="find-${slot.id}"]`).trigger("click")
    const file = new File([new Uint8Array([1])], "Bed.mp3", { type: "audio/mpeg" })
    await pickFile(w, slot.id, file)

    expect(importCue).toHaveBeenCalledWith(file, expect.stringContaining("cue-"))
    expect(fetchToOpfs).not.toHaveBeenCalled()
    expect(lastEdit(w).musicSlots[0].pick).toEqual(uploaded)
  })

  it("credits an imported cue to nobody and links no licence it cannot know", async () => {
    const slot = newSlot("ambient", "m1")
    const filled = fillSlot(addSlot(session(), slot), slot.id, {
      ...pick,
      credit: {
        title: "Bed",
        creator: "you",
        license: "licensed",
        licenseUrl: "",
        sourceUrl: "cue:cue-1",
      },
    })
    const w = mountPanel(filled)

    expect(w.text()).toContain("your own licence")
    expect(w.find(".meta a").exists()).toBe(false)
  })

  it("says why an imported file was refused instead of leaving the slot silently empty", async () => {
    importCue.mockResolvedValue({ ok: false, error: "“notes.pdf” is not an audio file." })

    const slot = newSlot("intro", "m1")
    const w = mountPanel(addSlot(session(), slot))
    await w.find(`[data-test="find-${slot.id}"]`).trigger("click")
    await pickFile(w, slot.id, new File([new Uint8Array([1])], "notes.pdf"))

    expect(w.find(".error").text()).toContain("not an audio file")
    expect(w.emitted("edit")).toBeUndefined()
  })

  it("shows the credit of a filled slot with a link to its licence", () => {
    const slot = newSlot("intro", "m1")
    const filled = fillSlot(addSlot(session(), slot), slot.id, pick)
    const w = mountPanel(filled)

    expect(w.text()).toContain("Pad")
    expect(w.text()).toContain("CC BY")
    expect(w.find(".meta a").attributes("href")).toBe(result.credit.licenseUrl)
  })

  it("offers the start, a speech onset, a chapter and the speech end as anchors", () => {
    const slot = newSlot("intro", "m1")
    const withChapter = addChapter(addSlot(session(), slot), {
      id: "ch12",
      takeId: "t1",
      atTakeSec: 12,
      title: "Two",
    })
    const options = mountPanel(withChapter)
      .findAll("option")
      .map((o) => o.text())

    expect(options[0]).toContain("start")
    expect(options.some((o) => o.includes("onset"))).toBe(true)
    expect(options.some((o) => o.includes("chapter 1"))).toBe(true)
    expect(options.at(-1)).toContain("after the last word")
  })

  it("changes a slot's length through the one write path", async () => {
    const slot = newSlot("intro", "m1")
    const w = mountPanel(addSlot(session(), slot))
    const input = w.find(`[data-test="length-${slot.id}"]`)
    await input.setValue("14")

    expect(lastEdit(w).musicSlots[0].lengthSec).toBe(14)
  })

  it("says a slot lands nowhere when its chapter was edited out", () => {
    const slot = newSlot("break", "m1")
    const filled = fillSlot(addSlot(session(), slot), slot.id, pick)
    expect(mountPanel(filled).text()).toContain("its chapter was edited out")
  })

  it("surfaces the bitrate tier the music puts the encode in", () => {
    expect(mountPanel().find(".tier").text()).toContain("speech only")

    // An 8 s intro over a 30 s take covers more than a quarter of it.
    const slot = newSlot("intro", "m1")
    const filled = fillSlot(addSlot(session(), slot), slot.id, pick)
    expect(mountPanel(filled).find(".tier").text()).toContain("music-heavy")
  })

  // A preview outliving the button that stops it leaves a track playing with no way out.
  describe("preview", () => {
    const previewing = async (results = [result]) => {
      searchMusic.mockResolvedValue({ ok: true, results })
      const slot = newSlot("break", "m1")
      const w = mountPanel(addSlot(session(), slot))
      await w.find(`[data-test="find-${slot.id}"]`).trigger("click")
      await w.find(".chip").trigger("click")
      await w.vm.$nextTick()
      await w.findAll(".result button")[0].trigger("click")
      expect(playing().length).toBe(1)
      return { w, slot }
    }

    it("stops when the picker is closed again", async () => {
      const { w, slot } = await previewing()
      await w.find(`[data-test="find-${slot.id}"]`).trigger("click")
      expect(playing()).toEqual([])
    })

    it("stops when a new search replaces the results", async () => {
      const { w } = await previewing()
      searchMusic.mockResolvedValue({ ok: true, results: [otherResult] })
      await w.findAll(".chip")[1].trigger("click")
      await w.vm.$nextTick()
      expect(playing()).toEqual([])
    })

    it("stops when the slot it belongs to is removed", async () => {
      const { w } = await previewing()
      await w.find(".btn.danger").trigger("click")
      expect(playing()).toEqual([])
    })

    it("stops when a track is picked", async () => {
      fetchToOpfs.mockResolvedValue(pick)
      const { w } = await previewing()
      await w.findAll(".result button").at(-1)!.trigger("click")
      await w.vm.$nextTick()
      expect(playing()).toEqual([])
    })

    it("leaves only the newest preview playing when another is started", async () => {
      const { w } = await previewing([result, otherResult])
      await w.findAll(".result")[1].findAll("button")[0].trigger("click")
      await w.vm.$nextTick()
      expect(playing().length).toBe(1)
      expect(playing()[0].src).toBe(otherResult.audioUrl)
    })
  })

  it("removes a slot", async () => {
    const slot = newSlot("intro", "m1")
    const w = mountPanel(addSlot(session(), slot))
    await w.find(".btn.danger").trigger("click")

    expect(lastEdit(w).musicSlots).toEqual([])
  })

  // Whether the fader is a distance under the voice or a bare offset changes what the number
  // means, so the panel has to say which one the user is looking at.
  describe("the music loudness readout", () => {
    const withPick = (p: MusicPick) => {
      const slot = newSlot("ambient", "m1")
      return mountPanel(fillSlot(addSlot(session(), slot), slot.id, p))
    }

    it("reads the fader as a distance under the voice on a measured track", () => {
      const w = withPick({ ...pick, lufs: -24.3 })

      expect(w.find('[data-test="loudness-m1"]').text()).toBe("-24.3 LUFS · matched")
      expect(w.find('[data-test="gain-m1"]').attributes("min")).toBe("-24")
      expect(w.text()).toContain("under voice")
    })

    it("says so and keeps the wider raw range when the track has no measurement", () => {
      const w = withPick({ ...pick, lufs: null })

      expect(w.find('[data-test="loudness-m1"]').text()).toBe("unmatched · raw dB")
      expect(w.find('[data-test="gain-m1"]').attributes("min")).toBe("-40")
    })

    it("treats a pick stored before the measurement as unmatched", () => {
      const w = withPick(pick)

      expect(w.find('[data-test="loudness-m1"]').text()).toBe("unmatched · raw dB")
    })
  })

  it("writes the duck depth onto the chain, where every cue reads it", async () => {
    const w = mountPanel(addSlot(session(), newSlot("ambient", "m1")))
    await w.find('[data-test="duck-depth"]').setValue("-6")

    expect(lastEdit(w).chain.duckDepthDb).toBe(-6)
  })
})
