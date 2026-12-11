## Ziel

Das **RELAY Cockpit** (`DashboardView.vue`, `DashboardTelemetryPane.vue`, `WorkbenchBottomDock.vue`) von einem dicht gepackten Terminal-Layout zu einem klaren, fehlerresistenten Live-Regiepult weiterentwickeln — mit eindeutiger visueller Hierarchie, disziplinierter Tally-/Status-Farbsemantik, besserer Lesbarkeit und hoher Bediensicherheit unter Zeitdruck.

## Ist-Zustand & Befunde

1. **Visuelle Hierarchie, Kontrast & Rahmen-Dichte**
   - In `src/web/src/styles/tokens.css` liegen `--bg` (`#0c0d10`), `--surface-1` (`#121419`) und `--surface-2` (`#161920`) luminanzseitig sehr nah beieinander; Abgrenzung entsteht fast ausschließlich über `1px`-Rahmen (`--border: #232730`) und `gap: 1px`.
   - Es fehlt ein sofort erkennbarer visueller Anker für die Kernfragen: *Was ist LIVE (PGM)? Was liegt in PVW? Läuft das System stabil?*

2. **Mikro-Typografie & Truncation**
   - Fast alle Sektionsköpfe, Zellen-Labels und Bus-Tasten nutzen `9–10.5px` Monospace-Uppercase (`.rack-label`, `.t-k`, `.bus-k-idx`, `.wb-nle-clip small`), was Lesegeschwindigkeit kostet.
   - Schmale Spalten (`clamp(250px, 22vw, 360px)` rechts; `minmax(105px, 1fr)` in `.telem-grid`) schneiden Labels, Handles und Werte (`...`) ab.
   - `.mono` setzt in `base.css` zwar `font-variant-numeric: tabular-nums`, UI-Labels profitieren jedoch von normaler Sans-Typografie (`Inter`), während Live-Metriken größere Lesewerte und stabile Spaltenbreiten benötigen.

3. **Farbsemantik ohne klare Trennung**
   - **Rot (`#ef4444`)** belegt aktuell sowohl *PGM / On Air* (`--tally-red`) als auch destruktive/Stopp-Aktionen (`⏹ STOP`, `SFX STOPP` über `.hw-pgm` / `.pgm`).
   - **Grün (`#10b981`)** belegt gleichzeitig *PVW / Standby* (`--tally-green`), *Signal OK* (`t-v.good`) und *Einnahmen* (`wb-earn-val`).

4. **Redundanz, Layout-Dichte & fehlplatzierte Controls**
   - Bitrate, FPS, Buffer und Uptime erscheinen gleichzeitig in `AppHeader.vue`, im PGM-Footer, im 2×2-Raster von `DashboardTelemetryPane.vue` und im `WorkbenchBottomDock.vue`.
   - `HOLD` (`HOLD SLATE`, `Pausenscreen`-Bus, `❚❚ HOLD`) und Queue-Loop (`Regie-Queue`-Header + Bottom-Dock) sind mehrfach belegt.
   - `SFX STOPP` sitzt im Header der **Regie-Queue** statt bei den Soundboard-Pads; `YAML RELOAD` und `SYSTEM →` stehen direkt unter dem Chat-Formular in der Live-Chat-Sektion.
   - Sekundäre Module (Einnahmen, Overlay-Thumbnail, Schnellstart) konkurrieren dauerhaft mit kritischer Pipeline-Telemetrie (Ingest, Buffer, Dropped/DTS).

5. **Bediensicherheit & unklare Leer-Zustände**
   - Im Bottom-Dock liegen `▶ TAKE`, `⏭` und `⏹ STOP` (`height: 24px`, `gap: 4px`) unmittelbar nebeneinander; im Center-Header klebt `SINK NEU` neben `UMSCHALTEN` — ohne Schutzabstand oder Confirm-Guard bei laufender Sendung.
   - `status?.chat.viewers == null` wird in `DashboardTelemetryPane.vue` als `0 Zuschauer` statt `– Zuschauer` dargestellt.
   - Idle-/Offline-Zustände (`IDLE · STANDBY`, `Kein aktiver Stream.`, `Keine Preview gewählt`) bieten im leeren Monitor keine direkten Folgeaktionen (z. B. *Quelle starten*, *Pausenscreen/Slate aktivieren*).
   - Das Overlay-Chat-Eingabefeld (`maxlength="300"`) zeigt weder Zeichenzähler noch ein Inline-Sendefeedback neben dem Eingabefeld.

## Schrittweiser Umsetzungsplan

### Phase 1: Farbsemantik, Typografie & Flächenhierarchie
- **Tally vs. Status/Aktion trennen (`tokens.css` & Cockpit-Styles):**
  - Tally-Rot (`--tally-red`) exklusiv für **ON AIR / PGM** reservieren; Tally-Grün (oder Cyan) für **PVW / Ready**; Amber für **Hold / Slate / Warnung**.
  - Destruktive Aktionen (`STOP`, `SINK NEU`, `SFX STOPP`) nicht als dauerhaft rot gefüllte Tally-Fläche stylen (neutral/outlined + Danger bei Hover/Confirm), damit „Rot = On Air“ eindeutig bleibt.
  - Einnahmen-Betrag und neutrale „OK“-Metriken nicht mit PVW-Tally-Grün mischen.
- **Abgestufte Flächen & weniger Rahmen:** `--surface-2`/`--surface-3` mit klarerem Kontrast zum `--bg` absetzen und unnötige `1px`-Schachtelungen reduzieren.
- **Typo-Regeln:** UI-Labels auf `11–12px` `Inter` (ohne zwanghaftes Uppercase) umstellen; `JetBrains Mono` + `tabular-nums` gezielt für Messwerte, Timer und IDs mit ausreichender Größe und weniger Truncation einsetzen.

### Phase 2: Bediensicherheit & Kontext-Bereinigung
- **Gefahrenzonen entzerren:**
  - `⏹ STOP` (Bottom-Dock) und `SINK NEU` (Monitor-Header) räumlich per Separator/Spacer von `TAKE`/`UMSCHALTEN` absetzen und über zentrale Guards (`useActions` / Confirm-Dialog bei aktivem Live-Stream) absichern.
- **Controls an ihren fachlichen Ort verschieben:**
  - `SFX STOPP` in den Quick-Bus/Soundboard-Bereich verschieben (nur sichtbar/aktiv, wenn Soundboard-Pads laufen oder konfiguriert sind).
  - `YAML RELOAD` und `SYSTEM →` aus der Live-Chat-Sektion in einen eigenen Wartungs-/System-Bereich auslagern.

### Phase 3: PVW/PGM-Fokus, Redundanz-Abbau & Sekundärmodule
- **Klares ON AIR / OFF AIR-Master-Signal** und eindeutige visuelle Abgrenzung zwischen PVW (Vorschau/Next) und PGM (Ausgang).
- **Redundanzen bereinigen:** Mehrfachanzeigen von Bitrate/FPS/Buffer/Hold/Loop zwischen Header, Monitor-Footer, Telemetry-Pane und Bottom-Dock konsolidieren.
- **Sekundärmodule modularisieren:** Einnahmen, Overlay-Preview-Thumbnail, Schnellstart/Playlist und System-Wartung einklappbar oder umschaltbar gestalten — ohne Zero-Click-Zugriff auf kritische Live-Steuerung (Quellen, PVW/PGM, Slates, Queue, Core-Health) zu verlieren.

### Phase 4: Leer-Zustände & Overlay-Eingabe
- **Aktive Empty States:** Bei leerem PVW/PGM ruhige Platzhalter mit direkter Folgeaktion (*Quelle wählen*, *Start-/Pausenscreen aktivieren*).
- **Ehrliche Metrik-Darstellung:** `viewers == null` als `– Zuschauer` statt `0 Zuschauer` anzeigen.
- **Chat-/Overlay-Eingabe aufwerten:** Zeichenzähler (`0/300`) und klares Inline-Feedback (*„Gesendet“* / Fehlerzustand) ergänzen.

## Leitplanken

- **Keine Regression im Live-Betrieb:** Kritische Regie-Aktionen (Take, Hold, Slates, Queue, Core-Telemetry) bleiben ohne zusätzliche Klick-Hürden erreichbar.
- **Theme- & Layout-Kompatibilität:** Dark-Theme (*Neon Night*) und Light-Theme (*Amber CRT*) sowie bestehende E2E-Selektoren (`.cockpit-grid`) bleiben funktionsfähig.

## Akzeptanzkriterien

- [x] Tally-Farben (PGM / PVW / Hold) sind eindeutig von Status- und destruktiven Aktionsfarben getrennt; `STOP` und `SINK NEU` sind räumlich abgesetzt und bei aktivem Stream gegen Fehlklicks geschützt.
- [x] `SFX STOPP`, `YAML RELOAD` und `SYSTEM →` liegen in ihrem jeweiligen fachlichen Kontext; redundante Doppelanzeigen von Telemetrie- und Transport-Controls sind reduziert.
- [x] UI-Labels nutzen lesbare Schriftgrößen ohne unnötige `...`-Truncation; Messwerte/Timer verwenden `tabular-nums` ohne horizontales Springen; lange Streamer-Listen in „Quellen & Zapper“ scrollen sauber innerhalb des Viewports (`.ws-f1` mit `align-items: stretch` & `grid-auto-rows: minmax(0, 1fr)` statt Clipping durch `.cockpit-grid` `align-items: start`).
- [x] Sekundäre Widgets (Einnahmen, Overlay-Thumb, Schnellstart/Wartung) lassen sich einklappen/ausblenden, während PVW/PGM und Core-Health (Ingest, Buffer, Drops/DTS) im Fokus stehen.
- [x] Idle-/Offline-Zustände und `viewers == null` sind eindeutig unterscheidbar und bieten sinnvolle Folgeaktionen; das Overlay-Chat-Eingabefeld zeigt Zeichenlimit und Sendestatus.
- [x] `npm run check`, `npm run build` und `npm run test:e2e` sind grün (Dark & Light Theme gesichtet).
