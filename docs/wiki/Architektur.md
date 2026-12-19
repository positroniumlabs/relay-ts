# Architektur & Signalfluss

RELAY trennt Quellen-Lifecycle und RTMP-Ausgabe konsequent, sodass Quellenwechsel, Reconnects, lokale Videos und Pausenbildschirme ohne RTMP-Abbruch zu YouTube laufen.

> **Siehe auch:** [Home](Home) · [Installation & Betrieb](Installation-und-Betrieb) · [Architektur-Review (Repo)](https://github.com/positroniumlabs/relay-ts/blob/main/docs/ARCHITECTURE_REVIEWS.md)

---

## Zwei Medienpfade

```text
TikTok → yt-dlp → TikTokSource (ffmpeg) ──► CompositorEngine (rawvideo/s16le) ──► YouTubeSink (pipe:0/pipe:6) → RTMP
                         │                                                                ▲
                         └──────────────► MpegTsRelay / DelayBuffer (Preview, Fanout)     │
                                                                                          │
                     PauseScreen ────────► CompositorEngine + MpegTsRelay ────────────────┘
```

1. **OBS-Compositor (`CompositorEngine` / `worker-compositor.ts`)**
   - `TikTokSource` und `PauseScreen` liefern dekodiertes `rawvideo` (`yuv420p` in Zielauflösung/FPS) und `s16le` PCM (`48 kHz`, Stereo) über zwei lokale TCP-Ports an den Compositor-Worker.
   - Der Compositor taktet den `YouTubeSink` driftkompensiert mit `1000/fps` ms (`pipe:0`) und `20` ms (`pipe:6`, `3840` Bytes) und hält bei Quellenwechsel oder Stall den letzten Frame bzw. füllt Stille.
   - Optionales `delay_buffer.size > 0` verzögert Video und Audio gekoppelt im Compositor. Die Kapazität wird in `src/shared/compositor-budget.ts` gegen `delay_buffer.compositor_max_mib` (Standard `3072 MiB`) geprüft.
2. **MPEG-TS-Relay (`MpegTsRelay` / `DelayBuffer`)**
   - Bedient die Live-Vorschau (`GET /api/preview.ts`, read-only Tap), Aufnahmen und Secondary-Sinks.
   - Glättet Bursts auf ~150 ms und baut überschüssige Puffer-Latenz per `delay_buffer.catchup_rate` (Standard `1.01`) ab.

---

## Feste Sink-File-Deskriptoren

Die Pipes am `YouTubeSink` sind fest verdrahtet, damit Overlays unabhängig voneinander aktiviert werden können, ohne Deskriptoren zu verschieben:

| FD | Inhalt |
| --- | --- |
| `pipe:0` | Compositor-Video (`rawvideo` `yuv420p`) |
| `pipe:3` | Chat-Canvas-Overlay |
| `pipe:4` | Logo-Overlay (einmaliger Write + EOF mit `repeatlast=1`) |
| `pipe:5` | Musik-Soundboard (`s16le` PCM, 48 kHz, Stereo) |
| `pipe:6` | Compositor-Audio (`s16le` PCM, 48 kHz, Stereo) |

---

## Video-Encoder & Stabilisierung

- `video.encoder`: `auto` | `libx264` | `h264_qsv` | `h264_nvenc` | `h264_amf` (Standard `auto`).
- Beim Start liest RELAY die ffmpeg-Encoder-Liste und prüft jeden Hardware-Encoder per kurzem Testencode inklusive Laufzeit-Argumenten. `auto` wählt **NVENC → QSV → AMF**; bei fehlendem Treiber/Gerät fällt RELAY mit Warnung auf `libx264` zurück.
- `video.tune`: `zerolatency` | `film` | `animation` | `off` (Standard `zerolatency`).
- `source.reencode`: `off` | `always` | `on_reconnect` (Standard `on_reconnect`). Erzwingt nach einem Reconnect einen IDR-Keyframe, um Mid-GOP-Fehler am Sink zu vermeiden.
- **RTMP-Härtung:** striktes CFR (`-fps_mode cfr`), 2-s-IDR-Keyframes, `-avoid_negative_ts make_zero`, `-max_interleave_delta 0`, `-tcp_nodelay 1 -rw_timeout 15000000`. Gehäufte DTS-Fehler (≥ 10 in 15 s) lösen einen kontrollierten Sink-Neustart aus.

---

## Wichtige Module

| Pfad | Aufgabe |
| --- | --- |
| `src/core/supervisor/supervisor.ts` | Zentrale Zustandsmaschine, Start/Stop, Pause, Reconnect, Settings |
| `src/core/supervisor/playlist-controller.ts` | Playlists, Timer, Kanalwahl und Auto-Advance |
| `src/core/supervisor/queue-controller.ts` | Persistente Regie-Queue (`data/queue.json`, synthetisch `__regie__`) |
| `src/core/program/` | TV-Programm-Planer (`schema.ts`, `store.ts`, `engine.ts`, `controller.ts`) |
| `src/core/relay/` | Compositor, Worker, MPEG-TS-Relay und DelayBuffer |
| `src/core/source/` | TikTok-Resolver, Webcast-Clients (`tiklive` primär, `tiktok-live-connector` Fallback) |
| `src/core/sink/` | YouTube-Sink & ffmpeg-Kommandoaufbau |
| `src/core/overlays/` | Chat-Canvas, Logo-Engine, Pause-/Startbildschirm, Szenen (`data/scenes.json`) |
| `src/core/automations/` | Workflow-Engine & IF-Conditions (`data/automations.json`) |
| `src/core/scheduler/` | Zeitplan-Scheduler (`data/schedules.json`) |
| `src/core/youtube/` | Google OAuth, Token-Store und YouTube-API-Client |
| `src/core/telegram/` | Telegram-Login-Bot, WebApp & Benachrichtigungen |
| `src/api/` | Fastify-Routen, Auth, API-Keys, SSE & OpenAPI |
| `src/web/src/` | Vue-3-Dashboard |

---

## Zentrale Laufzeit-Invarianten

- Der **YouTube-Sink bleibt bei Quellenwechseln und Pausen bestehen**.
- Eine niedrige Quell-Bitrate ist nur eine Warnung (max. einmal/Minute); ein Neustart erfolgt erst bei echtem Daten-Stall.
- Der Quell-Raten-Watchdog nutzt 30 s Warmup, 10-s-Fenster und 3 schlechte Messungen in Folge.
- `pause.max_minutes` begrenzt nur automatische Offline-Pausen, nie manuelle Screens.
- Status-Snapshots (2-s-Timer) werden nur erzeugt und gesendet, wenn mindestens ein Dashboard verbunden ist.
- Dashboard-Timer pausieren automatisch bei `document.hidden` und aktualisieren sofort bei Rückkehr.
