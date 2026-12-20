export const MAX_CHATBOT_POINT_ADJUSTMENT = 100_000_000;

export function isYouTubeChannelId(value: string): boolean {
  return /^UC[A-Za-z0-9_-]{22}$/.test(value);
}
