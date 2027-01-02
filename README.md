<div align="center">

<img src="./src/web/public/logo.svg" width="96" height="96" alt="RELAY-Logo" />

# RELAY

**TikTok → YouTube Restreamer**

Node.js/TypeScript · Vue 3 · Canvas Overlays · Docker

[![Node](https://img.shields.io/badge/Node-22.24%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Version](https://img.shields.io/badge/version-0.83.0-3fb950)](./package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vue](https://img.shields.io/badge/Vue-3.5-42b883?logo=vue.js&logoColor=white)](https://vuejs.org/)
[![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)
[![License](https://img.shields.io/badge/License-MIT-blue)](./LICENSE)

[Quick Start](#quick-start) · [Architecture](#architecture) · [Configuration](#configuration) · [REST API](#rest-api) · [Deployment](#deployment) · [Troubleshooting](#troubleshooting) · [Wiki](./docs/wiki/Home.md) · [AutoLive](./docs/wiki/AutoLive.md) · [MultiView](./docs/wiki/MultiView.md) · [YouTube](./docs/wiki/YouTube-Setup.md) · [Roadmap](./docs/ROADMAP.md)

</div>

---

RELAY is a standalone restreaming service: TikTok Live streams, local videos,
and pause/startup screens are routed through a unified playback system
(`Regie Queue`) and an internal MPEG-TS relay with a delay buffer to YouTube.
The YouTube sink and overlays stay alive across source switches, pauses, and
video seeks.

It includes an industrial-broadcast-workbench-style Vue 3 dashboard with live SSE updates, a global
Overlay Studio, a music soundboard, a Discovery Zapper, an earnings monitor,
playlist templates, schedules, Telegram login/control, and mobile navigation.

> [!WARNING]
> Restreaming third-party content may violate TikTok/YouTube Terms of Service
> and copyright laws. Only use this project for content you have the rights to
> broadcast.

---

## Screenshots

| Dashboard | Overlay Studio |
| --- | --- |
| ![Dashboard](docs/screenshots/dashboard.png) | ![Overlay Studio](docs/screenshots/overlay-studio.png) |

| Streamers | Playlists |
| --- | --- |
| ![Streamers](docs/screenshots/streamers.png) | ![Playlists](docs/screenshots/playlists.png) |

| Settings | Mobile Dashboard |
| --- | --- |
| ![Settings](docs/screenshots/settings.png) | ![Mobile Dashboard](docs/screenshots/mobile-dashboard.png) |

| Program Planner | |
| --- | --- |
| ![Program Planner](docs/screenshots/program-planner.png) | |

---

## Features

| Area                 | Highlights                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **Streaming**        | TikTok → YouTube, OBS-style Compositor (`rawvideo`/`s16le`), delay buffer with pacing, MPEG-TS relay, CBR output, `tee` program preview |
| **Playback & Queue** | Unified transport (`PlaybackTransport`), Regie Queue for streamers, videos & screens, video pause/resume, loop (`off`/`all`/`one`), hold & seek |
| **Program Planner**  | 24/7 TV timeline GUI (`/schedules`), recurring slots with fallback chains & fillers, EPG variables, visual IF-condition automations |
| **Stability**        | Source/sink watchdog, source rate monitoring, auto-reconnect with backoff, auto-refresh, disconnect protection             |
| **Pause Mode**       | Pause screen instead of dropping RTMP, configurable grace period, max pause duration, custom background/font              |
| **Startup Screen**   | "Starting Soon" video/image before the first live frame with configurable duration, text, and font                        |
| **Soundboard**       | Music bed & SFX pads mixed directly into the sink (`pipe:5`), sidechain ducking, multi-upload queue, Now-Playing overlay  |
| **Overlays & Studio**| Multi-layer engine (Ebenen Pro: text, widgets, goals, GIFs, battle/match, broadcast banner, chat, queue, logo `pipe:4`), server-rendered stage preview, undo/redo, scenes |
| **Discovery**        | Trending, keyword/handle search, following feed, Live Zapper (MSE preview player), multi-TikTok accounts, one-click queue |
| **Playlists**        | Saved templates (load/append into queue), auto-advance, wrap, duration or daily end time                                  |
| **Earnings**         | Orion, history/charts, delta, quick period switcher, sessions, gifts/gifters, rates, goal progress bar    |
| **YouTube**          | OAuth connection, broadcast management, auto-create & auto-transition, modular title/description builder, global stream key |
| **Auth & Ops**       | Password, TOTP 2FA, scoped API keys, RTMP ingest, Telegram bot, webhooks, Prometheus metrics, MCP server, Docker          |

---

## Quick Start

```bash
cp .env.example .env
cp config/streamers.example.yml config/streamers.yml

# Edit .env: dashboard password, optional TikTok session / Telegram
# Edit config/streamers.yml: add streamers and YouTube keys

docker compose up -d --build
```

- Local: <http://127.0.0.1:3000>
- Public with reverse proxy: <https://relay.positronium.dev>

Ports bind to `127.0.0.1` by default. Put a reverse proxy in front and enable
authentication for public access.

### Configuring a Stream Key

Recommended: keep keys in `.env` and reference them from YAML.

```yaml
streamers:
  - id: my_streamer
    name: My Streamer
    tiktok: my_handle
    youtube_key_env: YOUTUBE_STREAM_KEY_MY
```

```dotenv
YOUTUBE_STREAM_KEY_MY=xxxx-xxxx-xxxx-xxxx-xxxx
```

Alternatively, you can enter the key directly in the dashboard (stored in
`config/streamers.yml` with mode `0600`) or configure a global YouTube stream
key under **Settings** / **YouTube**.

---

## Architecture

Die [Architekturübersicht](./docs/ARCHITECTURE_REVIEWS.md) beschreibt den
Weg vom Regiebefehl zur Ausgabe, den Compositor-Worker und die Dashboard-Module.
Die [OpenAPI-Dokumentation](./docs/OPENAPI.md) ordnet die API-Methoden ihren
Fachmodulen zu.

```text
TikTok Live / Local Video / Pause & Startup Screen
    │  yt-dlp / ffprobe
    ▼
ffmpeg Source ──rawvideo/s16le──► CompositorEngine (fixed fps + 20ms PCM)
    │                                    │
    └─MPEG-TS─► Relay :12345             ▼ (pipe:0 / pipe:6)
                  │               ┌──────┴──────────────────────┐
                  ▼               ▼                             ▼
           Preview / Fanout   Canvas Overlays (fd 3/4)   ffmpeg Sink (CBR, AAC) ◄── Soundboard (fd 5)
                                                                │
                                                                ▼
                                                           YouTube RTMP
```

The `CompositorEngine` decouples the `YouTubeSink` from source switches and TikTok stalls
like OBS: sources push decoded `yuv420p` frames and `48 kHz` stereo `s16le` PCM into local
buffers while the compositor ticks at a constant cadence (`1000/fps` ms and `20` ms), holding
the last valid frame and filling silence during transitions or stalls. `MpegTsRelay` and
`DelayBuffer` continue to serve live preview, recording, and secondary sinks.

Der Compositor läuft in einem eigenen Node.js-Worker. Er übernimmt die TCP-Eingänge,
die A/V-Taktung, den Delay und die Bildkomposition. Der Hauptthread schreibt in die
FFmpeg-Pipes und bestätigt jede Übertragung. Pro Spur ist jeweils ein Transfer offen.
Nach einem Worker-Ausfall startet RELAY den Worker auf denselben Ports neu. Der
Pufferinhalt geht dabei verloren und die Quelle muss sich neu verbinden.

### Project Structure

```text
src/
├── api/                  Fastify, auth, TOTP, API keys, REST routes, SSE
├── core/
│   ├── account/          Multi-TikTok account store & cookie management
│   ├── config/           Zod schemas, YAML/ENV loader
│   ├── earnings/         Orion earnings monitor & history
│   ├── mcp/              Model Context Protocol server & tool registry
│   ├── media/            Local videos (data/media/), ffprobe & thumbnails
│   ├── notifications/    Alerting webhooks (Discord, Slack, Generic JSON)
│   ├── overlays/         Canvas chat, broadcast, music, logo, Ebenen Pro, battle/match, studio preview, scenes
│   ├── online/           Online status monitor (Orion & TikTok API)
│   ├── program/          TV program planner, EPG engine, slots & filler controller
│   ├── automations/      Visual node-based automation engine & IF conditions
│   ├── multiview/        Multi-slot layout schema & controller (core/API)
│   ├── recording/        Recording, markers & clip export
│   ├── relay/            OBS-Compositor (`compositor.ts`), worker bridge, DelayBuffer, MPEG-TS relay
│   ├── sink/             YouTube sink (CBR, `tee` program preview, audio filters, ducking)
│   ├── soundboard/       Music & SFX engine (pipe:5, upload cache)
│   ├── source/           TikTok resolver, Discovery & Zapper, ffmpeg builder
│   ├── store/            YAML store, SettingsService
│   ├── supervisor/       Supervisor, PlaybackService, Queue, Watchdog, AutoRefresh
│   ├── telegram/         Login bot, remote control & token store
│   └── youtube/          Google OAuth, broadcast store & API client
├── utils/                Logger (RotatingFileStream), process & file helpers
└── web/                  Vue 3 dashboard (Vite)

data/pause/               local pause/startup assets (gitignored)
data/media/               local videos for queue & playlists (gitignored)
data/sounds/              soundboard SFX & music bed (gitignored)
tools/                    asset renderers
tests/                    Vitest unit/integration tests & Playwright E2E
config/                   streamers.yml, settings.yml
docker/                   Docker entrypoint
```

---

## Dashboard

- **Cockpit (`/`):** Unified transport bar (`PlaybackTransport`), Regie Queue,
  live preview, module vitals, quick access to Streamers/Discovery/Soundboard,
  earnings detail panel, and maintenance actions.
- **Streamers (`/streamers`):** CRUD, bulk add, groups, TikTok account
  assignment, and direct queue actions (`▶ Live`, `+ Nächstes`, `+ Queue`).
- **Media (`/media`):** Video upload (up to 2 GB), codec/duration analysis,
  thumbnails, and direct queue playback (`▶ Sofort`, `+ Nächstes`, `+ Queue`).
- **Playlists (`/playlists`):** Saved templates that load into (`In Queue starten`)
  or append to (`+ An Queue`) the unified Regie Queue.
- **Discovery (`/discovery`):** Trending, keyword/handle search, following feed,
  and Live Zapper with one-click queue/live takeover.
- **Soundboard (`/soundboard`):** SFX pads and music bed with modern player,
  multi-file upload queue, volume controls, and ducking.
- **Overlays (`/overlays`):** Global studio for chat, broadcast banner, music
  overlay, logo, clock, text, earnings, video layout, and overlay scenes.
- **YouTube (`/youtube`) & Program (`/schedules`):** OAuth, broadcasts,
  global stream key, secondary output fanout, TV program planner timeline, and
  visual node-based automations (`?view=automations`).
- **Logs, Diagnostics & Settings:** Live log ring buffer, system diagnostics,
  TOTP 2FA, API keys, sessions, and full configuration.
- **Stream Deck (`/deck`):** Compact touch control surface (also pop-out window).

The UI uses an industrial broadcast-workbench design (Neon Night dark / Amber CRT light
themes) with matte hardware surfaces, crisp 3 px corners, monospace telemetry labels,
cobalt accents, tally-style status glows, and a responsive mobile layout.

---

## Configuration

Priority order:

```text
Defaults → streamers.yml (settings) → settings.yml → .env (missing keys only) → CLI
```

Dashboard values in `config/settings.yml` override `.env` by default. Set
`SETTINGS_ENV_OVERRIDES=true` to let `.env` override `settings.yml` on every
startup.

### Key Environment Variables

<details>
<summary>Server, Auth, and Paths</summary>

| Variable                           | Description                                     | Default                 |
| ---------------------------------- | ----------------------------------------------- | ----------------------- |
| `SERVER_HOST` / `SERVER_PORT`      | HTTP server bind host and port                  | `0.0.0.0` / `3000`      |
| `DASHBOARD_PASSWORD`               | Dashboard password (empty = no password login)  | –                       |
| `API_TOKEN`                        | Bearer token for scripts and automation         | –                       |
| `SESSION_SECRET`                   | Cookie signing secret                           | derived from password   |
| `SECURE_COOKIES`                   | Restrict cookies to HTTPS                       | `false`                 |
| `TRUST_PROXY`                      | Trust reverse proxy headers for client IPs      | `false`                 |
| `SETTINGS_ENV_OVERRIDES`           | Let `.env` override `settings.yml`              | `false`                 |
| `STREAMERS_FILE` / `SETTINGS_FILE` | YAML config paths                               | `config/...`            |
| `LOGS_DIR` / `DATA_DIR`            | Log and runtime data directories                | `logs` / `data`         |
| `LOG_FILE_MB` / `LOG_FILES`        | Internal log file rotation size and count       | `20` MB / `5`           |

</details>

<details>
<summary>Streaming and Watchdog</summary>

| Variable                          | Description                                                  | Default        |
| --------------------------------- | ------------------------------------------------------------ | -------------- |
| `RELAY_PORT`                      | Ingest port (playback = port + 1)                            | `12345`        |
| `RELAY_DELAY_SECONDS`             | Delay in seconds (`0` = disabled)                            | `30`           |
| `OUTPUT_RESOLUTION`               | `720x1280`, `1280x720`, `1080x1920`, `1920x1080`, `1600x900` | `720x1280`     |
| `OUTPUT_FPS`                      | Output frame rate                                            | `25`           |
| `VIDEO_BITRATE` / `AUDIO_BITRATE` | Bitrate in kbit/s                                            | `4000` / `128` |
| `X264_PRESET`                     | `ultrafast` … `medium`                                       | `veryfast`     |
| `VIDEO_ENCODER`                   | `auto`, `libx264`, `h264_qsv`, `h264_nvenc`, `h264_amf`      | `auto`         |
| `STALL_TIMEOUT`                   | Stall detection timeout                                      | `30` s         |
| `MIN_BITRATE`                     | Minimum sink bitrate                                         | `500` kbit/s   |
| `SOURCE_MIN_RATE_PERCENT`         | Minimum source throughput percentage                         | `85` %         |
| `AUTO_REFRESH_MINUTES`            | TikTok stream URL refresh interval                           | `20` min       |
| `PAUSE_GRACE_SECONDS`             | Delay before showing pause screen                            | `2` s          |
| `PAUSE_MAX_MINUTES`               | Maximum auto-pause duration (`0` = unlimited)                | `15` min       |

</details>

<details>
<summary>Integrations</summary>

| Variable                                       | Description                                  |
| ---------------------------------------------- | -------------------------------------------- |
| `TIKTOK_SESSION_ID`                            | TikTok `sessionid` cookie                    |
| `SIGN_API_URL` / `SIGN_API_KEY`                | Optional custom/EulerStream sign server for `tiktok-live-connector` |
| `TELEGRAM_BOT_TOKEN`                           | Bot token for login approvals & control      |
| `TELEGRAM_ALLOWED_USER_IDS`                    | Allowed numeric Telegram user IDs            |
| `DASHBOARD_URL`                                | Öffentliche Basis-URL für Telegram-Links, OAuth und den Punkte-Shop                |
| `ONLINE_SOURCE_URL` / `ONLINE_SOURCE_API_KEY`  | External live status JSON source             |
| `ONLINE_AUTO_SWITCH_PREFERRED`                 | Auto-switch to preferred online streamers    |
| `CHAT_API_URL` / `CHAT_API_KEY`                | External chat source                         |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`    | YouTube OAuth client                         |
| `GOOGLE_REDIRECT_URI`                          | Exact OAuth callback URI                     |
| `YOUTUBE_AUTO_TRANSITION` / `_START` / `_STOP` | Broadcast automation (default `true`)        |
| `YOUTUBE_DEFAULT_PRIVACY` / `_DVR`             | Defaults for new YouTube broadcasts          |
| `EARNINGS_PERIOD`                              | `today`, `24h`, `7d`, `30d`, `all`           |
| `EARNINGS_VIEW`                                | `compact`, `standard`, `detailed`            |
| `FFMPEG_BIN` / `YTDLP_BIN`                     | Custom binary paths                          |

</details>

### `config/settings.yml`

Das RAM-Budget für den Compositor-Delay beträgt standardmäßig 3072 MiB
(`delay_buffer.compositor_max_mib`, alternativ `COMPOSITOR_MAX_MIB`). Die
Einstellungen zeigen den Bedarf für Rohvideo und PCM einschließlich Reserven
an. Das Budget begrenzt die gepufferten Mediendaten. Für FFmpeg, den
MPEG-TS-Puffer (`max_bytes`), Arbeitspuffer und Node.js zusätzlich RAM einplanen.
Auch bestehende Konfigurationen werden beim Start geprüft. Bei Überschreitung
vor dem Upgrade Delay, FPS oder Auflösung reduzieren oder das Budget passend
zum verfügbaren RAM erhöhen. Die Verzögerung wird nie automatisch gekürzt.

`npm run test:load` prüft lokal mit beschleunigter Medienzeit 1080p60 bei 5 s
und 720 × 1280 bei 25 fps und 30 s Delay. Dafür mindestens 2 GiB freien RAM
einplanen. Der Test prüft Pufferfüllung, Reihenfolge und A/V-Timing ohne RTMP.

<details>
<summary>Example configuration</summary>

```yaml
delay_buffer:
  enabled: true
  size: 30
  max_bytes: 32
  compositor_max_mib: 3072
video:
  resolution: 720x1280
  fps: 25
  video_bitrate: 4000
  audio_bitrate: 128
  preset: veryfast
watchdog:
  stall_timeout: 30
  min_bitrate: 500
  min_source_rate_percent: 85
  interval: 5
  auto_reconnect: true
  max_reconnect_delay: 60
auto_refresh:
  enabled: true
  interval: 20
pause:
  enabled: true
  text: 'Stream pausiert'
  subtext: 'Gleich geht es weiter'
  max_minutes: 15
  grace_seconds: 2
  background: ''
  font: ''
  text_color: white
  fit: cover
startup:
  enabled: false
  duration_seconds: 10
  text: 'Gleich geht’s los.'
  subtext: 'Der Stream startet in wenigen Minuten.'
  color: '0x101820'
  background: ''
  font: ''
  text_color: white
  fit: cover
online:
  enabled: false
  source_url: ''
  api_key: ''
  interval: 60
  auto_switch_preferred: false
  preferred_auto_mode: off   # off | idle_only | takeover
chat:
  api_url: ''
  api_key: ''
overlays:
  chat: { enabled: true, engine: canvas, position: bottom-left, style: bubbles }
  clock: { enabled: false, position: top-right, format: '%H:%M:%S' }
  text: { enabled: false, position: top-left, text: '' }
streaming:
  title_template: '{name} – LIVE'
youtube:
  auto_transition: true
  auto_mode: relay_only
  auto_start: true
  auto_stop: true
  auto_create_broadcast: false
  default_privacy: unlisted
  default_dvr: true
earnings:
  enabled: false
  source_url: ''
  api_key: ''
  interval: 300
  period: today
  view: standard
  overlay_enabled: false
  overlay_position: top-left
  overlay_template: '{net} € · {coins} Coins'
  overlay_font_size: 22
```

</details>

Changes are written atomically with mode `0600`. Secrets are masked as
`api_key_set` in API responses and preserved during partial updates. Overlays
are global across all streamers.

---

## Pause & Startup Screens

When a TikTok source ends, pauses, or fails to resolve, the YouTube sink stays
running. After `pause.grace_seconds`, the pause screen takes over as the relay
source without dropping the RTMP connection. Once the source comes back online,
the pause screen stops automatically.

`pause.max_minutes` limits automatic offline pauses (`0` = unlimited).
`PAUSE_GRACE_SECONDS=0` switches immediately.

### Backgrounds & Fonts

`pause.background` accepts local paths or URLs:

- PNG / JPG / WebP
- Animated GIF / WebP
- MP4 / WebM / MOV / MKV (looped)
- Static SVG (rasterized to PNG via Skia)

`pause.font` sets a TTF/OTF font file, `pause.text_color` sets the text color,
and `pause.fit` (`cover`, `contain`, `stretch`) controls scaling. `stretch`
fills the output resolution without cropping. Background and font files can be
uploaded, validated, and previewed directly in the dashboard (`/api/pause/assets`,
max 50 MB, verified via extension and magic bytes).

> [!NOTE]
> `ffmpeg` cannot natively decode animated SVGs; they are rendered as a static
> frame. Convert animated SVGs to WebM, GIF, or MP4 for animation.

### Startup Screen

The optional startup screen runs when starting from `idle` before the first
source takes over:

```yaml
startup:
  enabled: true
  duration_seconds: 8
  text: 'Gleich geht’s los.'
  subtext: 'Der Stream startet in wenigen Minuten.'
  background: /app/data/pause/starting-soon.mp4
  fit: stretch
```

Pause and startup assets are stored locally under `data/pause/` (gitignored).

### Manual Screens

You can trigger **Startup Screen** or **Pause Screen** at any time—even when no
streamer is active. When idle, RELAY uses the YouTube key of the preferred (or
first enabled) streamer, falling back to `YOUTUBE_STREAM_KEY`. Manual screens
ignore `pause.max_minutes` and remain active until resumed or stopped.

---

## Auth & Telegram

Password login, Basic Auth, TOTP 2FA, scoped API keys, and API tokens work side
by side. Dashboard login can optionally be approved via a Telegram bot.
Cookie-authenticated write requests require a matching `Origin`/`Referer`;
bearer tokens and Basic Auth are exempt.

```dotenv
TELEGRAM_BOT_TOKEN=123456:ABC...
TELEGRAM_ALLOWED_USER_IDS=123456789
SECURE_COOKIES=true
```

### Telegram Bot Controls

Once authorized, the bot also acts as a remote control (`/status`, `/menu`,
`/streamers`, `/playlists`, `/queue`, `/stop`, `/next`, `/prev`, `/pause`,
`/screens`, `/overlays`, `/settings`, `/earnings`, `/youtube`, `/sessions`,
`/media`, `/logs`, `/notify`). Destructive actions require confirmation. See
[`docs/wiki/Telegram-Bot.md`](docs/wiki/Telegram-Bot.md) for the full command reference.

### Live Preview

The dashboard plays either the raw relay stream (`GET /api/preview.ts`) or the
composited program output via the `tee` tap
(`GET /api/preview.ts?source=program` / `GET /api/preview/program.ts`) in the
browser (MPEG-TS over MSE / `mpegts.js`). Both are read-only taps and never
start or stop the YouTube sink.

### YouTube Integration & Auto-Live Mode

Under **YouTube**, you can connect a Google account via OAuth (tokens stored in
`data/youtube-auth.json` with mode `0600`). See [`docs/wiki/YouTube-Setup.md`](docs/wiki/YouTube-Setup.md)
for full setup, quota, and automation details.

- **Auto-Live (`idle_only`, `takeover`, `assist`):** Toggle **AUTOLIVE**
  directly from the header, Dashboard, or **YouTube → Auto-Live & Baukasten**
  (`PUT /api/youtube/automation/mode`). Depending on the mode, RELAY starts
  `preferred` streamers only when `idle`, takes over running streams with return
  restore, or assists self-managed broadcasts without auto-start/stop. On
  disconnects, AutoLive enforces a short configurable grace window
  (`online.autolive_disconnect_grace_seconds`, default `45s`, fast offline
  confirmation) before switching to the next preferred streamer, fallback
  target, or returning cleanly to `idle` and completing the YouTube broadcast.
  See [`docs/wiki/AutoLive.md`](docs/wiki/AutoLive.md) for the full specification.
- **Modular Title & Description Builder:** Configure ordered, toggleable title
  modules (`title_modules` + separator) and description blocks
  (`description_modules`) with placeholders (`{streamer}`, `{handle}`,
  `{tiktok_title}`, `{streamer_note}`, `{date}`, `{time}`, `{weekday}`),
  per-streamer overrides, and real-time preview (`POST /api/youtube/metadata/preview`).

---

## YouTube-Chatbot

Im **Cockpit → Telemetrie → Regie-Chat** lassen sich TikTok und YouTube getrennt einschalten. Beide Schalter sind standardmäßig aus und gelten für alle Cockpits. YouTube verwendet die Video-ID aus den Chatbot-Einstellungen oder den aktiven RELAY-Broadcast. Der Chatbot kann dabei ausgeschaltet bleiben. Beim Ausschalten einer Quelle verschwinden ihre Nachrichten aus dem gemeinsamen Verlauf (maximal 150 Nachrichten im Arbeitsspeicher). Ein laufender Chatbot liest unabhängig davon weiter.

Die Quellenwahl und „Mit Badge“ filtern nur die eigene Ansicht. Hochscrollen pausiert das automatische Mitlesen. Der Regie-Chat leitet keine Nachrichten weiter und verändert das Stream-Overlay nicht.

Unter **Chatbot → Befehle** lassen sich drei Zuschauerbefehle einzeln einschalten und umbenennen. Alle verwenden das konfigurierte Präfix und den gewählten Ausgabemodus. Unter **Chatbot → Ausgabe** lassen sich die vom Bot gelieferten Antwort- und Statusnachrichten aller eingebauten Commands über modulare Vorlagen samt Platzhaltern (z. B. `{{user}}`, `{{points}}`, `{{currency}}`) und Live-Vorschau individuell anpassen.

- `!sfx` listet Sounds aus dem Shop, die im aktiven Soundboard vorhanden sind, mit Preis und optionalem Kürzel. Mit `!sfx 2` geht es zur nächsten Seite. Einlösen funktioniert zum Beispiel mit `!einlösen gong`.
- `!song` nennt den laufenden oder pausierten Soundboard-Titel, auf Wunsch mit Position und Dauer.
- `!help` zeigt die aktivierten Zuschauerbefehle mit ihren aktuellen Namen. Eigene Befehle lassen sich ausblenden. Bei langen Listen führt z. B. `!help 2` zur nächsten Seite.

Unter **Chatbot → Langzeitwetten** die Annahme aktivieren und speichern. Die Regie legt pro Wette eine Frage, zwei bis sechs Optionen, Einsatzgrenzen und bei Bedarf einen Annahmeschluss fest. Nach Annahmeschluss bleibt die Wette gesperrt, bis die Regie sie auflöst oder abbricht. Die Ebene **Langzeitwetten** im Overlay-Studio zeigt bis zu drei laufende Wetten pro Seite, wechselt alle zehn Sekunden und blendet sich bei leerer Liste aus.

- `!langwetten` listet laufende Wetten, `!langwetten 3` zeigt Optionen und Einsätze für #3.
- `!langwette 3 2 50` setzt 50 Punkte auf Option 2 von #3. Auch `all`, `half` und `25%` funktionieren. Pro Kanal und Wette gilt ein verbindlicher Tipp. `!meinewetten` zeigt die eigenen laufenden Tipps.
- Moderation mit `!wettadmin create Wer gewinnt? | Rot | Blau`, optional mit ` | @2027-01-31T20:00:00+01:00` am Ende. `!wettadmin lock 3` sperrt, `!wettadmin resolve 3 2` erklärt Option 2 zum Gewinner und `!wettadmin cancel 3` erstattet alle Einsätze.

Der gesamte Pool geht anteilig an die Gewinner. Die Auszahlung rundet kumulativ in Reihenfolge der Einsätze ab. Ohne Gewinner oder bei nur einer belegten Option erhalten alle ihren Einsatz zurück. Die Wetten liegen zusammen mit den Buchungen in `data/chatbot-points.json`. Die letzten 20 Abschlüsse bleiben sichtbar.

Unter **Chatbot → Wünsche** lässt sich `!wunsch @TikTokName` aktivieren und der Preis einstellen (Standard 100 Punkte). Die Regie kann das TikTok-Profil öffnen und den Wunsch annehmen oder ablehnen. Annehmen schließt den Eintrag ab, die Quelle wechselt nur manuell. Bei Ablehnung erhält der Zuschauer den ursprünglich bezahlten Betrag zurück. Pro YouTube-Kanal und TikTok-Name ist jeweils ein Wunsch offen, insgesamt höchstens 100. Offene Wünsche und die zugehörigen Buchungen bleiben über Neustarts hinweg in `data/chatbot-points.json` erhalten.

Unter **Chatbot → Punkte & Spiele** sind die folgenden Spiele einzeln zuschaltbar und anfangs ausgeschaltet. Für die Live-Anzeige im Overlay die Chatbot-Ebene einblenden. Bei Chat-Ausgabe sendet der Bot für Raid, Abstimmung und Rätsel jeweils eine Startmeldung und ein gemeinsames Ergebnis.

- **Bosskampf** startet mit dem ersten gültigen Einsatz, etwa `!raid 50`. Auch zum Beitreten einen Einsatz angeben, etwa `!raid 10`. Ohne Zahl zeigt der Bot die Verwendung an. Pro Kanal ist ein Angriff möglich. Nightbot bündelt Beitrittsbestätigungen während der Runde. Jeder Punkt zieht dem Boss einen HP ab. Bei einem Sieg erhalten alle den doppelten Einsatz, bei Zeitablauf geht der Einsatz verloren. Wird der Raid deaktiviert oder der Bot gestoppt, werden die Einsätze erstattet.
- **Tagesbonus** mit `!daily` ab Mitternacht in Berlin abholen. `!streak` zeigt die Serie. Standardmäßig gibt es 50 Punkte plus 5 pro Folgetag bis maximal 80 Punkte ab Tag 7. Ein ausgelassener Tag setzt die Serie zurück.
- **Live-Abstimmung** mit Frage und drei Antworten speichern und bei verbundenem Bot über „Abstimmung starten“ öffnen. Pro Kanal zählt die erste gültige Stimme (`!vote 1`, `!vote 2` oder `!vote 3`). Die Regie entscheidet über die Umsetzung.
- **Buchstabensalat** mischt in einstellbaren Abständen ein Wort aus der eigenen Liste. Wer zuerst mit dem richtigen Wort antwortet, etwa `!wort Kamera`, gewinnt die eingestellten Punkte.

Unter **Chatbot → Restream & TikTok** lassen sich die folgenden Funktionen einzeln aktivieren. Sie sind anfangs ausgeschaltet und verwenden den gewählten Ausgabemodus, das Präfix und die Befehlsnamen des Bots.

- `!streamer`, `!uptime`, `!zuschauer`, `!queue` und `!next` zeigen die aktuelle Quelle, die Streamdauer, die TikTok-Zuschauerzahl, bis zu fünf Queue-Einträge und den nächsten Programmpunkt. Die optionale Ansage nennt die erste aktive Quelle und folgende Wechsel.
- Für PK-Wetten den TikTok-Webcast für Match-IDs und Ergebnisse verwenden. Bei 1:1-, 2:2-, 3er- oder 4er-Matches setzt `!wette 1 50` einmalig 50 Punkte auf die eigene Seite, `!wette 2 50` (bzw. `3`/`4` bei 3er/4er-Matches) auf eine Gegenseite. Der Einsatz wird sofort reserviert. Gewinner erhalten das Doppelte. Optional begrenzt die Annahmeschwelle (in Match-Minuten, `0` = gesamtes Match) den spätesten Wettzeitpunkt; nach ihrem Ablauf nimmt der Bot laufende Tipps still noch während einer kurzen Nachfrist (mindestens 5 Sekunden bzw. entsprechend dem Stream-Delay) an. Gleichstand, unvollständige Daten (auch Nullstände), Quellenwechsel, Abschalten und Neustart führen zur Erstattung. Fehlt das Ergebnis 30 Sekunden nach dem geplanten Ende, wird ebenfalls erstattet. Ohne Zeitangaben gilt eine Matchdauer von fünf Minuten ab Erkennung.
- Mit `!airdrop <Betrag>` können Chatbot-Admins jedem Kanal, der in den letzten zehn Minuten im laufenden Chat geschrieben hat, einmalig den angegebenen Betrag gutschreiben. Der Betrag muss eine positive ganze Zahl sein. Die auslösende Nachricht zählt erst für spätere Airdrops zur Aktivität.
- Ein neues Geschenk aus dem Orion-Geschenkfeed ab 1.000 TikTok-Coins öffnet standardmäßig 30 Sekunden lang den Coin-Regen. Mit `!claim` erhält jeder teilnehmende Kanal am Ende einmalig 25 Punkte. Weitere Geschenke während des Fensters starten keine zweite Runde. Schwelle, Dauer und Punkte sind einstellbar.

Unter **Chatbot** kannst du den Ausgabemodus, die Test-Allow-List und die Punktevergabe einstellen. Neue Befehle und Timer übernehmen auf Wunsch den globalen Ausgabemodus oder senden gezielt ans Overlay, in den YouTube-Chat oder an beide. Timer laufen bei verbundener Chat-Lesung. YouTube-Ausgaben nutzen das Chatbot-Quota-Budget.

Die Beispiele verwenden das Standardpräfix `!`. Kanalinhaber und Moderatoren starten Schätzrunden, Verlosungen und Gemeinschaftsziele. Das Quiz startet im Dashboard, damit die richtige Antwort erst bei der Auflösung sichtbar wird.

| Funktion | Start | Teilnahme |
| --- | --- | --- |
| Schätzrunde | `!schätzenstart 45 100 1 50` (Sekunden, Gewinn, Minimum, Maximum) | `!tipp 25`, die drei nächsten Tipps gewinnen |
| Quiz | **Chatbot → Chatspiele → Quiz starten** | `!antwort B`, jede richtige Antwort erhält den Gewinn, optional gibt es einen Schnellbonus |
| Verlosung | `!verlosungstart 45 100` (Sekunden, Punkte, optional Preisname) | `!los`, ein zufälliges Los gewinnt |
| Duell | `!duell @Name 100` | `!annehmen` durch den eingeladenen Zuschauer binnen 60 Sekunden |
| Gemeinschaftsziel | `!zielstart 1000` | `!spenden 50`, Stand mit `!ziel` |

`!rundeabbruch` beendet eine Schätzrunde, ein Quiz oder eine Verlosung. `!zielabbruch` gibt offene Zusagen frei. Punkte für das Gemeinschaftsziel werden bei Erreichen des Ziels gebucht. Unter **Punkte-Shop und Zielbelohnung** kannst du bis zu 150 Soundboard-Sounds und Overlay-Alerts anbieten. Zuschauer blättern mit `!shop` und `!shop 2`, suchen mit `!shop Applaus` nach Name oder Kürzel und öffnen mit `!shop 2 Applaus` die zweite Seite der Treffer. Mit `!einlösen <Name oder Kürzel>` lösen sie einen Artikel ein. Wenn `DASHBOARD_URL` gesetzt ist, enthält die Chatübersicht einen Link zur öffentlichen Liste unter `/shop`. Ein optionales Kürzel wird in der Shop-Liste neben dem Namen angezeigt. Ein Gemeinschaftsziel kann zusätzlich eine Szene aktivieren.

**Sound-Einlösungen.** Der Bot bestätigt den Start eines Sounds oder nennt beim Einreihen den Platz in der Warteschlange. Bis zu zehn Sounds einschließlich des laufenden Sounds werden der Reihe nach abgespielt. Bei voller Warteschlange, Abbruch oder Fehler gibt es die reservierten Punkte zurück. Zwischen Einlösungen desselben Zuschauers liegen mindestens zwei Sekunden. Der eingestellte Cooldown eines Artikels gilt für alle Zuschauer und für Name und Kürzel gemeinsam.

Der Bot fragt den Chat bei Aktivität nach einer Sekunde erneut ab, nach 15 Sekunden Ruhe spätestens nach 2,5 Sekunden. Bei Fehlern verlängert er die Wartezeit. Bestätigungen und Erstattungen haben beim Versand Vorrang vor normalen Spiel- und Infoantworten. Nightbot bündelt bis zu drei dieser Meldungen. Die eingestellten Sendepausen und Anbieterlimits gelten weiterhin.

Die **Punkteverwaltung** zeigt beim Auswählen eines Zuschauers seine letzten 100 Buchungen. Der Verlauf wird zusammen mit den Punkteständen gespeichert und beginnt ab Einführung der Funktion. Fehlgeschlagene oder beim Neustart noch offene Belohnungsbuchungen werden erstattet.

## Overlays & Studio

RELAY provides two chat rendering modes:

- **Canvas (Default):** `@napi-rs/canvas` renders transparent RGBA frames fed
  into `ffmpeg` via `pipe:3`. Supports bubbles/panel/minimal styles, emojis,
  tier badges, chat statistics, **Broadcast Status Banner** (LIVE indicator,
  handle, viewer count with `👥`, and uptime), **Queue Bar**, and **Now-Playing
  Music Banner** without restarting RTMP.
- **drawtext (Fallback):** Writes chat to a text file reloaded by `ffmpeg`.

The **Overlay Studio** renders the full stage server-side from unsaved drafts
(`POST /api/overlays/studio.png`), supporting drag-and-drop positioning, resize
handles, snap guides, undo/redo, JSON preset import/export, **Overlay Scenes**
(`data/scenes.json`), **Logo Overlay** (`pipe:4`), and global **Video Layout**
scaling/cropping (9:16 / 16:9 / 1:1).

**Orion-Live-Statistik** lässt sich im Overlay-Studio über **+ Orion-Statistik**
oder als Vorlage (**Orion-Kompaktleiste**, **Orion-Seitenleiste**) hinzufügen.
Mit **Beispieldaten** kannst du die Karte vor dem Speichern positionieren und
konfigurieren: Layout (**Kachel-Raster**, **Kompakt-Leiste**, **Vertikale Liste**),
Spaltenzahl, Auswahl & Reihenfolge der Kennzahlen, hervorgehobener Wert,
kompakte Zahlen (`46,3k`), eigener Kopfzeilen-Titel sowie Schalter für Kopfzeile,
Kanal-Handle, LIVE-Indikator und Trennlinien. Im Stream erscheint sie nur, wenn
Orion den aktuellen TikTok-Kanal live erfasst. Zusätzlich stehen die Werte über
`{{orion_viewers}}`, `{{orion_peak}}`, `{{orion_likes}}`, `{{orion_chats}}`,
`{{orion_gifts}}` und `{{orion_diamonds}}` in allen Text- und Karten-Ebenen bereit.
Eine Geschenkserie kann mehrere Events auslösen.

RELAY fragt dafür alle 15 Sekunden `GET /v1/live/snapshot` ab. Der Orion-Key
braucht `sessions:read` und Zugriff auf den Kanal. RELAY verwendet die erste
Orion-URL mit eigenem Key aus Einnahmen, Online-Monitor oder Chat. Alternativ
kannst du `RELAY_ORION_TOKEN` für die serverseitige Orion-Adresse setzen.
Der Einnahmen-Monitor darf ausgeschaltet bleiben. Ohne aktive Statistik-Ebene
entfallen die Abfragen. Bei Pausen, Kanalwechseln oder Abruffehlern blendet
RELAY die Karte aus.

**Queue in Chat Overlay:** Displays `Streamer 1 → Streamer 2 → active → Streamer 3 …`
in the panel or status bar and updates live without restarting the sink.

**Live Chat & Webcast Transport Chain:**
- **Primary (`DirectWebcastClient`, `tiklive/core`):** Connects directly to TikTok WebSocket endpoints without any signing server or API key, using the `roomId` resolved from TikTok SSR profile HTML (`/@handle` → `/@handle/live`) + `webcast/room/info`. When a TikTok account cookie file is present, session cookies are merged directly into the TikTok WebSocket upgrade headers (helpful for 18+ streams without sending cookies through a third-party signer).
- **Deprecated Legacy Fallback (`tiktok-live-connector`):** Only invoked when `tiklive` lacks a `roomId` or fails to connect (for example on strict 18+ rooms), using EulerStream (or a self-hosted `SIGN_API_URL` / `SIGN_API_KEY`) with anonymous fallback, exponential retry backoff, and shared daily quota cooldowns.
- **External Chat API (`CHAT_API_URL`):** Polls optional REST chat endpoints alongside WebSocket events with deduplication, in-flight guards, and failure backoff.

---

## Playback, Regie Queue & Playlists

RELAY uses a **unified playback system**: streamers, local videos,
pause/startup screens, and saved playlists all run through the active **Regie
Queue** (`__regie__`, persisted in `data/queue.json`). The `PlaybackTransport`
bar in the cockpit and across sub-pages controls this single active player:

- **Transport:** `⏮ Previous`, `▶/❚❚ Play/Pause/Resume`, `⏭ Next`, `⏹ Stop`,
  **Hold** (pauses auto-advance without losing the active entry), **Loop**
  (`off` → `all` → `one`), and **Seek** (slider + `−10s`/`+10s`) for local videos.
- **Video Pause & Resume:** Pausing a local video preserves its file and exact
  playback timestamp; resuming continues from that position while keeping the
  YouTube sink and overlays running seamlessly.
- **Consistent Enqueue Actions:** `▶ Sofort` (play now), `+ Nächstes` (play
  next), and `+ Queue` (append) are available uniformly across the Cockpit,
  Streamers, Media, Playlists, and Discovery views.
- **Playlists as Templates:** Saved playlists can be managed in `/playlists` and
  loaded (`replace` including `wrap` and `youtube_key`, or `append`) directly
  into the Regie Queue.

Local videos live under `data/media/` (gitignored) as `file:filename.mp4`.
Supported formats: MP4, WebM, MOV, MKV, and M4V.

---

## Soundboard & Audio

Under **Soundboard**, you can trigger SFX pads and a background music bed mixed
as a 48 kHz stereo PCM stream (`pipe:5`) directly into the YouTube sink:

- **Ducking:** Optional `sidechaincompress` ducking lowers music when stream
  audio is active.
- **Multi-File Upload Queue:** Upload multiple audio files concurrently into
  `data/sounds/`.
- **Now-Playing Overlay:** Displays the currently playing music track in the
  live canvas overlay, configurable in the Overlay Studio.
- **Audio Processing:** Global normalization (`off`, `dynaudnorm`, `loudnorm`),
  gain (`dB`), and silence detection (`silencedetect`).

---

## Earnings

Der Einnahmen-Monitor liest Orion-Analytics und Geschenk-Events. Beträge in EUR und USD sind für importierte historische Daten verfügbar. Sobald ein Zeitraum auch neue Orion-Geschenke enthält, zeigt RELAY für die Gesamtsumme die gesammelten Geschenk-Diamanten an. Der Verlauf liegt in `data/earnings-history.json` (90 Tage, maximal 4.000 Punkte).

```dotenv
EARNINGS_ENABLED=true
EARNINGS_SOURCE_URL=https://orion.positronium.dev/v1
RELAY_ORION_TOKEN=your-key
EARNINGS_REFRESH_SECONDS=300
EARNINGS_PERIOD=today
EARNINGS_VIEW=detailed
```

Supported overlay placeholders: `{period}`, `{net}`, `{gross}`, `{coins}`,
`{gifts}`, `{gifters}`, `{session_net}`, `{session_gross}`, `{session_coins}`,
`{viewers}`, `{followers}`, `{live}`, `{top_gift}`, `{top_gifter}`,
`{display_name}`, `{last_seen}`, `{name}`, `{username}`, `{currency}`, `{queue}`.

---

## Online Monitor

Unter **Einstellungen → Online-Monitor → Quelle** wählst du **Orion mit TikTok-Fallback**. Orion liefert den Status freigegebener, aktiv überwachter Streamer. TikTok prüft die übrigen Kanäle. Wenn beide Abfragen scheitern, bleibt der letzte bekannte Status sichtbar.

Für Orion braucht RELAY einen HTTPS-Endpunkt und einen Orion-Key mit `streamers:read`, `sessions:read` und `events:read` für die benötigten Streamer. Trage `https://orion.positronium.dev/v1` und den neuen Key in den jeweiligen Einstellungen ein oder hinterlege `RELAY_ORION_TOKEN` serverseitig. `RELAY_ORION_URL` kann die Standardadresse ersetzen. Die Chat-API verwendet dieselbe Orion-URL. Chat und Geschenke teilen sich bei gleichem Orion-Key und TikTok-Handle einen SSE-Stream zur aktiven Session. Bei einem Verbindungsabbruch setzt RELAY am letzten empfangenen Ereignis fort. Die Einnahmen-Summen werden weiterhin über die Analytics-Endpunkte aktualisiert.

Für Online-Status per Webhook trägst du in Orion unter **Webhooks** die öffentliche HTTPS-URL deiner RELAY-Instanz mit dem Pfad `/api/orion/webhook` ein und abonnierst `streamer.live` und `streamer.offline`. Hinterlege das Orion-Signatursecret als `RELAY_ORION_WEBHOOK_SECRET` auf dem RELAY-Server, starte RELAY neu und sende in Orion einen Test-Ping. Orion und RELAY müssen die gleichen TikTok-Handles überwachen.

Mit eingerichtetem Secret übernimmt RELAY Statuswechsel direkt. Für Orion erfolgt der REST-Abgleich beim Start, beim manuellen Aktualisieren und bei üblichem Prüfintervall etwa alle fünf Minuten. Für Kanäle ohne gültigen Orion-Status bleibt der TikTok-Fallback im eingestellten Prüfintervall aktiv. Bei leerem Secret nutzt RELAY das konfigurierte REST-Prüfintervall auch für Orion.

**Matchanzeige und PK-Wetten** verwenden bei Orion den direkten TikTok-Webcast. Historische Chatdateien lassen sich weiterhin für Replays importieren.

Supports three preferred-streamer modes via
`online.preferred_auto_mode`:
- `off`: manual start only.
- `idle_only`: automatically starts the highest-priority online `preferred`
  streamer **only when RELAY is pure `idle`** (never interrupts running
  streams, playlists, queue items, or manual screens).
- `takeover` (legacy `ONLINE_AUTO_SWITCH_PREFERRED=true`): takes over from
  lower-priority/non-preferred streams and restores the previous target once
  finished.

---

## REST API

All `/api` routes are protected when a password, API token, or API key is
configured. Full OpenAPI 3.1 specification: `docs/openapi.json` (`GET /api/openapi.json`).

```bash
npm run openapi:generate
npm run openapi:check
```

Details: [`docs/OPENAPI.md`](docs/OPENAPI.md).

<details>
<summary>Auth</summary>

| Method | Endpoint                        | Description                     |
| ------ | ------------------------------- | ------------------------------- |
| `POST` | `/api/auth/login`               | `{ password }` → session cookie |
| `GET`  | `/api/auth/methods`             | Available login methods         |
| `POST` | `/api/auth/telegram/request`    | Telegram token + deep link      |
| `POST` | `/api/auth/telegram/check`      | Verify approval, set cookie     |
| `POST` | `/api/auth/logout`              | End session                     |
| `GET`  | `/api/auth/sessions`            | Active sessions                 |
| `POST` | `/api/auth/sessions/:id/revoke` | Revoke a session                |
| `POST` | `/api/auth/sessions/revoke-all` | Revoke all sessions             |
| `GET`  | `/api/auth/me`                  | Current auth status             |

</details>

<details>
<summary>Streamers, Media, YouTube, Earnings & Status</summary>

| Method   | Endpoint                                 | Description                       |
| -------- | ---------------------------------------- | --------------------------------- |
| `GET`    | `/api/streamers`                         | List streamers & live status      |
| `POST`   | `/api/streamers` / `/bulk`               | Create or bulk-add streamers      |
| `PUT`    | `/api/streamers/:id`                     | Update streamer                   |
| `DELETE` | `/api/streamers/:id`                     | Delete streamer                   |
| `POST`   | `/api/streamers/:id/start` / `stop`      | Start or stop stream              |
| `GET`    | `/api/status`                            | Full system status                |
| `GET`    | `/api/media` / `POST /api/media/upload`  | List or upload local videos       |
| `GET`    | `/api/preview.ts`                        | Live MPEG-TS preview              |
| `GET`    | `/api/youtube/status` / `/broadcasts`    | YouTube status & broadcasts       |
| `PUT`    | `/api/youtube/automation`                | Configure YouTube automation & templates |
| `POST`   | `/api/youtube/metadata/preview`          | Render modular title/description preview |
| `POST`   | `/api/youtube/broadcasts`                | Create & bind broadcast           |
| `GET`    | `/api/earnings` / `/history`             | Earnings status & history         |
| `GET`    | `/api/events`                            | SSE stream (status, queue, logs)  |

</details>

<details>
<summary>Playback, Regie Queue & Playlists</summary>

| Method   | Endpoint                            | Description                                |
| -------- | ----------------------------------- | ------------------------------------------ |
| `GET`    | `/api/playback`                     | Unified playback state                     |
| `POST`   | `/api/playback/play`                | Start or resume playback                   |
| `POST`   | `/api/playback/pause` / `resume`    | Pause/resume (retains video position)      |
| `POST`   | `/api/playback/hold` / `release`    | Hold/release auto-advance                  |
| `POST`   | `/api/playback/next` / `previous`   | Step to next or previous entry             |
| `POST`   | `/api/playback/stop`                | Stop playback                              |
| `POST`   | `/api/playback/seek`                | Seek active local video                    |
| `POST`   | `/api/playback/loop`                | Set loop mode (`off`/`all`/`one`)          |
| `POST`   | `/api/playback/enqueue`             | Enqueue (`now`/`next`/`end`)               |
| `POST`   | `/api/playback/queue-from-playlist` | Load playlist into queue (+ optional play) |
| `GET`    | `/api/queue` / `/api/queue/history` | Read queue & playback history              |
| `GET`    | `/api/playlists`                    | List playlist templates                    |
| `POST`   | `/api/playlists/:id/play`           | Load playlist into queue and start         |
| `POST`   | `/api/screens/:type/start` / `stop` | Show/hide manual startup or pause screen   |
| `POST`   | `/api/system/restart-sink`          | Restart YouTube sink                       |
| `POST`   | `/api/system/refresh`               | Refresh source URL                         |

</details>

<details>
<summary>Soundboard, Program, Automations, Scenes, Discovery, Overlays & Logs</summary>

| Method        | Endpoint                               | Description                               |
| ------------- | -------------------------------------- | ----------------------------------------- |
| `GET` / `PUT` | `/api/settings`                        | Read/update global settings               |
| `GET` / `POST`| `/api/api-keys`                        | Manage scoped API keys                    |
| `GET` / `POST`| `/api/soundboard` / `/api/soundboard/*`| Manage, play, and stop sounds/music       |
| `GET` / `POST`| `/api/program/*`                       | TV program planner slots, EPG & fillers   |
| `GET` / `POST`| `/api/automations`                     | Visual node-based automation workflows    |
| `GET` / `POST`| `/api/rtmp/*`                          | External RTMP ingest endpoint & status    |
| `GET` / `POST`| `/api/scenes` / `/:id/activate`        | Manage & activate overlay scenes          |
| `GET` / `POST`| `/api/discovery/*`                     | Trending, search, following, zapper       |
| `GET`         | `/api/overlays/preview.png`            | Live chat overlay PNG (`ETag`)            |
| `GET` / `PUT` | `/api/overlays/layers`                 | Manage Ebenen Pro multi-layer overlays    |
| `POST`        | `/api/overlays/studio.png`             | Render Studio preview from draft          |
| `PUT`         | `/api/overlays`                        | Save global overlays                      |
| `GET`         | `/api/preview/program.ts`              | Composited PGM preview (`tee` tap)        |
| `POST`        | `/api/chat/test`                       | Inject test chat message                  |
| `GET`         | `/api/logs?limit=200&level=warn&q=...` | Query log ring buffer                     |
| `GET`         | `/api/metrics?format=prometheus`       | JSON or Prometheus/OpenMetrics metrics    |
| `GET`         | `/health`                              | Public health check                       |

</details>

---

## Deployment

### Wechsel vom Silvester-Special auf v0.81.1

Beide Special-Versionen können direkt auf `v0.81.1` wechseln. Sichere vor dem
Update `config/` und `data/`, wenn du die Silvester-Konfiguration behalten
möchtest. Beim ersten Start entfernt RELAY die Silvester-Effekte, den
Jahreswechsel-Countdown und die Raketen-Balken aus den Einstellungen und
gespeicherten Szenen. Die zugehörigen Chatbot-Einstellungen entfallen.
Die aktive Szene, übrige Ebenen und bereits gebuchte Punkte bleiben erhalten.
Ein späterer Wechsel zurück zum Special stellt entfernte Ebenen nur mit
der Sicherung wieder her.

### nginx-proxy & Let's Encrypt

```bash
cp docker-compose.override.example.yml docker-compose.override.yml
# Configure VIRTUAL_HOST, LETSENCRYPT_HOST, and email
docker compose up -d --build
```

Production runs at `relay.positronium.dev`. With HTTPS, set `SECURE_COOKIES=true`.

### Security Checklist

1. Enable `DASHBOARD_PASSWORD` or Telegram login when exposed beyond localhost.
2. Keep stream keys in environment variables, never in Git.
3. Terminate TLS at a reverse proxy with `SECURE_COOKIES=true`.
4. Never expose relay ports `12345`/`12346` publicly.
5. Never commit `.env`, `config/streamers.yml`, `config/settings.yml`, `data/`, or `logs/`.
6. Container runs as UID/GID 1001 with `no-new-privileges`.

---

## Operations & Monitoring

### Health & Metrics

`GET /health` is public. `GET /api/metrics` returns JSON counters and
`GET /api/metrics?format=prometheus` exports Prometheus/OpenMetrics text format.

Die Diagnose zeigt die Laufzeitwerte aus `/api/metrics` unter `runtime`.
Prometheus verwendet dieselben Namen mit dem Präfix `relay_`.

- `event_loop_delay_p99_ms` misst das 99. Perzentil der Timer-Abstände im
  Hauptthread über fünf Sekunden. Der Messzyklus beträgt 20 ms.
- `compositor_frame_ms` ist die mittlere Verarbeitungszeit pro ausgegebenem Bild
  im letzten Messintervall (üblicherweise 250 ms), ohne Wartezeit auf FFmpeg.
- `compositor_av_skew_ms` vergleicht die getaktete Video- und Audiodauer der
  aktuellen Sink-Sitzung. Positive Werte bedeuten Videovorlauf.
- `compositor_delay_bytes` erfasst die gepufferten Rohdaten.
- `compositor_frames_dropped_total`, `compositor_frames_held_total` und
  `compositor_audio_underruns_total` zählen verworfene Bilder, wiederholte
  Bilder einschließlich Schwarzbild und Audio-Unterläufe seit Worker-Start.

### Backup & Restore

```bash
scripts/backup.sh                        # -> backups/relay-<timestamp>.tar.gz
scripts/restore.sh backups/relay-....tar.gz
```

Backs up `config/` and `data/` (excluding `data/sessions.json` and transient
overlay files) with mode `0600`.

### Log Rotation

- **Built-in (Default):** `logs/relay.log` rotates automatically when exceeding
  `LOG_FILE_MB` (default `20` MB) to `relay-<n>.log` (up to `LOG_FILES`, default
  `5`); `SIGUSR1` is also supported for external `logrotate`.
- **Docker:** `docker-compose.yml` caps the `json-file` driver at 10 MB × 3 files.

---

## Development

Prerequisites:

- Node.js **22.24.0+** (recommended: 22.x / 24.x LTS)
- `ffmpeg` and `yt-dlp` in `PATH` (or `FFMPEG_BIN`/`YTDLP_BIN`)

```bash
npm ci
cp .env.example .env
npm run dev          # Backend on :3000
npm run dev:web      # Vite on :5173, proxies /api -> :3000
```

Production build and checks:

```bash
npm run build             # tsc + vite
npm run check             # Typecheck + Vue-Typecheck + ESLint + OpenAPI-Check + Tests
npm test                  # Vitest
npm run test:e2e:install  # Install Playwright Chromium (once)
npm run test:e2e          # Mobile/A11y E2E tests
```

Accessibility checklist: [`docs/ACCESSIBILITY.md`](./docs/ACCESSIBILITY.md).

---

## Troubleshooting

- **EADDRINUSE:** Another process is using `RELAY_PORT`/`RELAY_PORT+1` or `SERVER_PORT`.
- **yt-dlp 403 / "not live":** Refresh the TikTok session cookie, verify the handle, and keep `yt-dlp` updated. RELAY automatically falls back to TikTok profile SSR (`/@handle` → `/@handle/live`) and `webcast/room/info` when `api-live/user/room` returns an empty response.
- **Chat on 18+ streams / legacy EulerStream fallback:** `WebcastLiveRoomClient` now connects primarily via sign-server-free `tiklive/core` (`DirectWebcastClient`) and forwards local TikTok session cookies directly to TikTok. If an 18+ stream still rejects direct WebSocket connections, make sure a TikTok account is signed in under **Settings → TikTok Accounts**, configure `CHAT_API_URL`, or set `SIGN_API_URL` / `SIGN_API_KEY` for the deprecated EulerStream fallback.
- **Multiple TikTok Accounts:** Add sessions under **Settings → TikTok Accounts** and optionally assign a dedicated account per streamer in the **Streamer Editor**.
- **Missing Dashboard:** Run `npm run build:web` (handled automatically in Docker builds).
- **High CPU:** Use `video_mode: copy`, lower resolution/FPS, or use hardware encoding (`VIDEO_ENCODER=auto`).
- **Missing Overlays:** Docker includes fonts; locally install `font-dejavu` or set `OVERLAY_FONT`.
- **Pause screen not animated:** Animated SVGs render as a static image; use WebM, GIF, or MP4.
- **Log rotation:** `logs/relay.log` rotates automatically via `LOG_FILE_MB` / `LOG_FILES` (or `SIGUSR1`).

---

## Design Decisions

- **YAML over LowDB:** Human-readable, atomically written configuration.
- **Canvas + drawtext:** Native `@napi-rs/canvas` engine for chat, broadcast, music, and queue overlays; `drawtext` as lightweight fallback.
- **Always re-encoded Sink:** CBR with filler frames and monotonic timestamps is far more resilient for YouTube RTMP than `-c copy`, especially across source switches and reconnects.
- **End-to-end TypeScript:** Backend, shared types, Vue 3 dashboard, and server-side Canvas preview.
- **Modern stack:** Fastify 5, Zod 4, Vue 3.5, Vite 7, Node 22 LTS.

---

## License

MIT – see [LICENSE](./LICENSE).
