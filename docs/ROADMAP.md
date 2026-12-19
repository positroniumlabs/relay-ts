# RELAY Roadmap

Aktuelle Version: **0.71.2**

Frühere Meilensteine (bis v0.36.2) befinden sich im Archiv unter [docs/archive/ROADMAP.md](./archive/ROADMAP.md).

## Abgeschlossene Meilensteine (v0.37 – v0.71)

- **v0.37 – v0.44:** Discovery-Panel & Zapper, TikTok-Sessions pro Streamer (#95), Musik-Soundboard über `pipe:5` (#96), zentrale Abspielsteuerung (#94) und Industrial-Broadcast-Workbench-Redesign.
- **v0.45 – v0.65:** Overlay-System v2 (Ebenen Pro), Theme-Presets, Countdown-Steuerung, semantische Automations-Nodes (#99), TikTok-Resolver-Härtung (Profile/Live-SSR-Fallback).
- **v0.66 – v0.67:** `DirectWebcastClient` (`tiklive/core`) als primärer sign-server-freier Webcast-Transport (#120), Blizzard-API-Integration inkl. `wow_hud` / `wow_model` Overlays (#121), TokTracker-Chatlog-Replay (#118).
- **v0.68 – v0.70:** Modularisierte Telegram-Bot-v2-Architektur inkl. Webhooks & Forum-Topics (#122), konfigurierbares AutoLive-Subsystem mit `off | assist | semi | full` (#116), verbesserte Offline-Cache-Behandlung.
- **v0.71.0 (P2):** Modularisierung von `src/api/openapi.ts` (#123) und `src/core/youtube/service.ts` (#124); Kern-Implementierung von TV-Programm-Planer (`src/core/program/`, `/api/program/*`, #114) und Multi-View (`src/core/multiview/`, `/api/multiview/*`, #111).
- **v0.71.1 (P3):** OpenAPI-Typgenerierung (`npm run api:types`, #125), Entfernung ungenutzter Deprecated-Overlay-Schemas (#128), Wiki-Sync-Workflow (#104), Battle-/Match-Overlay-State (#119), Architektur-Reviews für `supervisor.ts` und `compositor.ts` (#126, #127) und `README.md`-Aktualisierung (#112).
- **v0.71.2 (P4):** Vitest-Isolation aktiviert (`isolate: true`, #129), `read_only: true` + `tmpfs` in `docker-compose.yml` (#131) und diese neue `docs/ROADMAP.md` (#100).

## Nächste Schritte (Follow-ups)

- **TV-Programm-Planer (#114):** Timeline-GUI & EPG-Anzeige im Dashboard sowie direkte Laufzeit-Kopplung an `Supervisor` / `AutomationEngine`.
- **Multi-Slot / Splitscreen (#111):** `FrameMixer` im `CompositorEngine` (`src/core/relay/`) auf Basis von `computeSlotRects` / `mixSlotAudioPcm` sowie Dashboard-Slot-Steuerung.
- **Battle-/Match-Overlay (#119):** Live-Feed-Anbindung (TokTracker / Live-Room) und Canvas-Renderer-Ebene.
- **Dokumentation (#104, #112):** Weitere Kapitel nach `docs/wiki/` spiegeln und aktuelle Dashboard-Screenshots unter `docs/screenshots/` erneuern.
- **Supervisor-/Compositor-Zerlegung (#126, #127):** Schrittweise Extraktion gemäß [docs/ARCHITECTURE_REVIEWS.md](./ARCHITECTURE_REVIEWS.md).
