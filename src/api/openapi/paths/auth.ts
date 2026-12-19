import { type RouteDoc, ref, schemaOf, LoginBody, TotpEnableBody, TotpDisableBody, TelegramCheckBody, TelegramWebAppBody } from '../helpers.js';


export const authRoutes: RouteDoc[] = [
  // Auth
  {
    method: 'get',
    path: '/api/auth/methods',
    tag: 'auth',
    summary: 'Verfügbare Anmeldemethoden',
    public: true,
    response: ref('AuthMethods'),
  },
  {
    method: 'post',
    path: '/api/auth/login',
    tag: 'auth',
    summary: 'Mit Passwort oder API-Token anmelden',
    public: true,
    body: schemaOf(LoginBody),
  },
  {
    method: 'post',
    path: '/api/auth/telegram/request',
    tag: 'auth',
    summary: 'Telegram-Login anfordern',
    public: true,
    response: ref('TelegramLoginRequest'),
  },
  {
    method: 'post',
    path: '/api/auth/telegram/check',
    tag: 'auth',
    summary: 'Status einer Telegram-Anmeldung prüfen',
    public: true,
    body: schemaOf(TelegramCheckBody),
  },
  {
    method: 'post',
    path: '/api/auth/telegram/webapp',
    tag: 'auth',
    summary: 'Automatische Anmeldung über Telegram WebApp',
    public: true,
    body: schemaOf(TelegramWebAppBody),
  },
  {
    method: 'post',
    path: '/api/telegram/webhook',
    tag: 'auth',
    summary: 'Telegram Bot API Webhook-Empfänger (mit X-Telegram-Bot-Api-Secret-Token)',
    public: true,
    response: 'Ok',
  },
  { method: 'post', path: '/api/auth/logout', tag: 'auth', summary: 'Sitzung abmelden', response: 'Ok' },
  { method: 'get', path: '/api/auth/sessions', tag: 'auth', summary: 'Aktive Sitzungen auflisten' },
  {
    method: 'post',
    path: '/api/auth/sessions/:id/revoke',
    tag: 'auth',
    summary: 'Einzelne Sitzung widerrufen',
    response: 'Ok',
  },
  {
    method: 'post',
    path: '/api/auth/sessions/revoke-all',
    tag: 'auth',
    summary: 'Alle Sitzungen widerrufen',
  },
  {
    method: 'get',
    path: '/api/auth/totp',
    tag: 'auth',
    summary: 'Status der TOTP-Zwei-Faktor-Authentifizierung',
    response: ref('TotpStatus'),
  },
  {
    method: 'post',
    path: '/api/auth/totp/setup',
    tag: 'auth',
    summary: 'TOTP-Einrichtung starten (Secret und QR-Code)',
  },
  {
    method: 'post',
    path: '/api/auth/totp/enable',
    tag: 'auth',
    summary: 'TOTP mit Bestätigungscode aktivieren und Recovery-Codes erhalten',
    body: schemaOf(TotpEnableBody),
  },
  {
    method: 'post',
    path: '/api/auth/totp/disable',
    tag: 'auth',
    summary: 'TOTP mit aktuellem Passwort deaktivieren',
    body: schemaOf(TotpDisableBody),
  },
  {
    method: 'get',
    path: '/api/auth/me',
    tag: 'auth',
    summary: 'Aktuellen Auth-Status abfragen',
    public: true,
    response: ref('AuthMe'),
  },

  // API-Keys
  {
    method: 'get',
    path: '/api/api-keys/scopes',
    tag: 'auth',
    summary: 'Verfügbare API-Key Scopes auflisten',
  },
  {
    method: 'get',
    path: '/api/api-keys',
    tag: 'auth',
    summary: 'Alle erstellten API-Keys auflisten',
  },
  {
    method: 'post',
    path: '/api/api-keys',
    tag: 'auth',
    summary: 'Neuen API-Key erstellen',
  },
  {
    method: 'post',
    path: '/api/api-keys/:id/revoke',
    tag: 'auth',
    summary: 'API-Key widerrufen',
  },
  {
    method: 'delete',
    path: '/api/api-keys/:id',
    tag: 'auth',
    summary: 'API-Key löschen',
  },

];
