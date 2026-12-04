## Ziel

GIFs, Bilder (PNG/JPEG/WebP/SVG), Sticker und kurze Animationen **dynamisch und ohne YouTubeSink-Neustart** in das laufende Stream-Overlay einfügen, positionieren, skalieren und live ein-/ausblenden bzw. als zeitlich begrenzte Alerts triggern können.

## Hintergrund

Aktuell unterstützt RELAY im Overlay-System nur:
- das gerenderte Chat-/Status-/Einnahmen-Canvas (`OverlayEngine`, `pipe:3`),
- ein einzelnes statisches Logo (`LogoOverlayEngine`, `pipe:4`, schreibt beim Sink-Start 3 statische RGBA-Frames und beendet die Pipe mit `eof_action=repeat`),
- sowie `drawtext`-Overlays (Uhr, Text, Einnahmen, Version).

Jeder Bildwechsel und jede Positions-/Größenänderung beim Logo erfordert derzeit einen `YouTubeSink`-Neustart. Animierte GIFs/WebPs oder spontane On-Air-Einblendungen (Memes, Reaktionen, Alerts, wechselnde Sponsoren-Banner) sind damit im laufenden Betrieb nicht dynamisch möglich.

Mit dem taktgebundenen `CompositorEngine` und den bestehenden RGBA-Overlay-Pipes lässt sich eine dynamische Media-Overlay-Schicht nahtlos in den Live-Stream integrieren, ohne den RTMP-Output zu unterbrechen.

## Umfang & Umsetzung

### 1. Asset-Store & API (`data/overlay-media/`, `src/api/routes/`)
- Persistenter Media-Store unter `data/overlay-media/` (`index.json` mit Modus `0600`), analog zu `data/sounds/` bzw. `data/pause/`.
- Unterstützte Formate: **PNG, JPEG, WebP (statisch & animiert), GIF (animiert), SVG** (Rasterisierung über Skia).
- Magic-Byte-Prüfung, Dateigrößenlimit und Metadaten-Erkennung (`width`, `height`, `animated`, `frame_count`, `duration_ms`).
- API-Endpunkte:
  - `GET /api/overlays/media` – Liste aller hochgeladenen Overlay-Medien + aktueller Live-Status (aktive Ebenen / laufende Trigger).
  - `POST /api/overlays/media` – Upload eines neuen Bildes/GIFs.
  - `PATCH /api/overlays/media/:id` – Standard-Position, Breite/Skalierung, Deckkraft, Anzeigedauer/Loop-Verhalten anpassen.
  - `DELETE /api/overlays/media/:id` – Asset löschen.
  - `POST /api/overlays/media/:id/show` / `hide` / `trigger` – Einblendung live schalten, ausblenden oder als One-Shot-Alert abspielen (ohne Sink-Neustart).

### 2. Dynamische Media-Overlay-Engine (`src/core/overlays/`)
- **Kein Sink-Neustart bei Live-Änderungen:** Änderungen an aktiven Medien, Position (`x`/`y`), Skalierung oder Deckkraft werden direkt im laufenden RGBA-Overlay-Stream wirksam.
- **Frame-Dekodierung & Caching:** Animierte GIFs/WebPs werden beim Upload oder ersten Start in RGBA-Frames (Zielgröße) dekodiert und gecacht, sodass der Live-Renderer mit minimaler CPU-Last im Stream-Takt (`fps`) arbeitet.
- **Zwei Anzeigemodi:**
  - **Pinned / Toggle-Layer:** Dauerhaft eingeblendete Grafiken (z. B. Banner, Rahmen, Badges), einzeln ein-/ausschaltbar.
  - **Timed Trigger / Alert:** Zeitlich begrenzte Einblendung (z. B. `duration_ms` oder `N` GIF-Durchläufe, optional mit Fade-In/Fade-Out und einfacher Warteschlange bei Mehrfach-Triggern).
- **Pipe-Integration:** Entweder als gemeinsame RGBA-Komposition mit dem bestehenden Overlay-Canvas oder über einen dedizierten persistenten RGBA-Deskriptor im `YouTubeSink` (transparente Frames im Leerlauf).

### 3. UI-Integration (Overlay-Studio, Cockpit & Automationen)
- **Overlay-Studio (`OverlaysView.vue`):** Neuer Bereich/Tab zum Verwalten und Platzieren der Medien-Overlays inklusive Live-Vorschau in `studio-preview.ts` (Position, Größe, Deckkraft, Modus).
- **Cockpit (`DashboardView.vue`):** Kompakte Schnell-Trigger-Tasten (analog zu den Soundboard-SFX-Pads), um GIFs/Bilder direkt während der Sendung abzufeuern oder auszublenden.
- **Kopplung & Szenen:** Optionale Verknüpfung mit Soundboard-Pads (SFX + GIF gleichzeitig auslösen), Szenen-Snapshots (`data/scenes.json`) für gepinnte Medien sowie Trigger-Aktion für Automationen/Telegram.

## Akzeptanzkriterien

- [ ] Upload, Validierung (Magic-Bytes) und Verwaltung von PNG, JPEG, WebP, GIF (animiert) und SVG unter `data/overlay-media/`.
- [ ] Animierte GIFs/WebPs werden flüssig und taktgenau im Stream abgespielt.
- [ ] Ein-/Ausblenden, Verschieben, Skalieren und One-Shot-Trigger funktionieren im laufenden Stream **ohne `YouTubeSink`-Neustart**.
- [ ] Overlay-Studio (inkl. Vorschau) und Cockpit-Schnellzugriff sind integriert.
- [ ] `npm run check` und `npm run build` sind grün; Unit-/API-Tests decken Dekodierung, Trigger-Timing und Validierung ab.
