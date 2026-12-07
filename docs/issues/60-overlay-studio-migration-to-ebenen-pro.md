## Ziel

Das Overlay-Studio (`OverlaysView.vue` & `OverlayStudioPreview.vue`) führt aktuell zwei parallele Welten:
1. **Klassische Einzel-Overlays** mit eigenen Config-Objekten, Renderpfaden, Drag/Resize-Sonderlogik und separaten Studio-Tabs (`StudioClockTab.vue`, `StudioTextTab.vue`, `StudioVersionTab.vue`, `StudioLogoTab.vue`, `StudioEarningsTab.vue`, `StudioHudTab.vue` für `status`/`earnings_hud`/`music`/`queue`, `StudioChatTab.vue`, `StudioGiftAlertsTab.vue`, `StudioCrtTab.vue`).
2. **Ebenen Pro** (`overlays.layers`, `StudioLayersTab.vue`, `MultiLayerRenderer` in `src/core/overlays/layer-renderer.ts` und `UnifiedOverlayEngine` in `src/core/overlays/unified-overlay-engine.ts`) mit einheitlichem Geometrie-, Stil-, Animations-, Z-Index-, Drag/Resize- und Szenen-Modell.

Ziel dieses Issues ist die **schrittweise, rückwärtskompatible Überführung** aller klassischen Overlay-Elemente in **Ebenen Pro**, sodass langfristig alle sichtbaren Overlays über ein einziges, konsistentes Ebenen-Modell konfiguriert, im Studio bearbeitet und gerendert werden – ohne bestehende `settings.yml`- und `data/scenes.json`-Konfigurationen beim Update zu brechen.

## Ist-Zustand & Problem

- **Doppelte UI- und Preview-Logik:** `OverlaysView.vue` und `OverlayStudioPreview.vue` verzweigen pro `section` (`clock`, `text`, `version`, `logo`, `earnings`, `status`, `earnings_hud`, `music`, `queue`, `gift_alerts`, `chat`, `crt`, `layers`), obwohl `layers` bereits Position, Größe, Rahmen, Farben, Schrift, Transparenz, Sichtbarkeit, `avoid_video`, Animationen und Z-Index einheitlich abbildet.
- **Inkonsistente Bedienung:** Manche Elemente nutzen `x/y`-Pixel-Offsets und `position`-Anker (`top_left`, …), andere Prozentwerte (`x/y/width/height`) in `layers`.
- **Doppelte Render- und Preset-Pfade:** `UnifiedOverlayEngine` rendert klassische Legacy-Blöcke getrennt von `MultiLayerRenderer`, und Szenen/Presets müssen beide Strukturen mitschleppen.

## Schrittweiser Migrationsplan

### Phase 1: Einfache Text-, Zeit- & Logo-Overlays als Pro-Ebenen
- **Uhr (`clock`), Freitext (`text`), Version (`version`), Einnahmen-Text (`earnings`), Logo (`logo`):**
  - Fehlende Stil-/Format-Optionen (z. B. Datums-/Zeitformat, mehrzeiliges Einnahmen-Template, Bild-Quelle `logo.png`) vollständig über bestehende `text`-/ `badge`-/`media`-Layer abbildbar machen.
  - Automatische Einmal-Migration beim Laden (`migrateLegacyOverlaysToLayers` / idempotent über feste Layer-IDs wie `legacy-clock`, `legacy-text`, `legacy-version`, `legacy-earnings`, `legacy-logo`), falls entsprechende Alt-Felder aktiviert sind und noch kein migrierter Layer existiert.
  - Die separaten Studio-Tabs (`StudioClockTab`, `StudioTextTab`, `StudioVersionTab`, `StudioEarningsTab`, `StudioLogoTab`) schrittweise durch Schnell-Vorlagen bzw. direkte Ebenen-Verknüpfung in `StudioLayerOverview.vue` / `StudioLayersTab.vue` ersetzen.

### Phase 2: HUD-Widgets (`status`, `earnings_hud`, `music`, `queue`)
- **Status-HUD, Einnahmen-HUD, Musik-Leiste & Queue-Leiste:**
  - Als dedizierte `OverlayLayerKind`-Typen (oder konfigurierbare Widget-Presets auf `badge`/`ticker`/`list`-Basis) in `MultiLayerRenderer` und `OverlayLayerSchema` umsetzen, inkl. freier Prozent-Geometrie, Z-Index, Styling und Live-Datenbindung aus `UnifiedOverlayEngine`.
  - Bestehende HUD-Konfigurationen beim Start/Szenen-Load verlustfrei in entsprechende Ebenen überführen und `StudioHudTab.vue` sowie die Sonderbehandlung in `OverlayStudioPreview.vue` ablösen.

### Phase 3: Komplexe Spezial-Overlays (`chat`, `gift_alerts`, `crt`) & Bereinigung
- **Chat-Panel (`chat`) & Gift-Alerts (`gift_alerts`):**
  - Als eigenständige Ebenen-Typen (`kind: 'chat'`, `kind: 'gift_alerts'`) ins Ebenen-Pro-Modell integrieren (inkl. Panel-/Säulen-Layout, Queue-Zeile, Alert-Queue/Animation und Z-Index-Sortierung zwischen anderen Ebenen).
- **CRT / Post-Processing (`crt`) & Video-Layout (`video`):**
  - `crt` optional als globaler Effekt-Layer (oder sauber gekapselter Studio-Effekt neben `video.layout`) einordnen.
- **Studio- & Schema-Bereinigung:**
  - `OverlaysView.vue` und `OverlayStudioPreview.vue` auf **Video-Layout + Ebenen Pro** (+ Szenen) verschlanken.
  - Legacy-Overlay-Felder in `config/settings.yml` und `data/scenes.json` nach abgeschlossener Migration als `deprecated` markieren bzw. beim Speichern sauber bereinigen.

## Leitplanken für die Umsetzung

- **Stückweise & deploybar:** Jede Phase liefert einen in sich geschlossenen, produktiv nutzbaren Zwischenstand (eigene PRs/Commits pro Phase).
- **Keine Breaking Changes:** Bestehende User-Konfigurationen (`config/settings.yml`, `data/scenes.json`) werden beim Start automatisch und deterministisch in Ebenen überführt; keine doppelten Overlays nach Migration.
- **Kein Sink-Neustart:** Alle migrierten Ebenen laufen weiterhin über `UnifiedOverlayEngine` ohne Unterbrechung des laufenden `YouTubeSink`.
- **Testabdeckung:** Migrations-Tests (Alt-Config → Pro-Layer, Idempotenz, Szenen-Kompatibilität) und Renderer-Tests in `tests/` ergänzen.

## Akzeptanzkriterien

- [ ] Phase 1: `clock`, `text`, `version`, `earnings` und `logo` laufen vollständig als Ebenen Pro (inkl. automatischer Config-/Szenen-Migration und abgelöster Einzel-Tabs).
- [ ] Phase 2: `status`, `earnings_hud`, `music` und `queue` laufen als Ebenen Pro mit freier Positionierung/Skalierung und Z-Index im Studio.
- [ ] Phase 3: `chat` und `gift_alerts` sind ins Ebenen-Pro-Modell integriert; `OverlaysView.vue` und `OverlayStudioPreview.vue` benötigen keine Legacy-Sonderpfade mehr.
- [ ] Bestehende `settings.yml`- und `scenes.json`-Dateien migrieren idempotent ohne visuelle Regression oder doppelte Einblendungen.
- [ ] `npm run openapi:generate`, `npm run check` und `npm run build` sind nach jeder Phase grün.
