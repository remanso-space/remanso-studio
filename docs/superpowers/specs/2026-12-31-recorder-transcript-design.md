# Recorder transcript in derush — design

Import a Google Recorder `.m4a`, read the word-timed transcript Recorder embeds in it, and
derush by editing the text: click a word to seek, select words to cut, turn a selection into a
chapter.

## Why

Recording in `/studio` gives the derush pass landmarks: `F` marks, `R` retakes, and chapters
dropped with `C`. They do the job a clap does on set. A recording made in Google Recorder on a
phone arrives with none of them, and the author doesn't use claps. Recorder transcribes for
free, and reading what was said is how the author finds where to cut, where the breaks go and
where each heading starts. Today that transcript lives in another app, so the phone recording
is a disconnected path to an episode.

Success: import the Recorder file, read through the transcript in derush, cut false starts and
tangents by selecting words, drop chapters on spoken headings ("L'objectif final."), anchor
breaks to them, and publish, all without listening linearly to find each spot.

## Goals

- Importing a Recorder `.m4a` brings its transcript in with the take, with no extra file.
- A transcript panel in derush, kept in step with the waveform and playhead.
- Word-level editing: a selected run of words becomes a rejected range of the take.
- A selection becomes a chapter, titled with the selected text.

## Non-goals (this version)

- **Publishing the transcript.** The record's `transcript` field stays unwritten. The
  transcript is a working aid for now. Publishing it (projecting it through the edit list,
  segments per paragraph, correcting words before going public) is the next slice, once the
  author has used this on a real episode.
- **Correcting words.** Recorder's recognition errors ("Michael ballet" for Michael Ballé)
  stay as they are. They only need to be good enough to navigate by.
- **Filling the recording's `language` from the transcript.** Keep the language with the take
  (it's free), but don't publish it in this slice.
- **Transcribing in the studio** (Whisper or similar), and importing Recorder's `.txt` export.
  The `.txt` has no timestamps, and the `.m4a` already holds everything it does.
- Transcripts for takes recorded in the studio.

## Anti-goals

- The panel and the waveform disagree about what is kept. Struck-through words must always be
  exactly the audio the edit list removes, however it got removed.
- A transcript cut behaves differently from a waveform cut: a different undo step, different
  ripple, different storage. It has to be the same edit.
- A Recorder file that can't be parsed fails to import. It must import as a plain take.

## What Recorder puts in the file

Found by decoding one real export (`Lean et capitalisme .m4a`, 4 min 53 s, HE-AAC 48 kHz
stereo, Android 17). Google doesn't document this format, so treat it as observed, not
specified.

- The MP4 has a second track next to the audio: a timed-metadata track, sample entry `mett`.
  67 samples, timescale 90 000 (sample 0 at pts 81 000 = 0.9 s, which is when the first word
  starts).
- Each sample's payload is a **4-byte big-endian length followed by a protobuf message**:
  - field 1, repeated, length-delimited: **a word**
    - 1 (string): the word, normalised lowercase without punctuation (`capitalisme`)
    - 2 (string, optional): the word as displayed, with case and punctuation
      (`capitalisme.`). Absent when identical to field 1. **A leading `\n` marks the first
      word of a paragraph** (`"\nLine"`, `"\nL'objectif"`).
    - 3 (varint): start, **ms from the start of the recording**
    - 4 (varint): end, ms
    - 7 (message `{1: 0, 2: 0}`): unknown, maybe a speaker id. Ignore.
  - field 2 (fixed32): always 0 in the sample. Ignore.
  - field 3 (string): language tag, `fr-FR`.
- Sample result: 534 words, 11 paragraphs (the same paragraphs as Recorder's `.txt` export),
  last word ending at 289.41 s.
- **Paragraph breaks don't follow pauses**: most have a 0 ms gap before them. Use the `\n`
  marker. Don't infer paragraphs from silence.
- There's one 22.4 s silence after "L'objectif final.", the kind of spot this feature exists to
  find.

The decoding script used for this is `/tmp/align-scripts/decode.py` (scratch, not
committed). It's a useful reference for the field layout.

## Approaches considered

1. **Read the word track from the `.m4a` (chosen).** Word-level timestamps in take time,
   paragraph marks and language, all from the file the author already imports. Risk: an
   undocumented format that an app update may change. Mitigated by falling back to a plain
   take.
2. **Paste Recorder's `.txt` and pin each paragraph to the nearest pause.** Rejected: the
   export has no timestamps, and the real file shows paragraph breaks mostly fall where there
   is no pause, so the pins would land wrong.
3. **Transcribe in the browser with Whisper.** Rejected: a download of a few hundred MB,
   minutes of processing on a laptop for a long take, French quality no better than
   Recorder's, and it throws away a transcript the author already has.

For the panel itself, words drawn on the waveform were rejected (unreadable at 5 minutes and on
a phone), and so was a separate transcript-only screen (it loses the waveform the author uses
to judge pauses).

## Design

### Model

Words are stored on the take, in take seconds, like flags. They are immutable and
append-only, like the take itself:

```ts
interface TranscriptWord {
  text: string        // as displayed: field 2 if present, else field 1, with the leading \n stripped
  startSec: number    // field 3 / 1000
  endSec: number      // field 4 / 1000
  paragraphStart: boolean // field 2 began with \n
}

interface TakeTranscript {
  words: TranscriptWord[]   // sorted by startSec
  language?: string         // e.g. "fr-FR", as found
  source: "google-recorder"
}

interface Take {
  // …existing fields
  transcript?: TakeTranscript  // optional: takes recorded or imported before this read as none
}
```

The transcript is never edited. What is kept or cut is derived from the edit list
(`keptRangesForTake`), exactly as the waveform derives it. A word counts as cut when its
midpoint falls outside every kept, unmuted range of its take.

### Import

`importTake` (or a step right after it, before analysis) reads the file's MP4 boxes, finds a
track whose sample entry is `mett`, walks its sample table to get each sample's bytes, and
decodes the protobuf as above. Any failure (not MP4, no such track, malformed payload, zero
words) means no transcript and a normal take, with no error shown. Words whose end is past
the decoded take duration are clamped or dropped, since the duration comes from the sample
count (see `analyzeTakeFile`).

mediabunny (already used for decoding) may or may not expose a timed-metadata track's raw
samples. Check that first. If it doesn't, a small dedicated reader for
`moov/trak/mdia/minf/stbl` (`stsd`, `stts`, `stsc`, `stsz`, `stco`/`co64`) is enough, and is
easy to unit-test against a fixture. The protobuf decoder needs only varint, length-delimited
and fixed32, so it's a few dozen lines and needs no dependency.

### Panel

Under the waveform in `DerushPanel`, shown only when the selected take has a transcript:

```
 ▁▃▅▇▅▃▁▁▃▆▇▆▃▁   ▁▃▅▇▆▄▂▁▁▁▁▁▁▁▁▃▅▇▅▃   ← waveform, playhead
 ───────────────────────────────────────
 ¶ Line est capitalisme. Une des choses qui me rebute…
 ¶ Les ressources ~~qui nous? Qui nous~~ est disposer?…   ← cut words struck through
 ¶ L'objectif final.                                      ← chapter marker if one is here
   ⋯ 22 s ⋯                                               ← long gap between words
 ¶ Et c'est là où je me dis en terme de karma…
   [Cut]  [Chapter here]                                  ← shown for a word selection
```

- Paragraphs follow `paragraphStart`.
- The word under the playhead is highlighted while playing and scrubbing. The panel scrolls
  to follow playback, but not while the author is selecting.
- Clicking a word moves the playhead to its `startSec`.
- Cut words are struck through and dimmed. They stay readable and selectable, so a cut can
  be seen in context.
- An existing chapter shows a marker at the word it falls on.
- A long silence between consecutive words is shown inline with its length, so the author can
  see it while reading. **It is display only** (the author's choice): it has no action, and
  silences are still trimmed on the waveform or by pause removal, as today. The threshold is a
  builder call (≈ 2 s fits the sample, where the next-longest gaps are 2.1–2.5 s).

### Edits

Both go through the existing pure edits and history, so they're the same undo step and the same
ripple as their keyboard equivalents.

- **Cut**: a selection from word *a* to word *b* calls
  `rejectTakeRange(session, takeId, a.startSec, b.endSec)`. Rejecting a span that is already
  partly cut is fine (it's idempotent on the kept ranges).
- **Chapter here**: calls `addChapter` with `{ takeId, atTakeSec: a.startSec, title }`, where
  the title is the selected text trimmed (capped at a sensible length). The chapter list,
  breaks anchored to chapters, and the music slot panel already read chapters.

### Fix: breaks keep their chapter

A break's anchor is `{ kind: "chapter", chapterIndex }`, a position in `session.chapters`
(`edl.types.ts`, read in `musicSlots.ts`, set in `MusicSlotPanel.vue`). `addChapter` re-sorts
the list by `atTakeSec`, so a chapter added before an existing one silently moves every break
after it to the wrong chapter, and `removeChapter` shifts them the same way. This already
happens with `C`, but dropping headings out of order from the transcript would trigger it
constantly, so fixing it is part of this work: adding or removing a chapter keeps every break
on the chapter it was on. A break whose chapter is removed falls back to the behaviour an
unresolvable anchor already has (the slot doesn't render). Remapping indices inside the two
edits versus giving chapters a stable id is the builder's call.

Selection is a contiguous word range, made by native text selection (mouse drag, shift-click,
long-press on a phone) and snapped to whole words. It must work at phone width, since the
studio already meets the tap-target rules there (commit `10ac6df`).

## Constraints

- Everything runs in the browser, and the take stays in OPFS. No server and no upload until
  publish (unchanged).
- Flags, chapters and words all live in take seconds and project through the edit list. Keep
  that invariant: don't store timeline seconds for anything derived from the transcript.
- Existing takes and the session shape keep loading. `transcript` is optional.

## Left to the builder

- Whether mediabunny can read the `mett` samples, or a dedicated box reader is needed.
- Where the parser lives (`modules/studio/recorderTranscript.ts` seems natural) and the
  fixture: a trimmed real Recorder `.m4a`, or synthetic MP4 bytes built in the test, so as not
  to commit the author's voice.
- Panel component split, highlight and scroll mechanics, the long-gap threshold, and the
  chapter title length cap.
- Keyboard: whether `X` on a word selection cuts it, and `C` drops a chapter there,
  mirroring the waveform keys.
