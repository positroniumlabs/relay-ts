# RELAY – Redesign-Plan: Director Workbench (Fusion 1 × 3)

Status: **Entwurf zur Freigabe** · Ziel-Release: **v0.42.0**

## Leitidee

RELAY verlässt die klassische „Icon-Rail + 3-Spalten-Dashboard“-Struktur zugunsten
einer **Broadcast Director Workbench** (Mischung aus **Konzept 1: ATEM-Regiepult**
und **Konzept 3: Split-Workbench**):

- **Top-Command-Bar statt linker Rail:** Alle Hauptbereiche (`Regie-Pult`,
  `Medien & Playlists`, `Overlay-Studio`, `Automationen`, `System`) sitzen in
  einer kompakten oberen Kommandozeile mit `⌘K`-Befehlspalette und
  **Tally-Status-Pill** (`Rot = ON AIR`, `Grün = READY`, `Neutral = IDLE`).
- **3-Zonen-Studio-Workbench (Full-Viewport):**
  1. **Links (`230 px`, einklappbar):** Quellen- & Bibliotheksbaum (Live-Streamer,
     lokale Medien, Slates, Playlists) mit direktem `TAKE` / `+ Timeline`.
  2. **Mitte (Stage + Transport-Dock + Horizontale Timeline):** Großer
     Program-Out-Monitor mit Tally-Rahmen und Audio-VU-Pegel, darunter das
     ATEM-Transport-Dock (`TAKE NEXT`, `PAUSE SLATE`, Seek) und die **horizontale
     Regie-Timeline** (`PGM → NEXT UP → STANDBY`).
  3. **Rechts (`275 px`):** Kontext-Inspector mit Stream-Vitals, Einnahmen und
     Quick-Pads für Overlay-Szenen & Soundboard.
- **Unteres Switcher-Deck:** Durchgehende Tally-Bus-Pads für Streamer, Slates
  und Playlists mit 1-Klick-Take.

---

## Umsetzungsphasen

### Phase 1: Design-System & Shell-Umbau
- `src/web/src/styles/tokens.css`: Neues Studio-Farbsystem (`--bg: #0b0c10`,
  `--pane: #101218`, `--tally-red: #ef4444`, `--tally-green: #10b981`,
  `--cobalt: #3b82f6`) inkl. Light-Mode-Pendant.
- `src/web/src/App.vue` & `layout.css`: Linke Floating-Rail auf Desktop/Tablet
  durch die **Top-Command-Bar** ersetzen; `AppBottomNav.vue` bleibt für Mobile
  (`<= 640 px`) erhalten (E2E-Kompatibilität für `Hauptnavigation` gewahrt).

### Phase 2: Cockpit → Director Workbench (`DashboardView.vue`)
- 3-Zonen-Workbench (`SourceTreePane`, `ProgramStage + PlaybackTransport`,
  `HorizontalTimelineQueue`, `InspectorPane`) plus unteres `SwitcherDeck`.
- Mobile (`<= 640 px`): Segment-Tabs (`Regie`, `Quellen`, `Vitals`) ohne
  horizontalen Overflow bis `320 px`.

### Phase 3: Fach-Views im Workbench-Stil
- `OverlaysView.vue`, `AutomationsView.vue`, `SoundboardView.vue`,
  `MediaView.vue`, `StreamersView.vue`, `PlaylistsView.vue` und `SettingsView.vue`
  auf dieselbe `1px`-Pane-Sprache und Tally-Akzente umstellen.

### Phase 4: Verifikation & Doku
- `npm run check`, `npm run build`, `npm run test:e2e` (`mobile.spec.ts`,
  `a11y.spec.ts`), `docs/DESIGN.md` und Screenshots aktualisieren.
