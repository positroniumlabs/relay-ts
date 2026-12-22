export type ChatPlatform = 'tiktok' | 'youtube';

export interface RegieMessage {
  id: string;
  platform: ChatPlatform;
  source: string;
  author: string;
  text: string;
  badges: string[];
  at: number;
}

export interface RegieSnapshot {
  enabled: Record<ChatPlatform, boolean>;
  messages: RegieMessage[];
  youtubeState: 'stopped' | 'connecting' | 'connected' | 'degraded' | 'ended';
}

export const CHAT_LIMIT = 150;

export function appendMessage(messages: RegieMessage[], message: RegieMessage): RegieMessage[] {
  if (messages.some(item => item.id === message.id)) return messages;
  const next = [...messages, message];
  if (messages.length && messages[messages.length - 1]!.at > message.at) {
    next.sort((a, b) => a.at - b.at);
  }
  return next.slice(-CHAT_LIMIT);
}
