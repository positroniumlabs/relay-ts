## Ziel

RELAY hat in den letzten Releases viele Features bekommen (OBS-Compositor, Ebenen Pro, Soundboard, Automationen, Discovery, Szenen, Scheduler). Dadurch sind einige Hot-Paths im Video-/Audio-/Overlay-Pipeline-Bereich sowie mehrere UI- und Core-Dateien stark gewachsen. Ziel dieses Issues ist ein **gezieltes Performance-Refactoring und strukturelles Aufräumen** ohne Funktionsverlust oder Breaking Changes.

## Ist-Zustand & Handlungsfelder

### 1. Runtime- & Hot-Path-Performance (Backend)
- **Compositor-Pixel- & Buffer-Allokationen (`src/core/relay/compositor.ts`, ~1.240 Zeilen):**
  - `applyVideoLayout` und `applyNightVision` allozieren bei jeder Transformation noch neue `Buffer.allocUnsafe(this.frameBytes)` (~3,1 MB bei 1080p YUV420p) und kopieren Y/UV-Planes in JS-Schleifen. Hier lassen sich dedizierte Output-Ringbuffer/Pool-Einträge und schnellere Zeilenkopien (`Buffer.copy` für `scale === 100`-Fälle) nutzen.
  - `detectActiveContentRegion` und `hasOuterContent` laufen pro Frame, wenn keine `detectedRegion` gelockt ist.
- **Overlay-Rendering (`src/core/overlays/unified-overlay-engine.ts`, ~1.086 Zeilen; `src/core/overlays/layer-renderer.ts`, ~2.071 Zeilen):**
  - `UnifiedOverlayEngine.renderFrame` liefert jedes Mal `this.canvas.data()` (voller 1080p-RGBA-Frame ~8,3 MB) an `YouTubeSink`; prüfen, ob Dirty-Tracking/Skip bei unverändertem Frame oder reduzierter Render-FPS weitere CPU/RAM-Reserven freisetzt.
  - `layer-renderer.ts` bündelt alle Layer-Typen, Template-Auflösung und HUD-Renderer in einer großen Datei – aufteilen in modulare Renderer (z. B. `hud-renderer.ts`, `template-resolver.ts`) verbessert Wartbarkeit und Testbarkeit.
- **Audio- & Soundboard-Mix (`src/core/soundboard/engine.ts`):**
  - `mixFrame` alloziert pro 20-ms-Tick einen neuen `Float32Array` und `Buffer.allocUnsafe(3840)` – wiederverwendbare Scratch-Buffer reduzieren GC-Druck im Dauerbetrieb.

### 2. Strukturelles Aufräumen & Legacy-Reste
- **Legacy-Overlay-Altlasten nach Issue #60:**
  - `src/core/overlays/broadcast-renderer.ts` (~765 Zeilen), `src/core/overlays/overlay-manager.ts` (drawtext-Dateien) und veraltete Legacy-Felder in `src/core/config/schema.ts` prüfen: was wird noch aktiv gebraucht (z. B. `ChatOverlayEngine` für direkte Unit-Tests/Fallback), was kann sauber vereinfacht oder entfernt werden?
- **Monolithische Core- & UI-Dateien entflechten:**
  - `src/core/supervisor/supervisor.ts` (~1.616 Zeilen): verbleibende Hilfslogik in fokussierte Controller auslagern.
  - `src/web/src/components/studio/StudioLayersTab.vue` (~2.462 Zeilen): Presets, Variablen-Katalog und Widget-Inspektoren in kleinere Subkomponenten auslagern.
  - `src/web/src/views/AutomationsView.vue` (~2.204 Zeilen), `src/web/src/views/DashboardView.vue` (~1.829 Zeilen), `src/web/src/views/OverlaysView.vue` (~1.521 Zeilen): große Views in übersichtliche Teilkomponenten/Composables schneiden.
- **Tote Imports, ungenutzte Helpers & Bundle-Größe:**
  - Client-Bundle-Analyse (`vite build`), ungenutzte Exports/Types und doppelte Hilfsfunktionen (z. B. `clamp`, `formatNumberDe`, Farbparsing) zentralisieren.

## Schrittweiser Plan

### Phase 1: Profiling & Quick-Wins (CPU/RAM/GC)
- Baseline-Messung (CPU-Auslastung, RSS-Speicher, GC-Pausen, `lastRenderMs` im Overlay-Studio, `vite build`-Chunk-Größen) dokumentieren.
- Scratch-/Pool-Buffer in `SoundboardEngine.mixFrame` und `CompositorEngine` (`applyVideoLayout` / `applyNightVision`) einführen, sodass im Steady-State möglichst keine großen MB-Allokationen pro Frame entstehen.
- Ungenutzte Exports, tote Code-Pfade und doppelte Helper bereinigen.

### Phase 2: Backend-Modularisierung (`overlays` & `supervisor`)
- `src/core/overlays/layer-renderer.ts` in fokussierte Module aufteilen (`template-resolver.ts`, `hud-renderers.ts`, `layer-renderer.ts`).
- Legacy-Overlay-Pfade nach #60 prüfen und veraltete/ungenutzte Teile (unter Erhalt der Config-Migration) abbauen.
- `supervisor.ts` weiter verschlanken.

### Phase 3: Frontend-Entflechtung & Bundle-Optimierung
- `StudioLayersTab.vue` (Presets/Variablen/Widget-Forms), `AutomationsView.vue`, `DashboardView.vue` und `OverlaysView.vue` in saubere Subkomponenten aufteilen.
- Lazy-Loading / Chunk-Splitting prüfen und unnötige Re-Renders im Dashboard/Studio reduzieren.

## Leitplanken

- **Stückweise & messbar:** Jede Phase liefert einen eigenständigen, deploybaren Zwischenstand mit Vorher-/Nachher-Werten.
- **Keine Regressionen:** Bestehende `settings.yml`, `scenes.json`, API-Routen und das Verhalten von `CompositorEngine` / `YouTubeSink` bleiben stabil.
- **Verifikation:** `npm run check`, `npm run build` und `npm run test:e2e` müssen nach jedem Schritt grün sein.

## Akzeptanzkriterien

- [x] Phase 1: Messbare Reduktion der Frame-/Tick-Allokationen in `CompositorEngine` und `SoundboardEngine` sowie dokumentierte Baseline (`scale=100`+NVG 60×1080p: `7.28 ms/Frame` & `+183.91 MB` → `3.97 ms/Frame` & `0 MB` steady-state; ohne NVG `0.63 ms/Frame` & `0 MB`).
- [x] Phase 2: `layer-renderer.ts` (2.071 → 949 Zeilen + `layer-templates.ts` & `layer-hud-renderers.ts`) und `supervisor.ts` (1.616 → 1.409 Zeilen + `OverlayLayerController` & `PreferredSwitchCoordinator`) modularisiert; Legacy-Overlay-Audit durchgeführt.
- [x] Phase 3: Große Studio-/Dashboard-/Automations-Komponenten sinnvoll aufgeteilt (`StudioLayersTab.vue` 2.462 → 953 Zeilen + `layer-catalog.ts` & `StudioLayerMediaPanel.vue`, `AutomationsView.vue` 2.204 → 1.405 Zeilen + `node-catalog.ts` & `AutomationNodeInspector.vue`, `DashboardView.vue` 1.829 → 1.341 Zeilen + `DashboardTelemetryPane.vue`, `OverlaysView.vue` 1.521 → 1.154 Zeilen + `overlay-studio-defaults.ts`); `npm run check`, `npm run build` und `npm run test:e2e` sind grün.
