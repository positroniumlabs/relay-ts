## Ziel

Die komplette Overlay-Pipeline zu **einer einzigen, persistenten, taktgebundenen Canvas-Overlay-Engine** neu aufsetzen, damit **sämtliche Overlay-Änderungen** (Chat, Status, Uhr, Text, Einnahmen, Version, Logo sowie dynamische GIFs, Bilder und Animationen) **live und ohne `YouTubeSink`-Neustart** im laufenden Stream wirksam werden – der RTMP-Output zu YouTube bleibt damit auch bei Szenenwechseln, Design-Anpassungen und Einblendungen komplett unterbrechungs- und ruckelfrei.

## Hintergrund

Mit dem `CompositorEngine` (`#54`) bleibt der YouTube-Stream bei Quellenwechseln, Stalls und Pausen bereits konstant. Der **einzige verbleibende Grund für Sink-Neustarts und kurze Ruckler** im Live-Betrieb sind Änderungen an Overlays und Szenen:

- Bisher sind Overlays auf drei Mechanismen verteilt:
  1. `OverlayEngine` (`pipe:3`) für Chat-/Status-/Einnahmen-Canvas,
  2. `LogoOverlayEngine` (`pipe:4`, statische 3-Frame-Pipe mit `eof_action=repeat`),
  3. `ffmpeg` `drawtext`-Filter im `YouTubeSink` (Uhr, Text, Einnahmen, Version, Media-Countdown).
- Jede Änderung im Overlay-Studio, jeder Szenenwechsel (`/api/scenes/:id/activate`) und jeder Logo-Wechsel erzwingt in `settings-applier.ts` einen `YouTubeSink`-Neustart (`needsSinkRestart = true`), weil sich `ffmpeg`-Filtergraph-Parameter oder Pipe-Geometrien ändern.
- Dynamische Medien (animierte GIFs, WebPs, Sticker, Alerts) sind in dieser starren Architektur nicht ohne Sink-Neustart steuerbar.

Durch ein Rewrite in **eine einheitliche RGBA-Overlay-Engine** (feste Ausgabegröße = Stream-Auflösung, fester Takt = Stream-FPS bzw. 1-Pipe-Komposition) sieht der `YouTubeSink` einen unveränderlichen Input – egal was im Overlay passiert.

## Umfang & Umsetzung

### 1. Einheitliche Overlay-Engine (`UnifiedOverlayEngine` / `src/core/overlays/`)
- **Ein Canvas / eine Pipe (`pipe:3` in voller Zielauflösung, z. B. `1920x1080`):**
  - Rendert alle Overlay-Ebenen in definierter Z-Reihenfolge in einem gemeinsamen Skia-Canvas (oder direkt im Compositor-Pfad):
    1. Gepinnte Medien-Overlays / Rahmen / Banner (GIFs, Bilder, SVGs)
    2. Chat-Panel / Statusleiste / Queue-Leiste / Einnahmen-Banner
    3. Uhr, freier Text, Version-Badge, Media-Countdown (bisher `drawtext`)
    4. Logo-Layer (bisher separate `pipe:4`)
    5. Temporäre One-Shot-Alerts / Reaktionen (animierte GIFs/WebPs mit Fade-In/Out)
- **Live-Hot-Reload ohne Sink-Neustart:**
  - `updateSettings(overlays)` und `activateScene(...)` aktualisieren Konfiguration, Assets und Positionen direkt im laufenden Renderer – `needsSinkRestart` für `overlaysChanged` in `settings-applier.ts` entfällt vollständig.
  - Dirty-Frame-/Layer-Caching: Statische Layer (Logo, Text, Rahmen, Hintergrundboxen) werden nur bei Änderung neu gerastert; bei identischem Gesamtbild wird der vorbereitete RGBA-Frame ohne Neu-Rendering wiederverwendet (geringe CPU-Last).
- **Wegfall alter Sonderpfade:**
  - `LogoOverlayEngine` (`pipe:4`) und die fragile `ffmpeg` `drawtext`-Filterkette im `YouTubeSink` werden vollständig abgelöst (inkl. Font-Escaping- und `reload`-Sonderfällen).
  - Optionaler Folge-/Mitnahmeschritt: `video.layout` (Zoom/Position) perspektivisch ebenfalls im `CompositorEngine` statt im Sink anwenden, sodass auch komplette Szenenwechsel (`overlays` + `video.layout`) zu **100 % ohne Sink-Neustart** laufen.

### 2. Dynamische GIFs, Bilder & Animationen (`data/overlay-media/`, `src/api/routes/`)
- Persistenter Media-Store unter `data/overlay-media/` (`index.json` mit Modus `0600`), analog zu `data/sounds/` bzw. `data/pause/`.
- Unterstützte Formate: **PNG, JPEG, WebP (statisch & animiert), GIF (animiert), SVG** (Rasterisierung über Skia).
- Magic-Byte-Prüfung, Dateigrößenlimit und Metadaten-Erkennung (`width`, `height`, `animated`, `frame_count`, `duration_ms`).
- Frame-Dekodierung & Caching beim Upload/Start in vorbereitete RGBA-Frames, damit animierte GIFs/WebPs flüssig und CPU-schonend im Live-Takt laufen.
- **Zwei Modi:**
  - **Pinned / Toggle-Layer:** Dauerhaft eingeblendete Grafiken (Banner, Rahmen, Badges), live ein-/ausschaltbar, verschiebbar und skalierbar.
  - **Timed Trigger / Alert:** Zeitlich begrenzte Einblendung (`duration_ms` oder `N` Loops) mit optionalem Fade-In/Fade-Out und Trigger-Queue.
- API-Endpunkte:
  - `GET /api/overlays/media` – Liste aller Assets + Live-Status.
  - `POST /api/overlays/media` – Upload eines Bildes/GIFs.
  - `PATCH /api/overlays/media/:id` – Position, Größe, Deckkraft, Dauer/Loop-Modus.
  - `DELETE /api/overlays/media/:id` – Asset löschen.
  - `POST /api/overlays/media/:id/show` / `hide` / `trigger` – Live steuern ohne Sink-Neustart.

### 3. UI-Integration (Overlay-Studio, Cockpit & Automationen)
- **Overlay-Studio (`OverlaysView.vue`):** Verwaltung und Platzierung der Medien-Overlays inkl. Live-Vorschau in `studio-preview.ts` (Position, Größe, Deckkraft, Z-Reihenfolge, Modus). Änderungen werden im laufenden Stream sofort ohne Sink-Restart sichtbar.
- **Cockpit (`DashboardView.vue`):** Kompakte Schnell-Trigger-Tasten (analog Soundboard-SFX-Pads) zum Live-Abfeuern/Ausblenden von GIFs und Bildern.
- **Kopplung & Szenen:** Optionale Verknüpfung mit Soundboard-Pads (SFX + GIF gleichzeitig), Szenen-Snapshots (`data/scenes.json`) sowie Trigger-Aktionen für Automationen/Telegram.

## Akzeptanzkriterien

- [x] Einheitliche, taktgebundene Overlay-Engine ersetzt `OverlayEngine`, `LogoOverlayEngine` (`pipe:4`) und `drawtext`-Filter im `YouTubeSink`.
- [x] Änderungen an beliebigen Overlays (Chat, Text, Uhr, Version, Logo, GIFs/Bilder) sowie Szenenwechsel werden **live ohne `YouTubeSink`-Neustart** übernommen (0 RTMP-Ruckler).
- [x] Upload, Validierung (Magic-Bytes) und Verwaltung von PNG, JPEG, WebP, GIF (animiert) und SVG unter `data/overlay-media/`.
- [x] Animierte GIFs/WebPs laufen flüssig als Pinned-Layer oder One-Shot-Trigger (mit Dauer/Loop/Fade).
- [x] Overlay-Studio (inkl. Vorschau) und Cockpit-Schnellzugriff sind integriert.
- [x] `npm run check` und `npm run build` sind grün; Unit-/Integrationstests decken Live-Update ohne Sink-Neustart, Frame-Caching, Trigger-Timing und API-Validierung ab.
