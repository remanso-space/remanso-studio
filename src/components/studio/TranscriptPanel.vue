<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue"

import { newChapterId } from "../../modules/studio/chapterId"
import { keptRangesForTake, rejectTakeRange } from "../../modules/studio/derush"
import { addChapter } from "../../modules/studio/edl"
import type { Session, Take } from "../../modules/studio/edl.types"
import {
  cutFlags,
  groupParagraphs,
  longGaps,
  selectionRange,
  selectionTitle,
  wordIndexAt,
  wordIndexFrom,
} from "../../modules/studio/transcriptView"
import { formatDuration } from "../../utils/formatDuration"

// Edits leave as `edit`, like the other derush controls, so they share one undo history and
// the waveform shows the same cuts as the words.

const props = defineProps<{
  session: Session
  take: Take
  playheadSec: number
}>()

const emit = defineEmits<{
  edit: [session: Session]
  seek: [sec: number]
}>()

const root = ref<HTMLElement | null>(null)

const words = computed(() => props.take.transcript?.words ?? [])
const paragraphs = computed(() => groupParagraphs(words.value))
const cut = computed(() => cutFlags(words.value, keptRangesForTake(props.session, props.take.id)))
const currentIndex = computed(() => wordIndexAt(words.value, props.playheadSec))

const gapAfter = computed(() => {
  const map = new Map<number, number>()
  for (const gap of longGaps(words.value)) map.set(gap.afterIndex, gap.lengthSec)
  return map
})

const chapterAt = computed(() => {
  const map = new Map<number, string>()
  props.session.chapters.forEach((chapter, i) => {
    if (chapter.takeId !== props.take.id) return
    const index = wordIndexFrom(words.value, chapter.atTakeSec)
    if (index < 0 || map.has(index)) return
    map.set(index, chapter.title ? `§${i + 1} ${chapter.title}` : `§${i + 1}`)
  })
  return map
})

/** First and last selected word, in transcript order. Null when nothing is selected. */
const picked = ref<[number, number] | null>(null)

const wordIndexOf = (node: Node | null): number | null => {
  const el = node instanceof Element ? node : node?.parentElement
  const word = el?.closest<HTMLElement>("[data-word]")
  if (!word || !root.value?.contains(word)) return null
  return Number(word.dataset.word)
}

/**
 * Driven by the native selection, so long-press handles work on a phone. A selection that
 * starts or ends between words still picks the words it touches.
 */
const readSelection = () => {
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !root.value) {
    picked.value = null
    return
  }
  const range = selection.getRangeAt(0)
  if (!root.value.contains(range.commonAncestorContainer)) {
    picked.value = null
    return
  }
  const inRange = [...root.value.querySelectorAll<HTMLElement>("[data-word]")].filter((el) =>
    selection.containsNode(el, true),
  )
  const anchor = wordIndexOf(selection.anchorNode)
  const focus = wordIndexOf(selection.focusNode)
  const indices = inRange.map((el) => Number(el.dataset.word))
  if (anchor !== null) indices.push(anchor)
  if (focus !== null) indices.push(focus)
  picked.value = indices.length ? [Math.min(...indices), Math.max(...indices)] : null
}

const isPicked = (index: number) =>
  picked.value !== null && index >= picked.value[0] && index <= picked.value[1]

const clearSelection = () => {
  document.getSelection()?.removeAllRanges()
  picked.value = null
}

const pickedLabel = computed(() => {
  if (!picked.value) return ""
  const { fromSec, toSec } = selectionRange(words.value, ...picked.value)
  return `${formatDuration(fromSec) ?? "0:00"} → ${formatDuration(toSec) ?? "0:00"}`
})

const cutPicked = () => {
  if (!picked.value) return
  const { fromSec, toSec } = selectionRange(words.value, ...picked.value)
  emit("edit", rejectTakeRange(props.session, props.take.id, fromSec, toSec))
  clearSelection()
}

const chapterHere = () => {
  if (!picked.value) return
  const [first, last] = picked.value
  const title = selectionTitle(words.value, first, last)
  emit(
    "edit",
    addChapter(props.session, {
      id: newChapterId(),
      takeId: props.take.id,
      atTakeSec: words.value[first].startSec,
      ...(title ? { title } : {}),
    }),
  )
  clearSelection()
}

/**
 * Keeps the playing word in view. Scrolling by hand turns this off until Follow playback is
 * pressed or a word is clicked. A selection pauses it without turning it off.
 */
const following = ref(true)

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

const keepInView = (index: number) => {
  const page = root.value
  const el = page?.querySelector<HTMLElement>(`[data-word="${index}"]`)
  if (!page || !el) return
  const pageBox = page.getBoundingClientRect()
  const box = el.getBoundingClientRect()
  // Scroll only when the word nears an edge, so the text does not move under the reader's eye.
  const margin = pageBox.height * 0.2
  if (box.top >= pageBox.top + margin && box.bottom <= pageBox.bottom - margin) return
  const top = page.scrollTop + (box.top - pageBox.top) - pageBox.height / 3
  page.scrollTo({ top: Math.max(0, top), behavior: reducedMotion() ? "auto" : "smooth" })
}

watch(currentIndex, async (index) => {
  if (index < 0 || !following.value || picked.value) return
  await nextTick()
  keepInView(index)
})

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"])

const detach = () => (following.value = false)

const follow = () => {
  following.value = true
  if (currentIndex.value >= 0) keepInView(currentIndex.value)
}

const onWordClick = (index: number) => {
  const selection = document.getSelection()
  if (selection && !selection.isCollapsed) return
  following.value = true
  emit("seek", words.value[index].startSec)
}

// Scoped to the panel. Elsewhere, the window-level derush keys still own X and C.
const onKeydown = (event: KeyboardEvent) => {
  if (SCROLL_KEYS.has(event.key) && event.target === root.value) detach()
  if (!picked.value || event.metaKey || event.ctrlKey || event.altKey) return
  const key = event.key.toLowerCase()
  if (key === "x") cutPicked()
  else if (key === "c") chapterHere()
  else if (key === "escape") clearSelection()
  else return
  event.preventDefault()
  event.stopPropagation()
}

onMounted(() => document.addEventListener("selectionchange", readSelection))
onBeforeUnmount(() => document.removeEventListener("selectionchange", readSelection))

defineExpose({ readSelection })
</script>

<template>
  <section class="transcript" aria-label="Transcript">
    <div class="head">
      <p class="hw-label">§ — transcript</p>
      <p class="hint mono">tap a word to hear it · select words to cut them or open a chapter</p>
      <button
        v-if="!following"
        class="btn tiny"
        data-test="follow"
        title="Scroll with the playing word again"
        @click="follow"
      >
        Follow playback
      </button>
    </div>

    <div
      ref="root"
      class="page"
      tabindex="0"
      data-test="transcript"
      :lang="take.transcript?.language"
      @keydown="onKeydown"
      @wheel.passive="detach"
      @touchmove.passive="detach"
    >
      <p v-for="(paragraph, p) in paragraphs" :key="p" class="para">
        <template v-for="i in paragraph.indices" :key="i">
          <span v-if="chapterAt.has(i)" class="chapter-mark mono" data-test="chapter-mark">{{
            chapterAt.get(i)
          }}</span>
          <span
            class="word"
            :class="{ cut: cut[i], current: i === currentIndex, picked: isPicked(i) }"
            :data-word="i"
            :aria-current="i === currentIndex ? 'true' : undefined"
            @click="onWordClick(i)"
            >{{ words[i].text }}</span
          >{{ " "
          }}<span v-if="gapAfter.has(i)" class="gap mono" data-test="gap"
            >⋯ {{ Math.round(gapAfter.get(i)!) }} s ⋯</span
          ><template v-if="gapAfter.has(i)">{{ " " }}</template>
        </template>
      </p>

      <div v-if="picked" class="toolbar" data-test="selection-toolbar">
        <span class="range mono">{{ pickedLabel }}</span>
        <button
          class="btn danger"
          data-test="cut-words"
          title="Cut these words (X)"
          @click="cutPicked"
        >
          Cut (X)
        </button>
        <button
          class="btn"
          data-test="chapter-here"
          title="Open a chapter here (C)"
          @click="chapterHere"
        >
          Chapter here (C)
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.mono {
  font-family: var(--hw-mono);
}
.transcript {
  margin-top: 1rem;
  border-top: 1px solid var(--hw-rule);
  padding-top: 0.75rem;
}
.head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.hint {
  margin: 0;
  font-size: 0.72rem;
  color: var(--hw-ink-faint);
}
.page {
  position: relative;
  margin-top: 0.5rem;
  max-height: min(26rem, 60vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.25rem 0.75rem 0;
  background: var(--hw-paper);
  border: 1px solid var(--hw-rule);
  border-radius: 4px;
}
.page:focus-visible {
  outline: 2px solid var(--hw-pink);
  outline-offset: 2px;
}
.para {
  margin: 0.75rem 0;
  font-family: var(--hw-serif);
  font-size: 1.05rem;
  line-height: 1.85;
  color: var(--hw-ink);
  max-width: 68ch;
}
.word {
  cursor: pointer;
  border-radius: 2px;
  padding: 0.05em 0;
  transition:
    background-color 120ms ease-out,
    color 120ms ease-out;
}
.word:hover {
  color: var(--hw-pink-deep);
}
.word.current {
  background: var(--hw-pink-wash-2);
  box-shadow: 0 0 0 0.12em var(--hw-pink-wash-2);
}
.word.cut {
  color: var(--hw-ink-faint);
  text-decoration: line-through;
  text-decoration-color: var(--hw-pink-deep);
}
.word.picked {
  background: var(--hw-pink-wash);
}
.word::selection {
  background: var(--hw-pink-wash-2);
}
.chapter-mark {
  display: inline-block;
  margin-right: 0.35em;
  padding: 0 0.35em;
  font-size: 0.72rem;
  line-height: 1.5;
  vertical-align: 0.15em;
  color: var(--hw-pink-deep);
  border: 1px solid var(--hw-pink);
  border-radius: 3px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: none;
}
.gap {
  font-size: 0.72rem;
  color: var(--hw-ink-faint);
  white-space: nowrap;
  user-select: none;
}
.toolbar {
  position: sticky;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin: 0 -0.75rem;
  padding: 0.5rem 0.75rem;
  background: var(--hw-paper-warm);
  border-top: 1px solid var(--hw-rule);
}
.range {
  flex: 1;
  min-width: 8rem;
  font-size: 0.78rem;
  color: var(--hw-ink-soft);
}
.btn {
  padding: 0.35rem 0.7rem;
  font-family: var(--hw-mono);
  font-size: 0.8rem;
  cursor: pointer;
  border: 1px solid var(--hw-rule);
  background: var(--hw-surface);
  color: var(--hw-ink-soft);
  border-radius: 4px;
}
.btn:hover {
  color: var(--hw-pink-deep);
  border-color: var(--hw-pink);
}
.btn.tiny {
  padding: 0.2rem 0.45rem;
  font-size: 0.7rem;
}
.btn.danger:hover {
  color: #c0392b;
  border-color: #c0392b;
}
.btn:focus-visible {
  outline: 2px solid var(--hw-pink);
  outline-offset: 2px;
}

@media (max-width: 640px) {
  .btn {
    min-height: 44px;
    min-width: 44px;
  }
  .para {
    font-size: 1.1rem;
    line-height: 2;
  }
}

@media (prefers-reduced-motion: reduce) {
  .word {
    transition: none;
  }
}
</style>
