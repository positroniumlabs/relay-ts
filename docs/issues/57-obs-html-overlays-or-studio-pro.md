## Ziel

Deutlich ausdrucksstärkere und frei gestaltbare Stream-Overlays ermöglichen – entweder durch **leichtgewichtige OBS-Style HTML/CSS-Overlays mit minimalem Overhead** oder durch einen **massiven Ausbau des integrierten Overlay-Studios** (Layer-System, Widgets, Goal-Bars, Animationen). Vor der Umsetzung soll anhand konkreter CPU-/RAM-Messwerte sauber entschieden werden, welcher Ansatz (oder Hybrid) auf der Ziel-Hardware den besten Kompromiss aus Gestaltungsfreiheit und Ressourcenverbrauch liefert.

## Hintergrund

Mit dem `CompositorEngine` (`#101`) und der einheitlichen Overlay-Engine (`#103`) werden Overlay-Änderungen bereits live und ohne `YouTubeSink`-Neustart eingespielt. Inhaltlich stößt das integrierte Overlay-Studio jedoch an Grenzen:

- Aktuell stehen feste Modul-Blöcke (Chat, Statusleiste, Uhr, Text, Einnahmen-Banner, Logo, Medien/GIFs) zur Verfügung.
- Typische OBS-/Creator-Overlays (animierte Goal- & Progress-Bars, Scoreboards, dynamische Lower-Thirds, benutzerdefiniertes CSS/HTML oder externe Browser-Sources wie TikFinity-/StreamElements-Widgets) lassen sich bisher nicht flexibel abbilden.
- Gleichzeitig darf die Lösung das schlanke RELAY-Setup (niedriger RAM-/CPU-Bedarf im Dauerbetrieb) nicht durch unkontrollierte Browser-Prozesse pro Widget aufblähen.

## Optionen & Architektur-Vergleich

### Option A: Leichtgewichtige OBS-Style HTML/CSS-Overlays (mit Overhead-Budget)
- **Single-Engine-Ansatz:** Ein einziger, gemeinsam genutzter Offscreen-Web-Renderer (kein eigener Browser pro Widget), der ausschließlich gestartet wird, wenn mindestens ein HTML-Overlay aktiv ist, und bei Idle komplett beendet wird.
- **Konfigurierbares Rendering-Budget:**
  - FPS-Cap je Widget (z. B. `5`, `15` oder `30` fps statt unnötigem `60`-fps-Compositing),
  - Dirty-Frame-/Pixel-Deduplizierung vor Übergabe an die Overlay-Engine,
  - Transparente RGBA-Frames direkt in die `UnifiedOverlayEngine`.
- **Sicherheit & Paketierung:** Lokale Bundles unter `data/html-overlays/` (Sandboxing/CSP), optionale externe URLs mit Timeout/Memory-Limit, automatischer Watchdog-Neustart bei Speicherleck.

### Option B: Massiver Ausbau des nativen Overlay-Studios (`OverlaysView.vue` + Skia)
- **Zero-Browser-Overhead:** Alles bleibt im nativen Node/Skia-Canvas (`< 50 MB` RAM-Delta, deterministische Frame-Zeiten, keine zusätzliche Systemabhängigkeit wie Chromium/WebKit).
- **Multi-Layer- & Widget-Engine:**
  - Freier Layer-Stack mit unbegrenzten Text-, Shape-, Verlauf-, Bild-/GIF- und Widget-Ebenen (Z-Order, Gruppierung, Sperren/Ausblenden).
  - Interaktive Live-Widgets mit Datenbindung an RELAY-Events: Coin-/Zuschauer-/Goal-Progress-Bars, Live-Ticker, Rank-/Badge-Karten, Countdown-/Timer-Blöcke, Daten-Variablen (`{{viewers}}`, `{{coins}}`, `{{streamer}}`, `{{next}}`).
  - Studio-UX-Ausbau: Alignment-/Snap-Hilfslinien, Multi-Select, Undo/Redo, Live-Properties-Inspector, vordefinierte Theme-Templates und JSON-Export/-Import von kompletten Overlay-Packs.

### Option C: Hybrid (Native Skia-Widgets + On-Demand HTML-Layer)
- Standard-Widgets laufen nativ und ultra-sparsam in Skia; nur wenn ein Kanal/eine Szene explizit eine HTML-Browser-Source aktiviert, wird der gekapselte Single-Process-HTML-Renderer zugeschaltet.

## Umfang & Umsetzung

### 1. Benchmark & Architekturentscheidung (Phase 1)
- [ ] Messvergleich auf der Ziel-Plattform (`720p30` und `1080p30`): RAM-Bedarf, CPU-Last, Frame-Jitter und Cold-Start einer gedrosselten Single-Browser-Offscreen-Bridge vs. nativem Skia-Multi-Layer-Renderer.
- [ ] Verbindliche Entscheidung (Option A, B oder C) inklusive definiertem RAM-/CPU-Budget im Issue festhalten.

### 2. Core-Implementierung (Phase 2)
- [ ] Entweder **HTML-Overlay-Runner** (`src/core/overlays/` + `data/html-overlays/`, Alpha-Compositing, FPS-Cap, Memory-Watchdog, Idle-Shutdown) **oder** **Multi-Layer-Studio-Engine** (beliebige Ebenen, Goal-/Data-Widgets, Keyframe-/Transition-Effekte) umsetzen.
- [ ] Vollständige Integration in bestehende Szenen (`data/scenes.json`) ohne `YouTubeSink`-Neustart.
- [ ] REST-/OpenAPI-Endpunkte für Verwaltung, Live-Toggle/Update und Studio-Vorschau ergänzen.

### 3. Overlay-Studio & Betrieb (Phase 3)
- [ ] Overlay-Studio (`OverlaysView.vue`) je nach gewählter Option um HTML-Widget-Editor/Source-Verwaltung **oder** Layer-Stack, Snapping, Daten-Widgets und Pack-Import/-Export erweitern.
- [ ] Laufzeit-Metriken in `/api/metrics` & Diagnostics integrieren (Renderzeit pro Frame, Speicherverbrauch des Overlay-Subsystems).

## Akzeptanzkriterien

- [ ] Dokumentierter Overhead-Benchmark liegt vor und begründet die gewählte Architektur (Option A, B oder C).
- [ ] Komplexe, frei gestaltbare Overlays (Custom HTML/CSS-Widgets **oder** mehrschichtige Studio-Widgets mit Datenbindung & Animationen) laufen live im Stream ohne `YouTubeSink`-Neustart.
- [ ] Wenn das Feature deaktiviert/ungenutzt ist, entsteht **kein** zusätzlicher CPU- oder RAM-Overhead im Hintergrund.
- [ ] Verwaltung, Vorschau und Szenen-Persistenz sind vollständig im Overlay-Studio, in der API und in OpenAPI abgebildet.
- [ ] `npm run check` und `npm run build` sind grün; Unit-/Integrationstests decken Render-Budget, Isolation/Validierung und Szenenwechsel ab.
