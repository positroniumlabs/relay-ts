<script setup lang="ts">
import { computed, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';

const { store, refreshStatus } = useStore();
const { pushToast } = useToast();
const status = computed(() => store.status);
const replayChat = computed(() =>
  status.value?.replay_chat?.active ? status.value.replay_chat : null,
);
const replayChatBusy = ref(false);

async function adjustReplayChatOffset(deltaSeconds: number | 'reset'): Promise<void> {
  const rc = replayChat.value;
  if (!rc || replayChatBusy.value) return;
  const nextOffset = deltaSeconds === 'reset' ? 0 : rc.time_offset_seconds + deltaSeconds;
  replayChatBusy.value = true;
  try {
    await api.media.updateChatlog(rc.file, { time_offset_seconds: nextOffset });
    await refreshStatus();
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    replayChatBusy.value = false;
  }
}
</script>

<template>
  <!-- Replay-Chat Sync-Leiste bei aktivem Video-Replay mit Chatlog -->
  <div v-if="replayChat" class="wb-assist-bar wb-replay-chat-bar" role="status" aria-live="polite">
    <div class="wb-assist-left">
      <span class="tally-pill mono is-live">
        <span class="led" aria-hidden="true"></span>
        REPLAY-CHAT
      </span>
      <span class="wb-assist-copy">
        <strong class="mono">{{ replayChat.file }}</strong>
        <template v-if="replayChat.streamer_username">
          · @{{ replayChat.streamer_username }}</template
        >
        <template v-if="replayChat.session_id != null"> · #{{ replayChat.session_id }}</template>
        · {{ replayChat.message_count }} Nachr. · Offset
        <strong class="mono"
          >{{ replayChat.time_offset_seconds > 0 ? '+' : ''
          }}{{ replayChat.time_offset_seconds }}s</strong
        >
      </span>
    </div>
    <div class="wb-assist-actions">
      <button
        type="button"
        class="hw-btn sm mono"
        :disabled="replayChatBusy"
        @click="adjustReplayChatOffset(-5)"
      >
        −5s
      </button>
      <button
        type="button"
        class="hw-btn sm mono"
        :disabled="replayChatBusy"
        @click="adjustReplayChatOffset(-1)"
      >
        −1s
      </button>
      <button
        type="button"
        class="hw-btn sm mono"
        :disabled="replayChatBusy || replayChat.time_offset_seconds === 0"
        @click="adjustReplayChatOffset('reset')"
      >
        0
      </button>
      <button
        type="button"
        class="hw-btn sm mono"
        :disabled="replayChatBusy"
        @click="adjustReplayChatOffset(1)"
      >
        +1s
      </button>
      <button
        type="button"
        class="hw-btn sm mono"
        :disabled="replayChatBusy"
        @click="adjustReplayChatOffset(5)"
      >
        +5s
      </button>
      <RouterLink to="/media" class="hw-btn sm">Mediathek →</RouterLink>
    </div>
  </div>
</template>
