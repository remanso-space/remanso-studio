<script setup lang="ts">
import { onMounted, ref } from "vue"

import {
  fetchPodcastCategory,
  PODCAST_CATEGORIES,
  type PodcastCategory,
  savePodcastCategory,
} from "../../modules/atproto/podcastCategory"

const props = defineProps<{ did: string }>()

const category = ref<PodcastCategory | "">("")
const state = ref<"loading" | "idle" | "saving" | "saved" | "error">("loading")
const error = ref<string>()

const failure = (verb: string, result: { reason: string; detail?: string }) =>
  result.reason === "no-session"
    ? `Couldn't ${verb} the category: sign in again.`
    : `Couldn't ${verb} the category${result.detail ? `: ${result.detail}` : "."}`

onMounted(async () => {
  const result = await fetchPodcastCategory({ did: props.did })
  if (result.ok) {
    category.value = result.category ?? ""
    state.value = "idle"
  } else {
    error.value = failure("load", result)
    state.value = "error"
  }
})

const save = async () => {
  state.value = "saving"
  error.value = undefined
  const result = await savePodcastCategory({
    did: props.did,
    category: category.value || undefined,
  })
  if (result.ok) {
    state.value = "saved"
  } else {
    error.value = failure("save", result)
    state.value = "error"
  }
}
</script>

<template>
  <div class="podcast">
    <label class="field">
      <span class="field-label">Podcast category</span>
      <select
        v-model="category"
        class="field-input"
        :disabled="state === 'loading' || state === 'saving'"
        @change="save"
      >
        <option value="">None</option>
        <option v-for="name in PODCAST_CATEGORIES" :key="name" :value="name">{{ name }}</option>
      </select>
    </label>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else class="hint" role="status">
      <template v-if="state === 'saving'">Saving…</template>
      <template v-else-if="state === 'saved'">
        Saved. Podcast apps pick it up at their next refresh.
      </template>
      <template v-else>
        Where podcast apps file your recordings feed. It applies to every episode.
      </template>
    </p>
  </div>
</template>

<style scoped>
.podcast {
  margin: 0 0 1.5rem;
}
.field {
  display: block;
}
.field-label {
  display: block;
  font-size: 0.85rem;
  color: var(--hw-ink-faint);
  margin-bottom: 0.35rem;
}
.field-input {
  width: 100%;
  padding: 0.5rem 0.65rem;
  border: 1px solid var(--hw-rule);
  border-radius: 4px;
  background: var(--hw-surface);
  font-family: var(--hw-serif);
  font-size: 1rem;
  color: var(--hw-ink);
}
.hint {
  font-size: 0.78rem;
  color: var(--hw-ink-faint);
  margin: 0.4rem 0 0;
}
.error {
  color: #c0392b;
  font-size: 0.9rem;
  margin: 0.4rem 0 0;
}
</style>
