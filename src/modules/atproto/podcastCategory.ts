import { getActiveSession } from "vue-atproto-login"

// The category lives on `space.remanso.publication/self`, beside the feed titles remanso.space
// edits, and remanso-jetstream writes it into the recordings feed as `itunes:category`. The
// lexicon is in remanso-jetstream: lexicons/space/remanso/publication.json.

export const PUBLICATION_COLLECTION = "space.remanso.publication"

/** Apple Podcasts' top-level categories; the feed leaves out any other value. */
export const PODCAST_CATEGORIES = [
  "Arts",
  "Business",
  "Comedy",
  "Education",
  "Fiction",
  "Government",
  "Health & Fitness",
  "History",
  "Kids & Family",
  "Leisure",
  "Music",
  "News",
  "Religion & Spirituality",
  "Science",
  "Society & Culture",
  "Sports",
  "Technology",
  "True Crime",
  "TV & Film",
] as const

export type PodcastCategory = (typeof PODCAST_CATEGORIES)[number]

const isCategory = (value: unknown): value is PodcastCategory =>
  (PODCAST_CATEGORIES as readonly unknown[]).includes(value)

type Failure = { ok: false; reason: "no-session" | "request-failed" | "exception"; detail?: string }

export type FetchCategoryResult = { ok: true; category?: PodcastCategory } | Failure
export type SaveCategoryResult = { ok: true } | Failure

type Record = { [key: string]: unknown }

const describeFailure = async (res: Response): Promise<string> => {
  try {
    const body = (await res.json()) as { error?: string; message?: string }
    const parts = [body.error, body.message].filter(Boolean)
    return parts.length ? `${res.status} ${parts.join(": ")}` : `HTTP ${res.status}`
  } catch {
    return `HTTP ${res.status}`
  }
}

type Session = NonNullable<Awaited<ReturnType<typeof getActiveSession>>>

/** The whole record, `{}` when it was never written (the PDS answers 400 RecordNotFound). */
const readRecord = async (
  session: Session,
  did: string,
): Promise<{ ok: true; record: Record } | Failure> => {
  const params = new URLSearchParams({
    repo: did,
    collection: PUBLICATION_COLLECTION,
    rkey: "self",
  })
  const res = await session.fetchHandler(`/xrpc/com.atproto.repo.getRecord?${params}`)
  if (res.status === 400) return { ok: true, record: {} }
  if (!res.ok) return { ok: false, reason: "request-failed", detail: await describeFailure(res) }
  const { value } = (await res.json()) as { value?: unknown }
  return { ok: true, record: typeof value === "object" && value !== null ? (value as Record) : {} }
}

const recordingsOf = (record: Record): Record => {
  const feed = record.recordings
  return typeof feed === "object" && feed !== null ? (feed as Record) : {}
}

const exception = (error: unknown): Failure => ({
  ok: false,
  reason: "exception",
  detail: error instanceof Error ? error.message : String(error),
})

export const fetchPodcastCategory = async ({
  did,
}: {
  did: string
}): Promise<FetchCategoryResult> => {
  const session = await getActiveSession(did)
  if (!session) return { ok: false, reason: "no-session" }
  try {
    const read = await readRecord(session, did)
    if (!read.ok) return read
    const category = recordingsOf(read.record).category
    return { ok: true, category: isCategory(category) ? category : undefined }
  } catch (error) {
    return exception(error)
  }
}

/**
 * Rewrites the record with only the category changed, so the feed titles set in remanso.space
 * survive. No category removes the field, and the feed goes without one.
 */
export const savePodcastCategory = async ({
  did,
  category,
}: {
  did: string
  category?: PodcastCategory
}): Promise<SaveCategoryResult> => {
  const session = await getActiveSession(did)
  if (!session) return { ok: false, reason: "no-session" }
  try {
    const read = await readRecord(session, did)
    if (!read.ok) return read
    const { category: _previous, ...recordings } = recordingsOf(read.record)
    const nextRecordings = category ? { ...recordings, category } : recordings
    const { recordings: _old, ...rest } = read.record
    const record = {
      ...rest,
      ...(Object.keys(nextRecordings).length ? { recordings: nextRecordings } : {}),
      $type: PUBLICATION_COLLECTION,
      updatedAt: new Date().toISOString(),
    }
    const res = await session.fetchHandler("/xrpc/com.atproto.repo.putRecord", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo: did, collection: PUBLICATION_COLLECTION, rkey: "self", record }),
    })
    if (!res.ok) return { ok: false, reason: "request-failed", detail: await describeFailure(res) }
    return { ok: true }
  } catch (error) {
    return exception(error)
  }
}
