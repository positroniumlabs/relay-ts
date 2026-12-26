# RELAY Wiki

<img src="../../src/web/public/logo.svg" width="72" height="72" alt="RELAY" />

Willkommen im **RELAY**-Wiki (Stand: **v0.75.1+**).

**RELAY** ist ein Node.js/TypeScript-Restreamer (**TikTok-Live → interner MPEG-TS-Relay / OBS-Compositor → ffmpeg-Sink → YouTube**) mit Vue-3-Dashboard im Industrial-Broadcast-Workbench-Design.

```mermaid
flowchart LR
    TT["TikTok Live / Medien"] --> SRC["TikTokSource / PauseScreen"]
    SRC --> COMP["CompositorEngine (rawvideo / s16le)"]
    SRC --> RELAY["MpegTsRelay / DelayBuffer"]
    COMP --> SINK["YouTubeSink (RTMP)"]
    RELAY --> PREV["Live-Vorschau / Recording / Fanout"]
    SINK --> YT["YouTube Live"]
```

## Kapitel

### Grundlagen & Betrieb
- **[Architektur & Signalfluss](Architektur)** – Medienpfade, OBS-Compositor, feste Sink-Pipes, Encoder und Laufzeit-Invarianten
- **[Installation & Betrieb](Installation-und-Betrieb)** – Voraussetzungen, Konfiguration, systemd-Deployment, Node-Updates und Logs

### Regie & Automatik
- **[TV-Programm-Planer](TV-Programm-Planer)** – Wochen-Timeline (Mo–So), Konflikt-/Lückenprüfung, Filler, Prioritätskette und Auto-Return
- **[AUTOLIVE](AutoLive)** – Vollautomatische Stream- & YouTube-Steuerung (`off`, `idle_only`, `takeover`, `assist`)
- **[MultiView / Splitscreen](MultiView)** – Bis zu 4 parallele TikTok-Lives (`split_h`, `split_v`, `pip`, `grid_4`), Audio-Mixer & Live-Swap ohne Sink-Neustart
- **[Overlays, Szenen & Audio](Overlays-und-Audio)** – Chat-, Logo-, Clock- und Einnahmen-Overlays, Szenen, Soundboard, Audio-Normalisierung und Video-Layout

### Integrationen, API & Hilfe
- **[YouTube & Telegram](YouTube-und-Telegram)** – Übersicht · [YouTube-Setup (Detail)](YouTube-Setup) · [Telegram-Bot (Detail)](Telegram-Bot)
- **[API, Automationen & Webhooks](API-und-Automationen)** – REST-API, Auth & Scopes, Automation-Flows, IF-Conditions, Scheduler, Webhooks, Prometheus & MCP
- **[Troubleshooting](Troubleshooting)** – Typische Probleme (TikTok-Cookies, Encoder-Fallback, DTS/RTMP-Fehler, Speicherbudget) und Monitoring

> **Hinweis:** Technische Repo-Artefakte wie [`AGENTS.md`](https://github.com/positroniumlabs/relay-ts/blob/main/AGENTS.md) und [`docs/openapi.json`](https://github.com/positroniumlabs/relay-ts/blob/main/docs/openapi.json) bleiben verbindlich im Repository. Änderungen unter `docs/wiki/` werden per GitHub-Actions-Workflow automatisch in dieses Wiki gespiegelt.
