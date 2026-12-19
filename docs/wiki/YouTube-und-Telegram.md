# YouTube & Telegram

Kurzübersicht der beiden Hauptintegrationen. Die vollständigen Einrichtungsanleitungen liegen weiterhin direkt im Repository:

- [docs/YOUTUBE.md](https://github.com/positroniumlabs/relay-ts/blob/main/docs/YOUTUBE.md)
- [docs/TELEGRAM.md](https://github.com/positroniumlabs/relay-ts/blob/main/docs/TELEGRAM.md)

> **Siehe auch:** [Home](Home) · [AUTOLIVE](AutoLive)

---

## YouTube-Integration

### Google OAuth 2.0 & Tokenablage
- Einrichtung über ein Google-Cloud-Projekt mit aktivierter YouTube Data API v3.
- Tokens werden lokal gespeichert und für automatisches Anlegen, Aktualisieren (Titel, Beschreibung, Slate) und Beenden von Broadcasts genutzt.
- Details zu Publishing-Status, Scopes und Quotas stehen in [docs/YOUTUBE.md](https://github.com/positroniumlabs/relay-ts/blob/main/docs/YOUTUBE.md).

### Globaler YouTube-Stream-Key
Über `settings.streaming.global_youtube_key` und `settings.streaming.global_key_enabled`:

- Ist `global_key_enabled = true` und ein Key gesetzt, überschreibt er alle Streamer-Keys (`source: 'global'`).
- Ist der Schalter aus, dient der globale Key als Fallback für Streamer ohne eigenen Key (vor `YOUTUBE_STREAM_KEY`).
- Bearbeitbar sowohl im Tab **YouTube** als auch in den **Einstellungen**.

### Broadcast-Lifecycle & Auto-Live
- `onStreamStarted()` legt bei Bedarf einen Broadcast an oder findet einen passenden und schaltet ihn auf `live`.
- `onStreamStopped()` wartet auf laufende `inFlightStarts` für denselben Key, damit keine Broadcasts versehentlich auf `live` hängen bleiben.
- Modi (`off`, `idle_only`, `takeover`, `assist`) sind im Kapitel [AUTOLIVE](AutoLive) beschrieben.

---

## Telegram-Bot

- **Login & WebApp**: Passwordless Login ins Dashboard sowie Nutzung als Telegram Mini-App.
- **Steuerbefehle**: Status, Start/Stop, Streamer-/Playlist-Wechsel, Pause/Resume, Szenen (`/scene`), Logs, Zeitpläne und YouTube-Broadcast-Zuweisung.
- **Benachrichtigungen & Topics**: Konfigurierbare Events (Live, Reconnect, Fehler, TikTok Online-Radar) inkl. Privatchat-Topics (Threaded Mode).
- **Audit**: Alle Bot-Aktionen werden im Audit-Log mit `source: 'telegram'` protokolliert.
