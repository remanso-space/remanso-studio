import { describe, expect, it, vi } from "vitest"
import { render } from "vitest-browser-vue"

import { asPhoneColumn, overflowing, undersizedTargets } from "../../test/mobileLayout"
import PodcastCategoryPanel from "./PodcastCategoryPanel.vue"

vi.mock("../../modules/atproto/podcastCategory", async (original) => ({
  ...(await original<typeof import("../../modules/atproto/podcastCategory")>()),
  fetchPodcastCategory: async () => ({ ok: true, category: "Religion & Spirituality" }),
  savePodcastCategory: async () => ({ ok: true }),
}))

describe("PodcastCategoryPanel on a phone", () => {
  it("fits the column with a full-size target, even on the longest category", async () => {
    asPhoneColumn()
    const screen = render(PodcastCategoryPanel, { props: { did: "did:plc:me" } })
    await expect.element(screen.getByRole("combobox")).toHaveValue("Religion & Spirituality")

    const root = screen.container
    expect(overflowing(root)).toEqual([])
    expect(undersizedTargets(root)).toEqual([])
  })
})
