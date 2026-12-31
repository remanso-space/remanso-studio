<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue"

import type { TakeAnalysis } from "../../modules/studio/analyzeTake"
import { DEFAULT_DUCK } from "../../modules/studio/duck"
import { speechDurationSec } from "../../modules/studio/edl"
import type {
  MusicCredit,
  MusicSlot,
  Session,
  SlotAnchor,
  SlotKind,
} from "../../modules/studio/edl.types"
import { importCue } from "../../modules/studio/importCue"
import { IMPORT_ACCEPT } from "../../modules/studio/importTake"
import { bitrateFor, contentTier, minutesAtTier } from "../../modules/studio/mediaCodec"
import {
  addSlot,
  applySpeechBreaks,
  clipsForSlot,
  effectiveLengthSec,
  fillSlot,
  newSlot,
  programmeDurationSec,
  removeSlot,
  resolveAnchorSec,
  updateSlot,
} from "../../modules/studio/musicSlots"
import {
  fetchToOpfs,
  PRESET_QUERIES,
  searchMusic,
  type MusicResult,
} from "../../modules/studio/openverse"
import { snapPoints } from "../../modules/studio/snap"
import { formatDuration } from "../../utils/formatDuration"

// The panel never edits clips: every control writes one field on one slot, and the cue track
// is projected from those slots.
//
// The picker previews straight from the provider's CDN and writes to OPFS only once a result
// is picked, so browsing costs nothing but the search request.

const props = defineProps<{
  session: Session
  analyses: Record<string, TakeAnalysis>
}>()

const emit = defineEmits<{ edit: [session: Session] }>()

let counter = 0
const nextId = () => `slot-${Date.now()}-${(counter += 1)}`
const nextCueId = () => `cue-${Date.now()}-${(counter += 1)}`

/** What the licence reads as under a slot. An imported file's terms are the author's own. */
const licenseLabel = (credit: MusicCredit): string =>
  ({ cc0: "CC0", by: "CC BY", licensed: "your own licence" })[credit.license]

// Real-break silences included, so the bitrate/minutes budget is honest.
const programmeSec = computed(() => programmeDurationSec(applySpeechBreaks(props.session)))
const slots = computed(() => props.session.musicSlots)

/** Where a slot may be anchored: the start, the snap targets derush found, the speech end. */
const places = computed(() => {
  const opts: { value: string; label: string; anchor: SlotAnchor }[] = [
    { value: "abs:0", label: "start · 0:00", anchor: { kind: "absolute", atSec: 0 } },
  ]
  for (const p of snapPoints(props.session, props.analyses)) {
    if (p.atSec <= 0) continue
    opts.push({
      value: `abs:${p.atSec}`,
      label: `${p.kind} · ${formatDuration(p.atSec) ?? "0:00"}`,
      anchor: { kind: "absolute", atSec: p.atSec },
    })
  }
  props.session.chapters.forEach((chapter, index) => {
    opts.push({
      value: `chapter:${chapter.id}`,
      label: `chapter ${index + 1}${chapter.title ? ` · ${chapter.title}` : ""}`,
      anchor: { kind: "chapter", chapterId: chapter.id },
    })
  })
  opts.push({ value: "speech-end", label: "after the last word", anchor: { kind: "speech-end" } })
  return opts
})

const anchorValue = (slot: MusicSlot): string => {
  if (slot.anchor.kind === "absolute") return `abs:${slot.anchor.atSec}`
  if (slot.anchor.kind === "chapter") return `chapter:${slot.anchor.chapterId}`
  return "speech-end"
}

const setAnchor = (slot: MusicSlot, value: string) => {
  const anchor = places.value.find((p) => p.value === value)?.anchor
  if (anchor) emit("edit", updateSlot(props.session, slot.id, { anchor }))
}

const setLength = (slot: MusicSlot, value: string) => {
  const lengthSec = Math.max(1, Math.min(600, Number(value) || 0))
  emit("edit", updateSlot(props.session, slot.id, { lengthSec }))
}

/**
 * With the track measured, the gain reads as a distance under the voice and the same number
 * means the same thing on the next track. Without it there is nothing to measure against, so
 * the control stays a raw offset over its old wider range and says so.
 */
const matched = (slot: MusicSlot): boolean =>
  !!slot.pick && slot.pick.lufs !== null && slot.pick.lufs !== undefined

const gainRange = (slot: MusicSlot) =>
  matched(slot) ? { min: -24, max: -6 } : { min: -40, max: 6 }

const loudnessLabel = (slot: MusicSlot): string => {
  const lufs = slot.pick?.lufs
  return lufs === null || lufs === undefined
    ? "unmatched · raw dB"
    : `${lufs.toFixed(1)} LUFS · matched`
}

const setGain = (slot: MusicSlot, value: string) =>
  emit("edit", updateSlot(props.session, slot.id, { gainDb: Number(value) }))

/** One depth for every ducked cue: two beds under the same voice should drop together. */
const duckDepthDb = computed(() => props.session.chain.duckDepthDb ?? DEFAULT_DUCK.depthDb)

const setDuckDepth = (value: string) => {
  const parsed = Number(value)
  const depth = Number.isFinite(parsed) ? parsed : DEFAULT_DUCK.depthDb
  emit("edit", {
    ...props.session,
    chain: { ...props.session.chain, duckDepthDb: Math.max(-24, Math.min(-3, depth)) },
  })
}

const toggleDuck = (slot: MusicSlot) =>
  emit("edit", updateSlot(props.session, slot.id, { duck: !slot.duck }))

const togglePause = (slot: MusicSlot) =>
  emit("edit", updateSlot(props.session, slot.id, { pauseSpeech: !slot.pauseSpeech }))

const add = (kind: SlotKind) => {
  const slot = newSlot(kind, nextId(), props.session)
  emit("edit", addSlot(props.session, slot))
  openPicker(slot.id)
}

const remove = (slotId: string) => {
  if (pickerFor.value === slotId) pickerFor.value = null
  emit("edit", removeSlot(props.session, slotId))
}

/** "nowhere" is a real state worth showing. */
const slotWhere = (slot: MusicSlot): string => {
  const atSec = resolveAnchorSec(props.session, slot)
  if (atSec === null) return "its chapter was edited out"
  // A real break is a pause: the recording stops here and resumes after the music plays out.
  if (slot.kind === "break" && slot.pauseSpeech) {
    const from = formatDuration(atSec) ?? "0:00"
    const to = formatDuration(atSec + slot.lengthSec) ?? "0:00"
    return `pauses at ${from} · ${slot.lengthSec}s · resumes ${to}`
  }
  const parts = clipsForSlot(props.session, slot)
  const looped = parts.length > 1 ? ` · looped ×${parts.length}` : ""
  const lengthSec = Math.round(effectiveLengthSec(props.session, slot))
  if (slot.kind === "ambient") {
    return `under the whole programme · ${formatDuration(lengthSec) ?? "0:00"}${looped}`
  }
  return `${formatDuration(atSec) ?? "0:00"} · ${lengthSec}s${looped}`
}

const pickerFor = ref<string | null>(null)
const query = ref("")
const results = ref<MusicResult[]>([])
const searching = ref(false)
const searchError = ref<string | null>(null)
const fetchingId = ref<string | null>(null)
const previewId = ref<string | null>(null)
let preview: HTMLAudioElement | null = null

const openPicker = (slotId: string) => {
  pickerFor.value = pickerFor.value === slotId ? null : slotId
  searchError.value = null
}

const stopPreview = () => {
  preview?.pause()
  preview = null
  previewId.value = null
}

// The only control that stops a preview is the button on its own row, so the preview must not
// outlive that row: closing the picker or searching again unmounts it.
watch([pickerFor, results], stopPreview)

const togglePreview = (result: MusicResult) => {
  if (previewId.value === result.id) {
    stopPreview()
    return
  }
  stopPreview()
  const el = new Audio(result.audioUrl)
  el.volume = 0.7
  el.onended = () => stopPreview()
  el.onerror = () => stopPreview()
  preview = el
  previewId.value = result.id
  void el.play().catch(() => stopPreview())
}

onBeforeUnmount(stopPreview)

const runSearch = async (text: string) => {
  query.value = text
  if (!text.trim()) return
  searching.value = true
  searchError.value = null
  const outcome = await searchMusic(text)
  searching.value = false
  if (!outcome.ok) {
    results.value = []
    searchError.value = outcome.error
    return
  }
  results.value = outcome.results
  if (outcome.results.length === 0) searchError.value = "Nothing openly licensed matched that."
}

const pick = async (slotId: string, result: MusicResult) => {
  stopPreview()
  fetchingId.value = result.id
  const picked = await fetchToOpfs(result)
  fetchingId.value = null
  if (!picked) {
    searchError.value = "That track could not be downloaded."
    return
  }
  emit("edit", fillSlot(props.session, slotId, picked))
  pickerFor.value = null
}

const importing = ref(false)

/**
 * The picker only lists openly licensed audio. A subscription library, a commissioned jingle
 * or a track of the author's own arrives this way instead — decoded and measured like a pick,
 * but credited to nobody, since only the author knows what its licence says.
 */
const upload = async (slotId: string, event: Event) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  // Cleared so picking the same file twice in a row still fires a change.
  input.value = ""
  if (!file) return

  stopPreview()
  searchError.value = null
  importing.value = true
  const outcome = await importCue(file, nextCueId())
  importing.value = false

  if (!outcome.ok) {
    searchError.value = outcome.error
    return
  }
  emit("edit", fillSlot(props.session, slotId, outcome.pick))
  pickerFor.value = null
}

// What the music costs the encode, and how many minutes that leaves under the 50 MB ceiling.
const tier = computed(() => contentTier(props.session))
const kbps = computed(() => Math.round(bitrateFor(programmeSec.value, tier.value) / 1000))
const minutesBudget = computed(() => minutesAtTier(tier.value))
const tierLabel = computed(
  () =>
    ({ speech: "speech only", "occasional-cue": "occasional cue", "music-heavy": "music-heavy" })[
      tier.value
    ],
)

const hasSpeech = computed(() => speechDurationSec(props.session) > 0)
// Two beds would only fight each other under the same speech.
const hasBed = computed(() => slots.value.some((s) => s.kind === "ambient"))
</script>

<template>
  <div class="slots">
    <div class="head">
      <p class="hw-label">§ — music</p>
      <p class="tier mono" role="status">
        {{ tierLabel }} · {{ kbps }} kbps · ~{{ minutesBudget }} min budget
      </p>
      <label class="lbl mono">
        duck depth
        <input
          class="num"
          type="number"
          min="-24"
          max="-3"
          data-test="duck-depth"
          title="How far a ducked cue drops while you speak. Shallower keeps the music company under the voice."
          :value="duckDepthDb"
          @change="setDuckDepth(($event.target as HTMLInputElement).value)"
        />
      </label>
    </div>

    <div class="add">
      <button class="btn" data-test="add-intro" :disabled="!hasSpeech" @click="add('intro')">
        Add intro
      </button>
      <button class="btn" data-test="add-break" :disabled="!hasSpeech" @click="add('break')">
        Add break
      </button>
      <button class="btn" data-test="add-outro" :disabled="!hasSpeech" @click="add('outro')">
        Add outro
      </button>
      <button
        class="btn"
        data-test="add-ambient"
        :disabled="!hasSpeech || hasBed"
        title="A bed running from the start to the end of the programme"
        @click="add('ambient')"
      >
        Add ambient
      </button>
    </div>

    <ul v-if="slots.length" class="list">
      <li v-for="slot in slots" :key="slot.id" class="slot">
        <div class="row">
          <span class="kind mono">{{ slot.kind }}</span>

          <!-- A bed has nowhere else to go and no length of its own: it runs start to end. -->
          <template v-if="slot.kind !== 'ambient'">
            <select
              class="picker"
              :value="anchorValue(slot)"
              aria-label="Anchor"
              @change="setAnchor(slot, ($event.target as HTMLSelectElement).value)"
            >
              <option v-for="p in places" :key="p.value" :value="p.value">{{ p.label }}</option>
            </select>

            <label class="lbl mono">
              length
              <input
                class="num"
                type="number"
                min="1"
                max="600"
                :value="slot.lengthSec"
                :data-test="`length-${slot.id}`"
                @change="setLength(slot, ($event.target as HTMLInputElement).value)"
              />
            </label>
          </template>
          <span v-else class="lbl mono">start to end</span>

          <label class="lbl mono">
            {{ matched(slot) ? "under voice" : "gain" }}
            <input
              class="num"
              type="number"
              :min="gainRange(slot).min"
              :max="gainRange(slot).max"
              :value="slot.gainDb"
              :data-test="`gain-${slot.id}`"
              :title="
                matched(slot)
                  ? 'How far under the voice this sits, in LU. The same number lands in the same place on every track.'
                  : 'A raw offset: this track has no measured loudness to match against.'
              "
              @change="setGain(slot, ($event.target as HTMLInputElement).value)"
            />
          </label>

          <button class="btn tiny" @click="toggleDuck(slot)">
            {{ slot.duck ? "Duck on" : "Duck off" }}
          </button>
          <button
            v-if="slot.kind === 'break'"
            class="btn tiny"
            :class="{ on: slot.pauseSpeech }"
            :data-test="`pause-${slot.id}`"
            title="Pause the recording under this break instead of playing over the next phrase"
            @click="togglePause(slot)"
          >
            {{ slot.pauseSpeech ? "Pause on" : "Pause off" }}
          </button>
          <button class="btn tiny danger" @click="remove(slot.id)">Remove</button>
        </div>

        <div class="row sub">
          <span class="meta mono">{{ slotWhere(slot) }}</span>
          <template v-if="slot.pick">
            <span class="track">{{ slot.pick.credit.title }}</span>
            <span class="meta mono">
              {{ slot.pick.credit.creator }} ·
              <a
                v-if="slot.pick.credit.licenseUrl"
                :href="slot.pick.credit.licenseUrl"
                target="_blank"
                rel="noopener"
              >
                {{ licenseLabel(slot.pick.credit) }}
              </a>
              <template v-else>{{ licenseLabel(slot.pick.credit) }}</template>
            </span>
            <span
              class="meta mono loudness"
              :class="{ unmatched: !matched(slot) }"
              :data-test="`loudness-${slot.id}`"
            >
              {{ loudnessLabel(slot) }}
            </span>
            <button class="btn tiny" @click="openPicker(slot.id)">Replace</button>
          </template>
          <button
            v-else
            class="btn tiny"
            :data-test="`find-${slot.id}`"
            @click="openPicker(slot.id)"
          >
            Find music
          </button>
        </div>

        <div v-if="pickerFor === slot.id" class="finder">
          <div class="chips">
            <button v-for="q in PRESET_QUERIES" :key="q" class="chip mono" @click="runSearch(q)">
              {{ q }}
            </button>
          </div>
          <div class="search">
            <input
              v-model="query"
              class="text"
              type="search"
              placeholder="Search openly licensed audio"
              @keyup.enter="runSearch(query)"
            />
            <button
              class="search-btn"
              :disabled="searching"
              :aria-label="searching ? 'Searching' : 'Search'"
              @click="runSearch(query)"
            >
              {{ searching ? "Searching…" : "Search" }}
            </button>
          </div>

          <!-- A file the author already has the rights to, from a stock library or their own
               work, bypasses the openly licensed catalogue entirely. -->
          <label class="btn tiny upload">
            {{ importing ? "Reading…" : "Use a file of your own" }}
            <input
              class="file"
              type="file"
              :accept="IMPORT_ACCEPT"
              :disabled="importing"
              :data-test="`upload-${slot.id}`"
              @change="upload(slot.id, $event)"
            />
          </label>

          <p v-if="searchError" class="error">{{ searchError }}</p>

          <ul v-if="results.length" class="results">
            <li v-for="r in results" :key="r.id" class="result">
              <button class="btn tiny" @click="togglePreview(r)">
                {{ previewId === r.id ? "Stop ▪" : "Hear ▸" }}
              </button>
              <span class="track">{{ r.title }}</span>
              <span class="meta mono">
                {{ r.creator }} · {{ formatDuration(r.durationSec) ?? "0:00" }} ·
                {{ licenseLabel(r.credit) }}
              </span>
              <button class="btn tiny" :disabled="!!fetchingId" @click="pick(slot.id, r)">
                {{ fetchingId === r.id ? "Fetching…" : "Use" }}
              </button>
            </li>
          </ul>
        </div>
      </li>
    </ul>
    <p v-else class="empty mono">
      No music yet — an intro opens over the first words, a break lands on a chapter, an outro plays
      out after the last one, an ambient bed runs under all of it.
    </p>
  </div>
</template>

<style scoped>
.slots {
  border: 1px solid var(--hw-rule);
  border-radius: 6px;
  padding: 1.25rem;
  margin: 0 0 2rem;
  background: var(--hw-surface);
}
.mono {
  font-family: var(--hw-mono);
}
.head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 1rem;
  margin-bottom: 0.75rem;
}
.head p {
  margin: 0;
}
.tier {
  font-size: 0.8rem;
  color: var(--hw-ink-faint);
}
.add {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin-bottom: 0.75rem;
}
.list {
  list-style: none;
  padding: 0;
  margin: 0;
}
.slot {
  padding: 0.5rem 0;
  border-bottom: 1px solid var(--hw-rule);
}
.row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.row.sub {
  margin-top: 0.35rem;
}
.kind {
  font-size: 0.8rem;
  color: var(--hw-pink-deep);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.lbl {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.75rem;
  color: var(--hw-ink-faint);
}
.picker,
.num,
.text {
  padding: 0.3rem 0.45rem;
  border: 1px solid var(--hw-rule);
  border-radius: 4px;
  background: var(--hw-surface);
  font-family: var(--hw-mono);
  font-size: 0.8rem;
  color: var(--hw-ink);
}
.num {
  width: 4.5rem;
}
.text {
  flex: 1;
  min-width: 12rem;
}
.btn {
  padding: 0.35rem 0.7rem;
  font-family: var(--hw-mono);
  font-size: 0.8rem;
  cursor: pointer;
  border: 1px solid var(--hw-rule);
  background: transparent;
  color: var(--hw-ink-soft);
  border-radius: 4px;
}
.btn:hover:not(:disabled) {
  color: var(--hw-pink-deep);
  border-color: var(--hw-pink);
}
.btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.btn.tiny {
  padding: 0.2rem 0.45rem;
  font-size: 0.7rem;
}
.btn.on {
  color: var(--hw-surface);
  background: var(--hw-pink);
  border-color: var(--hw-pink);
}
.btn.danger:hover:not(:disabled) {
  color: #c0392b;
  border-color: #c0392b;
}
.track {
  font-size: 0.85rem;
  color: var(--hw-ink);
}
.meta {
  font-size: 0.75rem;
  color: var(--hw-ink-faint);
}
.meta a {
  color: inherit;
}
/* The matched reading is the normal case, so only the fallback is marked. */
.loudness.unmatched {
  font-style: italic;
  opacity: 0.75;
}
.finder {
  margin: 0.6rem 0 0.2rem;
  padding: 0.6rem;
  border: 1px dashed var(--hw-rule);
  border-radius: 4px;
}
.chips {
  display: flex;
  gap: 0.35rem;
  flex-wrap: wrap;
  margin-bottom: 0.5rem;
}
.chip {
  padding: 0.2rem 0.5rem;
  font-size: 0.7rem;
  cursor: pointer;
  border: 1px solid var(--hw-rule);
  border-radius: 999px;
  background: transparent;
  color: var(--hw-ink-soft);
}
.chip:hover {
  color: var(--hw-pink-deep);
  border-color: var(--hw-pink);
}
.search {
  display: flex;
  align-items: stretch;
  border: 1px solid var(--hw-rule);
  border-radius: 4px;
  overflow: hidden;
  background: var(--hw-surface);
}
.search:focus-within {
  border-color: var(--hw-pink);
}
.search .text {
  flex: 1;
  min-width: 10rem;
  border: none;
  border-radius: 0;
  background: transparent;
}
.search .text:focus {
  outline: none;
}
.search-btn {
  border: none;
  border-left: 1px solid var(--hw-rule);
  background: transparent;
  padding: 0 0.9rem;
  font-family: var(--hw-mono);
  font-size: 0.8rem;
  white-space: nowrap;
  color: var(--hw-pink-deep);
  cursor: pointer;
}
.search-btn:hover:not(:disabled) {
  background: var(--hw-pink);
  color: var(--hw-surface);
}
.search-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
/* The input stays in the layer under the label: hidden with `display: none` it would drop out
   of the tab order and the control would be mouse-only. */
.upload {
  position: relative;
  overflow: hidden;
  margin-top: 0.5rem;
}
.upload:focus-within {
  color: var(--hw-pink-deep);
  border-color: var(--hw-pink);
}
.file {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}
.results {
  list-style: none;
  padding: 0;
  margin: 0.5rem 0 0;
}
/* A nowrap row pushes "Use" past the right edge of a phone, where no thumb can reach it. */
.result {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding: 0.25rem 0;
}
.result .track {
  flex: 1 1 8rem;
  min-width: 0;
}
.empty {
  font-size: 0.8rem;
  color: var(--hw-ink-faint);
  margin: 0.5rem 0 0;
}
.error {
  color: #c0392b;
  font-size: 0.85rem;
  margin: 0.5rem 0 0;
}

/* Desktop sizes land between 28 and 40 px, under the 44 px Apple's HIG and WCAG 2.2 both
   call a reliable touch target. Only the box grows; text stays the size it was. */
@media (max-width: 640px) {
  .slots {
    padding: 1rem;
  }
  /* Side by side, the label loses the race for room and breaks as "§ —" / "MUSIC". */
  .head {
    display: block;
  }
  .head .tier {
    margin-top: 0.15rem;
  }
  .head .lbl {
    margin-top: 0.4rem;
  }
  .btn,
  .chip,
  .picker,
  .num,
  .text,
  .search-btn {
    min-height: 44px;
  }
  .btn,
  .chip,
  .search-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .btn.tiny {
    padding: 0.2rem 0.6rem;
  }
  /* The 44 px belongs to the input, not to the "length"/"gain" text sharing its label. */
  .lbl {
    align-items: center;
  }
}
</style>
