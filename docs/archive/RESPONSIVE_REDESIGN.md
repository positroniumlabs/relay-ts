# RELAY – Responsive UI Redesign Plan

Status: **Plan** · Ziel-Release: **v0.40.0**

## Ausgangslage & Probleme

Die aktuelle Web-UI (`src/web/src/`) nutzt über ein Dutzend historisch gewachsene
Breakpoints (`480px`, `520px`, `620px`, `640px`, `680px`, `720px`, `900px`,
`960px`, `1100px`, `1199px`, `1200px`, `1280px`). Das führt zu mehreren
Layout-Sprüngen und Engpässen:

1. **Inkonsistente Breakpoints** zwischen `layout.css`, `components.css` und
   einzelnen Vue-Views (`DashboardView`, `AppHeader`, `PlaybackTransport`,
   `DiscoveryView`, `AutomationsView`).
2. **Schmale Tablets & kleine Laptops (721–1024 px):** Die linke Sidebar-Rail
   (`104 px` Padding) frisst Platz, während die 3-Spalten-Cockpit-Grid-Struktur
   erst bei `1199 px` umbricht und die rechte Spalte ungeschickt nach unten
   schiebt.
3. **Mobile Transport- & Aktionsleiste (`<= 640 px`):** `PlaybackTransport`
   und `CockpitActions` stapeln teils ungleichmäßig; der Seek-Slider samt
   `-10s`/`+10s`-Buttons braucht eine eigene volle Zeile auf Smartphones.
4. **Tabellen vs. Karten (`StreamersView`, `MediaView`, `PlaylistsView`):**
   Auf engen Viewports (320–640 px) müssen Aktionsbuttons (`▶ Sofort`,
   `+ Nächstes`, `+ Queue`, Edit/Delete) sauber umbrechen und Touch-Ziele von
   mindestens `40 × 40 px` einhalten.
5. **Overlay-Studio (`OverlaysView.vue`):** Vorschau und Tab-Inhalte sollen auf
   Tablets nebeneinander bleiben und auf Mobile mit kompaktem Sticky-Preview
   arbeiten, ohne horizontales Scrollen zu erzeugen.

---

## Ziel-Breakpoint-System

Alle CSS-Regeln und `useMediaQuery`-Hooks werden auf **drei einheitliche
System-Breakpoints** konsolidiert:

| Stufe | Bereich | Layout-Verhalten |
| --- | --- | --- |
| **Mobile** | `<= 640px` | Bottom-Navigation, 1-spaltiges Layout, Segment-Tabs im Cockpit, volle Breite für Seek & Action-Buttons, Card-Layout für Tabellen |
| **Tablet / Compact Desktop** | `641px – 1024px` | Kompakte Rail (`76px`), 2-Spalten-Cockpit (Monitor+Vitals links, Queue rechts; Streamer/Discovery & Einnahmen als 2-spaltige Reihe darunter), Overlay-Studio 2-spaltig |
| **Desktop / Wide** | `>= 1025px` | Volle Rail (`104px`), 3-Spalten-Cockpit (`28% / 42% / 30%`), optionale 1600px+ Max-Width-Entspannung für große Monitore |

Zusätzlich werden für wiederkehrende Card-Grids (`vitals`, `soundboard`,
`playlists`, `discovery`) **CSS Container Queries (`@container`)** genutzt, damit
Karten unabhängig vom Viewport auf ihre tatsächliche Spaltenbreite reagieren.

---

## Umsetzungspakete

### Phase 1: Breakpoint-Tokens & App-Shell (`layout.css`, `tokens.css`)
- Zentrale Breakpoint-Konvention dokumentieren und verstreute `@media`-Werte
  (`480/520/620/680/900/960/1100/1199/1200`) auf `640px` und `1024px`
  vereinheitlichen.
- Tablet-Rail (`641–1024px`) auf kompakte `76px` reduzieren, sodass `main`
  mehr horizontale Nutzfläche erhält.
- Sichere Touch-Targets (`min-height: 40px` auf Mobile) und `clamp()`-basierte
  Abstände/Typografie (`--space-page`) einführen.

### Phase 2: Cockpit & Transport (`DashboardView.vue`, `PlaybackTransport.vue`, `CockpitActions.vue`)
- **Command-Bar & Transport:**
  - Auf `<= 640px` Transport-Buttons gleichmäßig über die volle Breite
    verteilen; `.pb-seek` bricht sauber auf eine eigene Zeile um.
  - Weniger kritische Header-/Tool-Aktionen auf sehr kleinen Viewports
    (`<= 400px`) kompakt bündeln.
- **Cockpit-Grid:**
  - `>= 1025px`: 3 Spalten (`Monitor/Vitals | Regie-Queue | Streamer/Discovery/Einnahmen`).
  - `641px – 1024px`: 2 Spalten oben (`Monitor/Vitals` + `Regie-Queue`) und
    2-spaltige Sektion darunter (`Streamer/Discovery` + `Einnahmen`).
  - `<= 640px`: 4 Segment-Tabs (`Queue`, `Live`, `Monitor`, `Stats`) ohne
    Overflow auch bei `320px` Breite.

### Phase 3: Inhalts-Views & Tabellen (`MediaView.vue`, `StreamersView.vue`, `PlaylistsView.vue`, `DiscoveryView.vue`)
- Einheitliche `.row-actions`-Wrap-Logik auf Mobile (`flex-wrap: wrap`, volle
  Touch-Flächen).
- `MediaView.vue` und `StreamersView.vue` unter `<= 640px` als saubere
  gestapelte Karten (`data-label`) mit klarer Primär-Aktion (`▶ Sofort`/`▶ Live`).
- `PlaylistsView.vue` und `DiscoveryView.vue` mit `@container`-gesteuerten
  Kartenrastern (`minmax(280px, 1fr)`).

### Phase 4: Overlay-Studio & Modals (`OverlaysView.vue`, `ModalDialog.vue`)
- Sticky-Vorschau auf Mobile kollabierbar mit klarer Höhe (`max-height: 42vh`),
  sodass darunter genügend Platz für die Tab-Controls bleibt.
- Bottom-Sheet-Verhalten für Modals und `DiscoveryPanel` auf `<= 640px`
  vereinheitlichen (`100dvh`-sicher, kein abgeschnittener Footer).

---

## Verifikation

- `npm run check` (Typecheck, Vue-Typecheck, ESLint, OpenAPI, Vitest)
- `npm run test:e2e` auf allen Projekten (`mobile-320`, `desktop`) sowie
  zusätzlicher Tablet-Check (`820×1024`), jeweils mit `scrollWidth <= clientWidth`
  Overflow-Prüfung
- `npm run build`
