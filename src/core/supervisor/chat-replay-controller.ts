import {
  ChatReplayStore,
  computeBindingShiftMs,
  type ChatlogAnchorMode,
  type MediaChatlogBinding,
  type MediaChatlogSampleMessage,
} from '../chat-replay/store.js';
import type { Logger } from 'pino';
import type { Settings } from '../config/schema.js';
import type { StatusSnapshot } from '../events.js';
import type { MediaPlaybackController } from './media-playback-controller.js';
import type { OverlayRuntime } from './overlay-runtime.js';

export class ChatReplayController {
  private readonly chatReplayStore: ChatReplayStore;

  constructor(
    private readonly dataDir: string,
    logger: Logger,
    private readonly media: MediaPlaybackController,
    private readonly settings: () => Settings,
    private readonly overlayRuntime: () => OverlayRuntime,
    private readonly emitStatus: () => void,
  ) {
    this.chatReplayStore = new ChatReplayStore(dataDir, logger);
  }

  start(file: string): void {
    const binding = this.chatReplayStore.getBinding(file);
    if (!binding || !binding.enabled) return;
    const entries = this.chatReplayStore.loadEntries(binding.chatlog_id);
    if (entries.length === 0) return;
    this.overlayRuntime().startChatReplay({
      file,
      sessionId: binding.session_id,
      streamerUsername: binding.streamer_username,
      entries,
      getVideoPositionMs: () => {
        const status = this.media.status();
        return status ? status.position_seconds * 1000 : null;
      },
      getDelayMs: () => {
        const { overlays, delay_buffer } = this.settings();
        if (overlays.chat.delay > 0) {
          return overlays.chat.delay * 1000;
        }
        return delay_buffer.enabled
          ? Math.max(0, delay_buffer.size) * 1000
          : 0;
      },
      getShiftMs: () => {
        const latest = this.chatReplayStore.getBinding(file);
        return latest ? computeBindingShiftMs(latest) : computeBindingShiftMs(binding);
      },
    });
  }

  status(): StatusSnapshot['replay_chat'] {
    const active = this.overlayRuntime().replayChatActive;
    if (!active || !this.media.isPlaying) return null;
    const binding = this.chatReplayStore.getBinding(active.file);
    return {
      active: true,
      file: active.file,
      session_id: binding?.session_id ?? active.sessionId,
      streamer_username: binding?.streamer_username ?? active.streamerUsername,
      message_count: binding?.message_count ?? active.messageCount,
      time_offset_seconds: binding?.time_offset_seconds ?? 0,
      anchor_mode: binding?.anchor_mode ?? 'first_message',
    };
  }

  listMediaChatlogs(): Record<string, MediaChatlogBinding> {
    return this.chatReplayStore.listBindings();
  }

  getMediaChatlog(filename: string): {
    binding: MediaChatlogBinding | null;
    sample_messages: MediaChatlogSampleMessage[];
  } {
    const binding = this.chatReplayStore.getBinding(filename);
    return {
      binding,
      sample_messages: binding ? this.chatReplayStore.sampleMessages(filename, 5) : [],
    };
  }

  importMediaChatlog(
    filename: string,
    rawPayload: unknown,
    options?: {
      enabled?: boolean;
      anchor_mode?: ChatlogAnchorMode;
      anchor_time?: string;
      time_offset_seconds?: number;
    },
  ): { binding: MediaChatlogBinding; sample_messages: MediaChatlogSampleMessage[] } {
    this.media.validateMediaFile(this.dataDir, filename);
    const result = this.chatReplayStore.importForMedia(filename, rawPayload, options);
    if (this.media.isPlaying && this.media.file === filename) {
      if (result.binding.enabled) {
        this.start(filename);
      } else {
        this.overlayRuntime().stopChat();
      }
      this.emitStatus();
    }
    return result;
  }

  updateMediaChatlog(
    filename: string,
    patch: {
      enabled?: boolean;
      time_offset_seconds?: number;
      anchor_mode?: ChatlogAnchorMode;
      anchor_time?: string;
    },
  ): { binding: MediaChatlogBinding; sample_messages: MediaChatlogSampleMessage[] } {
    const updated = this.chatReplayStore.updateBinding(filename, patch);
    if (this.media.isPlaying && this.media.file === filename) {
      if (!updated.enabled) {
        this.overlayRuntime().stopChat();
      } else if (!this.overlayRuntime().replayChatActive) {
        this.start(filename);
      } else {
        this.overlayRuntime().refreshChatReplay();
      }
      this.emitStatus();
    }
    return {
      binding: updated,
      sample_messages: this.chatReplayStore.sampleMessages(filename, 5),
    };
  }

  deleteMediaChatlog(filename: string): boolean {
    const removed = this.chatReplayStore.removeBinding(filename);
    if (removed && this.media.isPlaying && this.media.file === filename) {
      this.overlayRuntime().stopChat();
      this.emitStatus();
    }
    return removed;
  }
}
