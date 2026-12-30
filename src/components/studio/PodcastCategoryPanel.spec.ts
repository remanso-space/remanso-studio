import { flushPromises, mount } from "@vue/test-utils"
import { beforeEach, describe, expect, it, vi } from "vitest"

import PodcastCategoryPanel from "./PodcastCategoryPanel.vue"

const fetchPodcastCategory = vi.fn()
const savePodcastCategory = vi.fn()

vi.mock("../../modules/atproto/podcastCategory", async (original) => ({
  ...(await original<typeof import("../../modules/atproto/podcastCategory")>()),
  fetchPodcastCategory: (...args: unknown[]) => fetchPodcastCategory(...args),
  savePodcastCategory: (...args: unknown[]) => savePodcastCategory(...args),
}))

const subject = async () => {
  const wrapper = mount(PodcastCategoryPanel, { props: { did: "did:plc:me" } })
  await flushPromises()
  return wrapper
}

describe("PodcastCategoryPanel", () => {
  beforeEach(() => {
    fetchPodcastCategory.mockReset()
    savePodcastCategory.mockReset()
  })

  it("shows the category already on the publication record", async () => {
    fetchPodcastCategory.mockResolvedValue({ ok: true, category: "Society & Culture" })
    const wrapper = await subject()

    expect(fetchPodcastCategory).toHaveBeenCalledWith({ did: "did:plc:me" })
    expect(wrapper.find<HTMLSelectElement>("select").element.value).toBe("Society & Culture")
  })

  it("saves a picked category straight away", async () => {
    fetchPodcastCategory.mockResolvedValue({ ok: true })
    savePodcastCategory.mockResolvedValue({ ok: true })
    const wrapper = await subject()

    await wrapper.find("select").setValue("Technology")
    await flushPromises()

    expect(savePodcastCategory).toHaveBeenCalledWith({ did: "did:plc:me", category: "Technology" })
    expect(wrapper.find('[role="status"]').text()).toContain("Saved")
  })

  it("clears the category when None is picked", async () => {
    fetchPodcastCategory.mockResolvedValue({ ok: true, category: "Arts" })
    savePodcastCategory.mockResolvedValue({ ok: true })
    const wrapper = await subject()

    await wrapper.find("select").setValue("")
    await flushPromises()

    expect(savePodcastCategory).toHaveBeenCalledWith({ did: "did:plc:me", category: undefined })
  })

  it("says why a save failed", async () => {
    fetchPodcastCategory.mockResolvedValue({ ok: true })
    savePodcastCategory.mockResolvedValue({
      ok: false,
      reason: "request-failed",
      detail: "401 InvalidToken",
    })
    const wrapper = await subject()

    await wrapper.find("select").setValue("Arts")
    await flushPromises()

    expect(wrapper.find('[role="alert"]').text()).toBe(
      "Couldn't save the category: 401 InvalidToken",
    )
  })
})
