import { computed, ref } from 'vue';
import { api } from '@/src/api/client';

export interface TelegramWebAppHandle {
  initData?: string;
  colorScheme?: 'light' | 'dark';
  themeParams?: {
    bg_color?: string;
    secondary_bg_color?: string;
    text_color?: string;
    hint_color?: string;
    button_color?: string;
  };
  ready?: () => void;
  expand?: () => void;
  close?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  BackButton?: {
    show?: () => void;
    hide?: () => void;
    onClick?: (cb: () => void) => void;
    offClick?: (cb: () => void) => void;
  };
  MainButton?: {
    text?: string;
    isVisible?: boolean;
    show?: () => void;
    hide?: () => void;
    setText?: (text: string) => void;
    onClick?: (cb: () => void) => void;
    offClick?: (cb: () => void) => void;
  };
  HapticFeedback?: {
    impactOccurred?: (style: 'light' | 'medium' | 'heavy') => void;
    notificationOccurred?: (type: 'error' | 'success' | 'warning') => void;
    selectionChanged?: () => void;
  };
}

export function getTelegramWebApp(): TelegramWebAppHandle | null {
  const tg = (window as unknown as { Telegram?: { WebApp?: TelegramWebAppHandle } }).Telegram;
  return tg?.WebApp ?? null;
}

export function getTelegramInitData(): string | null {
  const webApp = getTelegramWebApp();
  if (webApp?.initData) {
    webApp.ready?.();
    webApp.expand?.();
    return webApp.initData;
  }
  const hash = window.location.hash ? window.location.hash.slice(1) : '';
  const hashParams = new URLSearchParams(hash);
  const tgWebAppData = hashParams.get('tgWebAppData');
  if (tgWebAppData) return tgWebAppData;
  const searchParams = new URLSearchParams(window.location.search);
  return searchParams.get('tgWebAppData');
}

let webAppAuthAttempted = false;
let webAppAuthSucceeded = false;

export async function authenticateTelegramWebApp(): Promise<boolean> {
  if (webAppAuthSucceeded) return true;
  if (webAppAuthAttempted) return false;
  const initData = getTelegramInitData();
  if (!initData) return false;

  webAppAuthAttempted = true;
  try {
    const res = await api.auth.telegramWebApp(initData);
    webAppAuthSucceeded = Boolean(res.ok);
    return webAppAuthSucceeded;
  } catch {
    return false;
  }
}

const initialized = ref(false);
let activeBackHandler: (() => void) | null = null;

export function useTelegramWebApp() {
  const webApp = getTelegramWebApp();
  const isTelegramWebApp = computed(() => Boolean(webApp?.initData || getTelegramInitData()));

  function initTelegramWebApp(): void {
    const wa = getTelegramWebApp();
    if (!wa || initialized.value) return;
    initialized.value = true;
    wa.ready?.();
    wa.expand?.();
    if (wa.initData) {
      document.documentElement.classList.add('is-telegram-webapp');
      try {
        wa.setHeaderColor?.('#0b0d12');
        wa.setBackgroundColor?.('#0b0d12');
      } catch {
        /* older Telegram clients may ignore custom hex colors */
      }
    }
  }

  function hapticImpact(style: 'light' | 'medium' | 'heavy' = 'light'): void {
    try {
      getTelegramWebApp()?.HapticFeedback?.impactOccurred?.(style);
    } catch {
      /* optional haptic feedback */
    }
  }

  function hapticNotification(type: 'success' | 'warning' | 'error'): void {
    try {
      getTelegramWebApp()?.HapticFeedback?.notificationOccurred?.(type);
    } catch {
      /* optional haptic feedback */
    }
  }

  function syncBackButton(visible: boolean, onBack?: () => void): void {
    const back = getTelegramWebApp()?.BackButton;
    if (!back) return;
    if (activeBackHandler) {
      back.offClick?.(activeBackHandler);
      activeBackHandler = null;
    }
    if (visible && onBack) {
      activeBackHandler = onBack;
      back.onClick?.(onBack);
      back.show?.();
    } else {
      back.hide?.();
    }
  }

  function closeMiniApp(): void {
    getTelegramWebApp()?.close?.();
  }

  return {
    isTelegramWebApp,
    initTelegramWebApp,
    hapticImpact,
    hapticNotification,
    syncBackButton,
    closeMiniApp,
  };
}
