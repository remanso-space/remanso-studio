import { describe, expect, it } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-vue"

import { keptRangesForTake } from "../../modules/studio/derush"
import { addTake, newSession } from "../../modules/studio/edl"
import type { Session, Take, TranscriptWord } from "../../modules/studio/edl.types"
import { asPhoneColumn, overflowing, undersizedTargets } from "../../test/mobileLayout"
import TranscriptPanel from "./TranscriptPanel.vue"

const word = (text: string, startSec: number, endSec: number, paragraphStart = false) => ({
  text,
  startSec,
  endSec,
  paragraphStart,
})

const words: TranscriptWord[] = [
  word("Line", 0.9, 1.92, true),
  word("est", 1.92, 2.3),
  word("vraiment", 2.3, 2.9),
  word("là", 2.9, 3.4),
  word("L'objectif", 25.6, 26.2, true),
  word("final", 26.2, 26.8),
]

const take: Take = {
  id: "t1",
  opfsPath: "takes/t1.m4a",
  durationSec: 30,
  peaksPath: "",
  flags: [],
  label: "t1",
  transcript: { words, language: "fr-FR", source: "google-recorder" },
}

const session = (): Session => addTake(newSession("s", "Episode"), take, "c1")

const mountPanel = (s: Session = session(), playheadSec = 0) => {
  asPhoneColumn()
  return render(TranscriptPanel, { props: { session: s, take, playheadSec } })
}

const wordEl = (i: number) => document.querySelector<HTMLElement>(`[data-word="${i}"]`)!

/** What a drag or a long-press leaves behind: a native selection across whole words. */
const selectWords = (first: number, last: number) => {
  const range = document.createRange()
  range.setStart(wordEl(first).firstChild!, 0)
  range.setEnd(wordEl(last).firstChild!, wordEl(last).textContent!.length)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

const lastEdit = (r: ReturnType<typeof mountPanel>) => r.emitted<[Session]>("edit")!.at(-1)![0]

describe("TranscriptPanel", () => {
  it("seeks to a word's start when it is clicked", async () => {
    const r = mountPanel()
    await page.getByText("L'objectif").click()
    expect(r.emitted<[number]>("seek")!.at(-1)).toEqual([25.6])
  })

  it("highlights the word under the playhead", async () => {
    mountPanel(session(), 2.5)
    await expect.element(page.getByText("vraiment")).toHaveClass(/current/)
  })

  it("cuts a selection in one edit that strikes exactly those words", async () => {
    const r = mountPanel()
    selectWords(1, 2)
    await page.getByRole("button", { name: /Cut/ }).click()

    expect(r.emitted("edit")).toHaveLength(1)
    const edited = lastEdit(r)
    expect(keptRangesForTake(edited, "t1").map((k) => [k.inSec, k.outSec])).toEqual([
      [0, 1.92],
      [2.9, 30],
    ])

    await r.rerender({ session: edited })
    expect(wordEl(1).classList.contains("cut")).toBe(true)
    expect(wordEl(2).classList.contains("cut")).toBe(true)
    expect(wordEl(0).classList.contains("cut")).toBe(false)
    expect(wordEl(3).classList.contains("cut")).toBe(false)

    // Undo hands the previous session back; the words read as kept again.
    await r.rerender({ session: session() })
    expect(wordEl(1).classList.contains("cut")).toBe(false)
  })

  it("opens a titled chapter at the first selected word", async () => {
    const r = mountPanel()
    selectWords(4, 5)
    await page.getByRole("button", { name: /Chapter here/ }).click()

    const chapters = lastEdit(r).chapters
    expect(chapters).toHaveLength(1)
    expect(chapters[0]).toMatchObject({ takeId: "t1", atTakeSec: 25.6, title: "L'objectif final" })
    expect(chapters[0].id).toBeTruthy()

    await r.rerender({ session: lastEdit(r) })
    await expect.element(page.getByText("§1 L'objectif final")).toBeVisible()
  })

  it("cuts on X while the transcript has focus", async () => {
    const r = mountPanel()
    document.querySelector<HTMLElement>('[data-test="transcript"]')!.focus()
    selectWords(0, 0)
    await expect.element(page.getByRole("button", { name: /Cut/ })).toBeVisible()
    await userEvent.keyboard("x")
    expect(r.emitted("edit")).toHaveLength(1)
  })

  it("shows a long silence inline, with no action on it", async () => {
    mountPanel()
    const gap = page.getByText("⋯ 22 s ⋯")
    await expect.element(gap).toBeVisible()
    expect(gap.element().querySelector("button")).toBeNull()
    expect(gap.element().closest("button")).toBeNull()
  })

  it("fits a phone, with thumb-sized selection buttons", async () => {
    mountPanel()
    selectWords(0, 3)
    await expect.element(page.getByRole("button", { name: /Cut/ })).toBeVisible()
    const panel = document.querySelector(".transcript")!
    expect(overflowing(panel)).toEqual([])
    expect(undersizedTargets(panel)).toEqual([])
  })

  describe("following playback", () => {
    const long: TranscriptWord[] = Array.from({ length: 600 }, (_, i) =>
      word(`mot${i}`, i * 0.5, i * 0.5 + 0.45, i % 40 === 0),
    )
    const longTake: Take = {
      ...take,
      durationSec: 400,
      transcript: { ...take.transcript!, words: long },
    }
    const mountLong = (playheadSec: number) => {
      asPhoneColumn()
      return render(TranscriptPanel, {
        props: {
          session: addTake(newSession("s", "e"), longTake, "c1"),
          take: longTake,
          playheadSec,
        },
      })
    }
    const pageEl = () => document.querySelector<HTMLElement>('[data-test="transcript"]')!
    const inView = (i: number) => {
      const box = wordEl(i).getBoundingClientRect()
      const pageBox = pageEl().getBoundingClientRect()
      return box.top >= pageBox.top && box.bottom <= pageBox.bottom
    }

    it("scrolls the playing word into view", async () => {
      const r = mountLong(0)
      await r.rerender({ playheadSec: 250 })
      await expect.poll(() => inView(500)).toBe(true)
    })

    it("stops following once the author scrolls by hand, until asked again", async () => {
      const r = mountLong(0)
      pageEl().dispatchEvent(new WheelEvent("wheel", { deltaY: 40 }))
      await r.rerender({ playheadSec: 250 })
      await expect.element(page.getByRole("button", { name: "Follow playback" })).toBeVisible()
      expect(pageEl().scrollTop).toBe(0)

      await page.getByRole("button", { name: "Follow playback" }).click()
      await expect.poll(() => inView(500)).toBe(true)
    })

    it("holds still while words are selected", async () => {
      const r = mountLong(0)
      selectWords(2, 3)
      await expect.element(page.getByRole("button", { name: /Cut/ })).toBeVisible()
      await r.rerender({ playheadSec: 250 })
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(pageEl().scrollTop).toBe(0)
    })
  })
})
