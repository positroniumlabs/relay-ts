export const MAX_CHATBOT_POINT_ADJUSTMENT = 1_000_000_000;
export const MAX_CHATBOT_BET = 1_000_000_000;
export const DEFAULT_CHATBOT_POINTS_PER_INTERVAL = 100;
export const MAX_CHATBOT_POINTS_PER_INTERVAL = 100_000;

export function isYouTubeChannelId(value: string): boolean {
  return /^UC[A-Za-z0-9_-]{22}$/.test(value);
}

export function formatChatbotPoints(points: number): string {
  if (!Number.isFinite(points) || Math.abs(points) < 1_000_000) return String(points);

  const [mantissa, exponent] = points.toExponential().split('e');
  return `${mantissa!.replace('.', ',')} x 10^${Number(exponent)}`;
}
