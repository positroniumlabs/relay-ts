## Ziel

`README.md` sowie die eingebetteten Screenshots unter `docs/screenshots/` auf den aktuellen Stand der Codebasis (v0.59+) bringen, damit Funktionsumfang, Architektur, API-Referenz und visuelle Oberfläche wieder vollständig der Realität entsprechen.

## Ist-Zustand & Lücken

- **Screenshots (`docs/screenshots/*.png`, Stand 30.11.):**
  - `dashboard.png`, `mobile-dashboard.png`, `overlay-studio.png`, `playlists.png`, `streamers.png` und `settings.png` zeigen noch die ältere UI vor den jüngsten Updates (Cockpit-UX-Overhaul #109, Programmvorschau #110, Ebenen Pro & Overlay-Studio-Migration, Automations-Builder, Soundboard-/Media-Erweiterungen).
  - Neue zentrale Views wie **Automationen**, **Discovery Zapper**, **Soundboard**, **YouTube** oder **Stream-Deck** fehlen in den Screenshots bzw. der Übersicht komplett.
- **Architektur & Pipeline (`README.md`):**
  - Abschnitt *Architecture* beschreibt noch primär den älteren MPEG-TS-Relay-Pfad, während produktiv der taktgebundene **OBS-Compositor** (`CompositorEngine`, `rawvideo`/`s16le`) und der `tee`-Program-Tap für die Dashboard-Vorschau (#110) laufen.
- **Fehlende / veraltete Feature-Dokumentation:**
  - **Ebenen Pro & Dynamische Overlay-Medien:** Multi-Layer-Engine (Text, Widgets, Goal-Bars, GIFs/Animationen, Template-Variablen, Live-Updates ohne Sink-Neustart).
  - **Automations-Builder:** Visueller Node-Workflow-Editor für Trigger/Aktionen.
  - **TokTracker Gift Counter & Gift-Alerts** im Earnings-Monitor / Overlay.
  - **Externer RTMP-Ingest** & **API-Key-Verwaltung (Scopes)** sowie **YouTube-OAuth / Live-Chat / Broadcast-Steuerung**.
  - **Dashboard & Monitor:** Dual PVW/PGM, Master-Banner (`ON AIR` / `HOLD` / `OFF AIR`), Programmvorschau (`PGM (YT)` vs. `Rohsignal`), Bottom-Dock-Transport & einklappbare Telemetrie-Module.
  - **REST-API-Übersicht & Konfiguration:** Neue Endpunkte (`/api/overlays/layers`, `/api/automations`, `/api/api-keys`, `/api/preview.ts?source=program`, `/api/preview/program.ts`, `/api/rtmp/*` etc.) sowie aktuelle `settings.yml`/`.env`-Optionen mit `docs/openapi.json` abgleichen.

## Umfang & Umsetzung

1. **Screenshots neu aufnehmen (Dark-Theme + ggf. Mobile):**
   - Automatisierter Playwright-Screenshot-Lauf (mit gemockten/sauberen Demo-Daten, ohne sensible Stream-Keys oder private Accounts!) für:
     - `docs/screenshots/dashboard.png` (Cockpit mit PVW/PGM, Master-Banner, Telemetrie)
     - `docs/screenshots/mobile-dashboard.png` (390px/375px Mobile-Ansicht)
     - `docs/screenshots/overlay-studio.png` (Ebenen Pro + Live-Preview)
     - `docs/screenshots/streamers.png`, `playlists.png`, `settings.png`
     - Optional ergänzend `automations.png`, `discovery.png` oder `soundboard.png`.
   - Veraltete SVG-Mocks in `docs/screenshots/` aufräumen oder klar als Archiv markieren.
2. **`README.md` aktualisieren:**
   - Einleitungs- und Feature-Tabelle (inkl. OBS-Compositor, Ebenen Pro, Automations, Soundboard, TokTracker Gifts, Programmvorschau, RTMP-Ingest, API-Keys, Telegram, MCP).
   - Architektur-Diagramm an `CompositorEngine` + `MpegTsRelay` + `YouTubeSink` (`tee` Program-Tap) anpassen.
   - Konfigurations-, Dashboard-, Overlay-Studio- und REST-API-Abschnitte mit `src/core/config/schema.ts`, `AGENTS.md` und `docs/openapi.json` abgleichen.
   - Version-Badge und interne Ankerlinks prüfen.

## Leitplanken

- **Keine Secrets oder privaten Handles in Screenshots:** Demo-Namen/Platzhalter verwenden, keine echten TikTok-Cookies, Stream-Keys oder produktiven Accounts ablichten.
- **Konsistenz mit `AGENTS.md` und `docs/openapi.json`:** Dokumentierte Flags, Pfade und Endpunkte müssen exakt dem aktuellen Code entsprechen.

## Akzeptanzkriterien

- [ ] Alle PNG-Screenshots unter `docs/screenshots/` spiegeln die aktuelle UI (inkl. Cockpit #109/#110 & Ebenen Pro) wider und enthalten keine sensiblen Daten.
- [ ] `README.md` dokumentiert alle aktuellen Kernfunktionen, die OBS-Compositor-Architektur (inkl. Programmvorschau), Konfigurationsoptionen und wichtigen API-Routen vollständig und fehlerfrei.
- [ ] Alle internen Links, Badges und Bildpfade in `README.md` funktionieren; keine toten Verweise.
