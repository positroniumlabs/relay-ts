export const MAX_CHATBOT_SHOP_ITEMS = 150;
export const MAX_CHATBOT_SHOP_NAME_LENGTH = 32;
export const MAX_CHATBOT_SHOP_ALIAS_LENGTH = 12;

export function chatbotShopNameKey(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
}
