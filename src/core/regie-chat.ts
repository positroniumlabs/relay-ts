import { appendMessage, type RegieSnapshot, type RegieMessage } from '../shared/regie-chat.js';
import type { EventBus } from './events.js';
import type { ChatMessage } from './overlays/chat-service.js';
import type { YouTubeInnerTubeMessage } from './chatbot/types.js';

export class RegieChat {
  private state: RegieSnapshot = {
    enabled: { tiktok: false, youtube: false }, messages: [], youtubeState: 'stopped',
  };

  constructor(private readonly bus: EventBus) {}

  snapshot(): RegieSnapshot {
    return this.state;
  }

  configure(enabled: RegieSnapshot['enabled'], youtubeState: RegieSnapshot['youtubeState']): void {
    this.state = {
      enabled: { ...enabled },
      youtubeState: enabled.youtube ? youtubeState : 'stopped',
      messages: this.state.messages.filter(m => enabled[m.platform]),
    };
    this.bus.emit({ type: 'regie_chat', data: this.state });
  }

  tiktok(source: string, msg: ChatMessage): void {
    if (!this.state.enabled.tiktok) return;
    this.add({
      platform: 'tiktok', source, id: msg.id, author: msg.displayName || msg.username,
      text: msg.text, badges: msg.badges ?? [], at: (msg.timestamp ?? msg.receivedAt).getTime(),
    });
  }

  youtube(source: string, msg: YouTubeInnerTubeMessage): void {
    if (!this.state.enabled.youtube) return;
    const badges = [];
    if (msg.isOwner) badges.push('Kanalinhaber');
    if (msg.isModerator) badges.push('Mod');
    if (msg.isSponsor || msg.kind === 'membership') badges.push('Mitglied');
    if (msg.kind === 'super_chat') badges.push(msg.superChatAmount || 'Super Chat');
    this.add({
      platform: 'youtube', source, id: msg.id, author: msg.displayName,
      text: msg.text, badges, at: msg.publishedAtMs,
    });
  }

  private add(msg: RegieMessage): void {
    msg.id = JSON.stringify([msg.platform, msg.source, msg.id]);
    msg.text = msg.text.slice(0, 1000);
    const messages = appendMessage(this.state.messages, msg);
    if (messages === this.state.messages) return;
    this.state = { ...this.state, messages };
    this.bus.emit({ type: 'regie_message', data: msg });
  }
}
