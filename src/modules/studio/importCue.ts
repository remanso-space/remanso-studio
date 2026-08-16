import { measureLufs } from "../../utils/loudness"
import type { MusicPick } from "./edl.types"
import { SESSION_SAMPLE_RATE } from "./edl.types"
import { takeExtensionFor } from "./importTake"
import { decodeTakeToMono } from "./mediaCodec"
import { writeCueFile } from "./opfsCues"

// A cue the author brings in: a stock-library download, a friend's track, a jingle they made.
// The containers are the same ones importTake accepts, since both end up in mediabunny.
//
// Unlike an Openverse pick there is no catalogue row to read a duration off, so the file is
// decoded before it is stored: a cue with no duration cannot be looped or trimmed to a slot.
// The decode pays for the loudness measurement at the same time.

export type CueProbe = (file: File) => Promise<{ durationSec: number; lufs: number | null } | null>

export type CueWrite = (cueId: string, file: File, extension: string) => Promise<string>

export type CueImportResult = { ok: true; pick: MusicPick } | { ok: false; error: string }

const decodeAndProbe: CueProbe = async (file) => {
  const decoded = await decodeTakeToMono(file, SESSION_SAMPLE_RATE)
  if (!decoded) return null
  // A container can report no duration; the samples are the ones the render indexes anyway.
  const durationSec =
    decoded.durationSec > 0 ? decoded.durationSec : decoded.samples.length / SESSION_SAMPLE_RATE
  return { durationSec, lufs: measureLufs(decoded.samples, SESSION_SAMPLE_RATE) }
}

/** The file name without its extension, which is the only title an upload comes with. */
export const cueTitleFor = (file: File): string => {
  const dot = file.name.lastIndexOf(".")
  const base = (dot > 0 ? file.name.slice(0, dot) : file.name).trim()
  return base || "imported cue"
}

export const importCue = async (
  file: File,
  cueId: string,
  probe: CueProbe = decodeAndProbe,
  write: CueWrite = writeCueFile,
): Promise<CueImportResult> => {
  const extension = takeExtensionFor(file)
  if (!extension) {
    return {
      ok: false,
      error: `“${file.name}” is not an audio file the studio can read. Try m4a, mp3, wav, ogg, flac or webm.`,
    }
  }
  if (file.size === 0) return { ok: false, error: `“${file.name}” is empty.` }

  const probed = await probe(file).catch(() => null)
  if (!probed || !Number.isFinite(probed.durationSec) || probed.durationSec <= 0) {
    return {
      ok: false,
      error: `“${file.name}” could not be decoded, so it has no length to place.`,
    }
  }

  let opfsPath: string
  try {
    opfsPath = await write(cueId, file, extension)
  } catch (err) {
    const reason = err instanceof Error ? err.message : "storage error"
    return { ok: false, error: `“${file.name}” could not be stored (${reason}).` }
  }

  return {
    ok: true,
    pick: {
      opfsPath,
      sourceDurationSec: probed.durationSec,
      lufs: probed.lufs,
      // `sourceUrl` is a local key, not a link: nothing outside this browser can resolve it,
      // and `creditsToPublish` keeps it out of the published record either way.
      credit: {
        title: cueTitleFor(file),
        creator: "you",
        license: "licensed",
        licenseUrl: "",
        sourceUrl: `cue:${cueId}`,
      },
    },
  }
}
