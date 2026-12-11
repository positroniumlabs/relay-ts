## Ziel

Das integrierte Overlay-Studio (`OverlaysView.vue`) und die bestehende Skia-Overlay-Engine (`UnifiedOverlayEngine` aus `#103`) zu einem **vollwertigen Multi-Layer-Studio („Overlay-Studio Pro“)** massiv ausbauen – bewusst **ohne Headless-Browser/HTML-Runtime (Zero-Browser-Overhead)**, sodass ausdrucksstarke creator-taugliche Overlays (Karten, Lower-Thirds, Goal-Bars, Ticker, Timer, dynamische Variablen, Animationen) deterministisch, ressourcensparend und **ohne `YouTubeSink`-Neustart** laufen.

## Architektur-Entscheidung: Option B (Nativ Skia + Multi-Layer-Studio)

- **Kein Chromium-/WebView-Ballast:** Keine zusätzliche Browser-Engine im Runtime-Container, kein unkontrolliertes Speicherwachstum, `< 50 MB` RAM-Overhead und feste Frame-Zeiten direkt im Takt von `UnifiedOverlayEngine` (`pipe:3`).
- **Voll kompatibel zum Bestand:** Bestehende Kernmodule (`chat`, `clock`, `text`, `logo`, `version`, `crt`, `data/overlay-media/`, `data/scenes.json`) bleiben erhalten und werden um ein frei konfigurierbares Layer-System erweitert.

## Umfang & Umsetzung

### 1. Multi-Layer-Datenmodell & Widgets (`src/core/config/schema.ts`, `src/core/overlays/`)
`OverlaysSettingsSchema` um ein geordnetes `layers: OverlayLayerSchema[]`-Array erweitern (inkl. `id`, `name`, `kind`, `enabled`, `locked`, `z_index`, `x`, `y`, `width`, `height`, `anchor`, `opacity`, `visible_when`, `style`, `animation`):

- **Layer-Typen (`kind`):**
  - `shape` / `card`: Rechtecke, Pillen, Rahmen, Karten mit Solid- oder Verlaufsfüllung, Radius, Border, Padding und optionalem Glow/Shadow (für Lower-Thirds & HUD-Hintergründe).
  - `text`: Beliebig viele freie Text-Ebenen mit Custom-Fonts, Outline/Shadow, Textumbruch, Alignment und **Live-Template-Variablen** (`{{streamer}}`, `{{title}}`, `{{viewers}}`, `{{coins}}`, `{{money}}`, `{{queue_current}}`, `{{queue_next}}`, `{{time}}`, `{{music}}`, `{{state}}`).
  - `ticker`: Konfigurierbarer horizontaler Lauftext (z. B. Hinweise, Queue-Vorschau, laufender Song/Event) mit einstellbarer Geschwindigkeit und Trennzeichen.
  - `progress_bar`: Ziel-/Goal-Leiste (z. B. Coins-, Zuschauer- oder manueller Zielwert) mit Prozentanzeige, Segmenten/Farbverlauf, Ziel-Label und Live-Datenbindung an `EarningsMonitor` / `ChatService` / Counter-Status.
  - `countdown`: Frei platzierbarer Session-/Event-Timer oder Countdown mit Zielzeit bzw. Dauer und Start/Pause/Reset-Steuerung.
  - `media`: Beliebige Bilder, SVGs und animierte GIFs/WebPs aus `data/overlay-media/` direkt als regulärer Layer im Stack.
- **Zustandsabhängige Sichtbarkeit (`visible_when`):**
  - Layer automatisch abhängig vom Stream-Status ein-/ausblenden (`always`, `live`, `paused`, `disconnect`, `offline`, `manual_pause`, `media_playing`).

### 2. Performance, Layer-Caching & Animationen (`UnifiedOverlayEngine`)
- **Per-Layer Offscreen-Caching:** Statische Layer (`shape`, fixer `text`) sowie selten wechselnde Text-Templates werden pro Layer als Offscreen-Canvas gecacht und erst bei Daten-, Zustands- oder Konfigurationsänderung neu gerastert.
- **Native Skia-Animationen:**
  - Ein-/Ausblend-Übergänge (`fade`, `slide_left`, `slide_right`, `slide_up`, `slide_down`, `scale_pop`) bei Toggle, Szenenwechsel oder Statuswechsel.
  - Optionale Loop-Effekte (`pulse`, `glow_breathe`) mit begrenztem Redraw-Budget.
- **Observability:** Renderzeit pro Frame, Cache-Hit-Rate und aktive Layer-Zahl in `/api/metrics` und in der Diagnose ausweisen.

### 3. Overlay-Studio Pro UI (`OverlaysView.vue` & `src/web/src/components/studio/`)
- **Dreispaltiger Studio-Arbeitsbereich:**
  - **Links – Layer-Stack & Szenen:** Übersicht aller Ebenen mit Drag-&-Drop-Sortierung (`z_index`), Sichtbarkeit (`enabled`), Sperre (`locked`), Duplizieren, Umbenennen sowie „+ Layer“-Menü.
  - **Mitte – Präziser Live-Canvas (`OverlayStudioPreview.vue`):** Zoom/Pan, 8-Punkt-Resize-Handles, **Smart-Snap-Guides** (Mitte, Drittel-Raster, Safe-Margins, Kanten benachbarter Layer), Multi-Select, Ausrichten-/Verteilen-Werkzeuge, Pfeiltasten-Nudging (`1 px` / `Shift = 10 px`) sowie **Undo/Redo** (`Ctrl+Z` / `Ctrl+Y`).
  - **Rechts – Properties-Inspector:** Kontextbezogene Einstellungen für den markierten Layer (Geometrie, Farben/Gradients, Typografie, Variablen-Schnelleinfüger, `visible_when`-Regel, Animation, Testwerte für Goal-/Ticker-Vorschau).
- **Starter-Presets & Pack-Import/-Export:**
  - Mitgelieferte Studio-Presets (*Gaming Clean*, *Goal-Tracker + Lower Third*, *Broadcast Neon*) und JSON-Export/-Import von Layer-Layouts.

### 4. API, Automationen & Szenen (`src/api/`, `src/core/overlays/scene-store.ts`)
- Granulare Endpunkte zusätzlich zu `PUT /api/overlays` und `data/scenes.json`:
  - `POST /api/overlays/layers`, `PATCH /api/overlays/layers/:id`, `DELETE /api/overlays/layers/:id` (für gezielte Live-Änderungen ohne komplettes Settings-Payload),
  - `POST /api/overlays/layers/reorder`,
  - `POST /api/overlays/export` & `POST /api/overlays/import`.
- Automations- & MCP-Aktionen: einzelne Layer per Regel/Trigger ein-/ausblenden, Text-Template oder Goal-Zähler live aktualisieren.

## Akzeptanzkriterien

- [ ] `OverlaysSettingsSchema` und `UnifiedOverlayEngine` unterstützen beliebige geordnete Multi-Layer (`shape`/`card`, `text` mit Template-Variablen, `ticker`, `progress_bar`, `countdown`, `media`) abwärtskompatibel zu bestehenden Overlays und `data/scenes.json`.
- [ ] Layer-Änderungen, Animationen, Reordering und zustandsabhängige Sichtbarkeit (`visible_when`) greifen live **ohne `YouTubeSink`-Neustart**.
- [ ] Per-Layer-Offscreen-Caching hält den CPU-/RAM-Overhead messbar niedrig (kein Chromium/WebView im Runtime-Stack); Render-Metriken stehen unter `/api/metrics` bereit.
- [ ] Overlay-Studio bietet Layer-Stack, Snapping/Alignment, Multi-Select, Undo/Redo, Live-Variablen-Inspector sowie Preset-/JSON-Import/-Export.
- [ ] Granulare Layer-API, OpenAPI-Spec (`docs/openapi.json`), Studio-Vorschau (`studio-preview.ts`) und Automations-/MCP-Aktionen sind integriert.
- [ ] `npm run check` und `npm run build` sind grün; Unit- und Integrationstests decken Layer-Rendering, Template-Variablen, Caching, `visible_when`, Reordering und Import/Export ab.
