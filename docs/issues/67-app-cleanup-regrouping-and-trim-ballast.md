## Ziel

Die App nach den schnellen Feature-Sprints (bis v0.60+) **gründlich aufräumen**, die Navigation und Einstellungen nach echten Workflows **neu gruppieren** und gewachsenen **Ballast sowie doppelte/veraltete Pfade abwerfen** – damit Oberfläche, Codebase und Konfiguration deutlich schlanker, schneller verständlich und leichter wartbar werden.

## Ist-Zustand & Analyse

- **Überladene Navigation & zu viele Einzelseiten (`src/web/src/navigation.ts`, `src/web/src/router/index.ts`):**
  - Aktuell existieren 16 Views (`src/web/src/views/`), darunter 6 Tabs allein unter *Inhalte* (`Streamer`, `Playlists`, `Medien`, `Soundboard`, `Zeitplan`, `Automation`) und ein separates `/deck` außerhalb der normalen Tabs.
  - Viele Konfigurationsflächen sind **mehrfach verstreut**:
    - Globaler YouTube-Key & Title-Template stecken gleichzeitig in `SettingsTitleCard.vue` und `YouTubeView.vue`.
    - Online-Monitor / Auto-Live (`preferred_auto_mode`, `preempt_higher_priority`) ist über `SettingsMonitorCard.vue`, `YouTubeView.vue`, `AppHeader.vue` und `DashboardView.vue` verteilt.
    - Audio & Soundboard sind auf `SettingsAudioCard.vue` und `SoundboardView.vue` aufgeteilt.
    - Aufnahme, Secondary Sink und RTMP-Ingest verteilen sich auf `SettingsRtmpIngestCard.vue` und `OutputView.vue`.
- **Überfrachtete Einstellungsseite (`SettingsView.vue`):**
  - 17 einzelne Karten unter `src/web/src/components/settings/`, von denen viele eigentlich Fachkonfiguration für *YouTube*, *Overlays*, *Audio/Soundboard* oder *Ausgabe* sind statt echte System-Einstellungen.
- **Gewachsener Code- & Schema-Ballast (`src/core/` & `src/web/src/`):**
  - **Doppelte Overlay-Pipelines:** Legacy-FFmpeg-`drawtext` (`src/core/overlays/drawtext.ts`) und alte Einzel-Overlay-Felder (`clock`, `text`, `logo`, `version`, `crt`) laufen parallel zu *Ebenen Pro* (`layer-renderer.ts` / `unified-overlay-engine.ts`).
  - **Legacy-Non-Compositor-Pfad:** Alte direkte MPEG-TS-Sink-Pfade in `src/core/source/ffmpeg.ts` und doppelte Enkodier-Logik werden mitgepflegt, obwohl der produktive Pfad über `CompositorEngine` läuft.
  - **Altlasten im Config-Schema (`src/core/config/schema.ts`):** Parallel gepflegte Legacy-Felder (`online.auto_switch_preferred` neben `preferred_auto_mode`, `youtube.auto_update_metadata` neben `metadata_update_mode`, Top-Level-Pause-Felder `pause.text`/`subtext`/`background`/`disconnect_asset` neben `pause.situations`).
  - **Riesen-Views im Frontend:** `YouTubeView.vue` (~50 kB), `DashboardView.vue` (~46 kB), `OverlaysView.vue` (~40 kB), `AutomationsView.vue` (~40 kB) und `SettingsView.vue` (~34 kB) bündeln zu viele Verantwortlichkeiten in Einzeldateien.
  - **Nischen-/Seltenheits-Features & veraltete Doku:** Ungenutzte/nischige Funktionen wie Nachtsicht-/CRT-Shader im Compositor (`overlays.crt`), Versions-Wasserzeichen-Overlay (`overlays.version`), historische Roadmaps (`docs/ROADMAP.md`, `PROJECT_PLAN.md`) und überholte Migrations-Reste erhöhen Test- und Wartungsaufwand.

## Geplante Maßnahmen

### 1. Neue logische App-Gruppierung (Navigation & Informationsarchitektur)
- **Reduktion auf klare Hauptbereiche mit fokussierten Sub-Tabs:**
  - **Regie (Live):**
    - `Cockpit` (Live-Bus, Regie-Queue, Quick-Pads & Zapper-Vorschau),
    - `Stream-Deck` (Touch-/Makro-Ansicht direkt als Sub-Tab oder Vollbild-Modus statt verstecktem Link),
    - `Discovery` (Suche, Trending & Live-Zapper).
  - **Programm & Quellen (statt 6 loser Inhalte-Tabs):**
    - `Quellen` (Streamer-Verwaltung, Accounts & Gruppen + Import),
    - `Mediathek` (Playlists + lokale Videos + Soundboard/Audio-Assets gebündelt mit Unter-Reitern),
    - `Programm & Automation` (Zeitplan / TV-Programm + Workflow-Automation unter einem Dach, perspektivisch passend zu Issue #114).
  - **Sendung & Studio:**
    - `YouTube & Auto-Live` (Klar getrennt in Sub-Tabs/Abschnitte: *Broadcasts & Chat*, *Auto-Live & Baukasten*, *Stream-Key*),
    - `Overlays & Szenen` (Ebenen Pro als einzige Studio-Oberfläche),
    - `Screens & Audio` (Pause-/Start-Slates + Audio-Routing/Mixer/Soundboard-Pegel).
  - **System & Technik:**
    - `Einstellungen` (Nur echte globale Technik: Video/Encoder, Delay-Puffer, Watchdog, Online-Monitor, Webhooks, Auth/Sicherheit, API/MCP, Backup),
    - `Ausgabe & Recording` (RTMP-Ingest, Secondary Sink, Aufnahmen),
    - `Logs & Diagnose`.
- **Single Source of Truth pro Einstellung:** Jede Option existiert künftig nur noch an **genau einer** logischen Stelle (keine doppelten Felder zwischen `YouTubeView`, `SoundboardView`, `OutputView` und `SettingsView`; Querverweise über kompakte Sprunglinks).

### 2. Ballast abwerfen & Altlasten bereinigen
- **Feature-Audit & Entschlackung (mit sauberem Deprecation-/Migrationspfad):**
  - Entfernen/Konsolidieren redundanter Overlay-Altlasten (`drawtext.ts`, veraltete Top-Level-Overlay-Objekte zugunsten *Ebenen Pro* – vgl. Issue #60).
  - Prüfen und Entfernen oder Deaktivieren wenig genutzter Spezial-Ballast-Module:
    - `overlays.crt` / per-Frame-Night-Vision-Filter in `CompositorEngine`,
    - `overlays.version` Wasserzeichen-Overlay,
    - Veraltete Legacy-Single-Sink-Zweige (`!compositor` Sonderpfade in `ffmpeg.ts`, soweit kein Test-/CLI-Fallback mehr nötig),
    - Doppelte Legacy-Config-Keys (`auto_switch_preferred`, flache Pause-Felder, alte `streamers.yml`-Overlay-Reste) durch einmalige automatische YAML-Migration ablösen.
  - Veraltete Planungs-/Archivdokumente (`PROJECT_PLAN.md`, überholte Abschnitte in `docs/ROADMAP.md` und abgeschlossene Issue-Entwürfe) sauber archivieren bzw. bündeln.

### 3. Frontend- & Backend-Code-Hygiene
- **Monolith-Views zerlegen:** `YouTubeView.vue`, `DashboardView.vue`, `OverlaysView.vue`, `AutomationsView.vue` und `SettingsView.vue` in kleine, testbare Feature-Komponenten aufteilen (z. B. `YouTubeAutoLiveCard.vue`, `YouTubeBroadcastList.vue`).
- **Tote API-/Store-Pfade bereinigen:** Ungenutzte Legacy-Endpunkte oder doppelte DTO-Felder markieren bzw. über OpenAPI-Bereinigung mit Alt-Client-Fallback entfernen.
- **Playwright- & Nav-Tests anpassen:** E2E-Tests (`tests/e2e/`), `navigation.test.ts` und `useOmniSearch.ts` auf die neuen Gruppierungen umstellen; bestehende Deep-Links per Router-Redirect erhalten.

## Leitplanken

- **Keine stillen Datenverluste:** Beim Entfernen alter Schema-Felder (`config/settings.yml`, `config/streamers.yml`, `data/*.json`) greift beim Start automatisch eine saubere Migration auf das Zielformat.
- **Alte URLs bleiben per Redirect erreichbar:** Wer `/schedules`, `/soundboard` oder `/settings` gebookmarkt hat, landet automatisch in der passenden neuen Gruppe.
- **Produktions-Stabilität zuerst:** Streaming-Hotpath (`CompositorEngine`, `YouTubeSink`, `TikTokSource`, `Auto-Live`) wird nur entschlackt, wo Messungen oder Tests doppelten Overhead eindeutig belegen.

## Akzeptanzkriterien

- [ ] Bestandsaufnahme (Audit-Matrix) aller 16 Views, 17 Settings-Cards und Alt-Module ist erstellt und freigegeben („Behalten / Zusammenlegen / Entfernen“).
- [ ] Neue Navigations- & UI-Gruppierung (`navigation.ts`, `router/index.ts`, `SectionTabs`, `OmniSearch`) ist umgesetzt; alle alten URLs leiten sauber per Redirect weiter.
- [ ] Doppelte Einstellungsfelder zwischen Fach-Views und `SettingsView` sind beseitigt (jede Option hat genau einen klaren Ort).
- [ ] Identifizierter Legacy-/Ballast-Code (u. a. Legacy-Overlay-Reste, doppelte Config-Flags und seltene Sonderpfade) ist mit automatischer Config-Migration entfernt.
- [ ] Monolithische Views (`YouTubeView.vue`, `DashboardView.vue`, `OverlaysView.vue`, `SettingsView.vue`) sind modular aufgeteilt; `npm run check` (`openapi:check`, `typecheck`, `typecheck:web`, `lint`, `vitest`) und `npm run build` sowie E2E-Navigationschecks laufen grün durch.
