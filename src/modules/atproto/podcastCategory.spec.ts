import { beforeEach, describe, expect, it, vi } from "vitest"

import { fetchPodcastCategory, savePodcastCategory } from "./podcastCategory"
import { getActiveSession } from "vue-atproto-login"

vi.mock("vue-atproto-login", () => ({
  getActiveSession: vi.fn(),
}))

const did = "did:plc:abc"
const okJson = (body: unknown) =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response
const notFound = () =>
  ({
    ok: false,
    status: 400,
    json: async () => ({ error: "RecordNotFound" }),
  }) as unknown as Response

const withSession = (...responses: Response[]) => {
  const fetchHandler = vi.fn()
  for (const response of responses) fetchHandler.mockResolvedValueOnce(response)
  vi.mocked(getActiveSession).mockResolvedValue({ fetchHandler } as never)
  return fetchHandler
}

const putBody = (fetchHandler: ReturnType<typeof vi.fn>) => {
  const [path, init] = fetchHandler.mock.calls[1]
  expect(path).toBe("/xrpc/com.atproto.repo.putRecord")
  return JSON.parse(init.body)
}

describe("podcastCategory", () => {
  beforeEach(() => {
    vi.mocked(getActiveSession).mockReset()
  })

  it("reads the recordings feed's category from the publication record", async () => {
    const fetchHandler = withSession(
      okJson({ value: { recordings: { title: "Conclusion ?", category: "Society & Culture" } } }),
    )

    expect(await fetchPodcastCategory({ did })).toEqual({ ok: true, category: "Society & Culture" })
    const [path] = fetchHandler.mock.calls[0]
    expect(path).toContain("/xrpc/com.atproto.repo.getRecord?")
    expect(path).toContain("collection=space.remanso.publication")
    expect(path).toContain("rkey=self")
  })

  it("has no category when the record was never written or names an unknown one", async () => {
    withSession(notFound())
    expect(await fetchPodcastCategory({ did })).toEqual({ ok: true, category: undefined })

    withSession(okJson({ value: { recordings: { category: "Philosophy" } } }))
    expect(await fetchPodcastCategory({ did })).toEqual({ ok: true, category: undefined })
  })

  it("saves the category without touching the feed titles", async () => {
    const fetchHandler = withSession(
      okJson({
        value: {
          $type: "space.remanso.publication",
          notes: { title: "Carnets" },
          recordings: { title: "Conclusion ?", description: "Parlons" },
          updatedAt: "2026-12-17T00:00:00.000Z",
        },
      }),
      okJson({}),
    )

    expect(await savePodcastCategory({ did, category: "Society & Culture" })).toEqual({ ok: true })
    const body = putBody(fetchHandler)
    expect(body).toMatchObject({ repo: did, collection: "space.remanso.publication", rkey: "self" })
    expect(body.record).toMatchObject({
      $type: "space.remanso.publication",
      notes: { title: "Carnets" },
      recordings: { title: "Conclusion ?", description: "Parlons", category: "Society & Culture" },
    })
    expect(body.record.updatedAt).not.toBe("2026-12-17T00:00:00.000Z")
  })

  it("creates the record when the author never wrote one", async () => {
    const fetchHandler = withSession(notFound(), okJson({}))

    expect(await savePodcastCategory({ did, category: "Technology" })).toEqual({ ok: true })
    expect(putBody(fetchHandler).record.recordings).toEqual({ category: "Technology" })
  })

  it("removes the category, and the feed with it when nothing else is set", async () => {
    const fetchHandler = withSession(
      okJson({ value: { notes: { title: "Carnets" }, recordings: { category: "Technology" } } }),
      okJson({}),
    )

    expect(await savePodcastCategory({ did })).toEqual({ ok: true })
    const { record } = putBody(fetchHandler)
    expect(record.recordings).toBeUndefined()
    expect(record.notes).toEqual({ title: "Carnets" })
  })

  it("reports the PDS's refusal", async () => {
    withSession(okJson({ value: {} }), {
      ok: false,
      status: 401,
      json: async () => ({ error: "InvalidToken", message: "expired" }),
    } as never)

    expect(await savePodcastCategory({ did, category: "Arts" })).toEqual({
      ok: false,
      reason: "request-failed",
      detail: "401 InvalidToken: expired",
    })
  })

  it("reports no-session when the OAuth session cannot be restored", async () => {
    vi.mocked(getActiveSession).mockResolvedValue(null)
    expect(await savePodcastCategory({ did, category: "Arts" })).toEqual({
      ok: false,
      reason: "no-session",
    })
  })
})
