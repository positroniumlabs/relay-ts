## Ziel

Mehrere TikTok-Live-Streams gleichzeitig (2–4 Streams parallel) im selben `YouTubeSink`-Ausgang abspielen und live in der Regie kombinieren können — z. B. als **2er-Splitscreen**, **Picture-in-Picture (PiP)** oder **2×2-Grid**, inklusive unabhängiger Reconnects sowie individueller Audio-Steuerung (Mute / Solo / Lautstärke) je Slot und ohne Neustart des YouTube-RTMP-Sinks.

## Ist-Zustand & Architektur-Basis

- Aktuell verwaltet `Supervisor` (`src/core/supervisor/supervisor.ts`) genau eine aktive `SourceSession` (`src/core/supervisor/source-session.ts`) mit genau einer `TikTokSource` (`src/core/source/tiktok-source.ts`).
- Durch den `CompositorEngine`-Umbau (`src/core/relay/compositor.ts`) existiert bereits eine taktgebundene YUV420p-/48-kHz-PCM-Pipeline, die Frames und Audio im Speicher verarbeitet und den `YouTubeSink` (`pipe:0` / `pipe:6`) konstant ohne RTMP-Abbruch speist.
- Mit **TikTok-Session pro Streamer** (`streamer.tiktok_account`, `data/cookies/<id>.txt`) ist die Authentifizierung pro Streamer bereits sauber entkoppelt, sodass parallele Resolve- und Webcast-Verbindungen nicht kollidieren.

## Geplante Architektur & Bausteine

### 1. Multi-Slot Source-Pool (`MultiSourceCoordinator` / `SourceSession[]`)
- Verwaltung mehrerer aktiver `SourceSession`-Instanzen pro belegtem Slot (`slot_1` .. `slot_4`, im Einzelbetrieb weiter nur ein aktiver Slot).
- **Entkoppelte Ausfallsicherheit:**
  - Bricht Streamer B in Slot 2 ab, läuft Streamer A in Slot 1 ohne Pausenscreen-Unterbrechung weiter.
  - Slot 2 hält solange seinen letzten Frame (bzw. zeigt optional einen kompakten „Reconnecting…“-Slot-Hinweis) und startet seinen eigenen Reconnect-Backoff.
  - Erst wenn *alle* belegten Slots offline sind, greift der globale Offline-Pausenscreen (`pause.grace_seconds` / `pause.max_minutes`).
- **Ressourcenschonung beim Decode:**
  - `TikTokSource` skaliert direkt auf die Ziel-Kachelgröße des aktuellen Layouts (z. B. `960×1080` bei 2er-Split in 1080p), statt jeden Stream in voller `1920×1080`-Größe in den Compositor zu pumpen.

### 2. Compositor-Erweiterung: Layout-Presets & Audio-Mix (`src/core/relay/compositor.ts`)
- **Video-Layouts (live umschaltbar ohne Sink-Neustart):**
  - `single` (1×1 Vollbild — bisheriger Standardpfad ohne Mehraufwand)
  - `split_h` (2er-Split nebeneinander — ideal für zwei hochkante 9:16-TikTok-Streams im 16:9-Canvas)
  - `split_v` (2er-Split übereinander)
  - `pip` (Hauptstream + skalierbares Overlay-Fenster in konfigurierbarer Ecke, mit 1-Klick-Tausch *Swap*)
  - `grid_4` (2×2-Raster bzw. 1+2-Layout für 3–4 Streams)
- **Audio-Mixer (s16le PCM, 48 kHz Stereo):**
  - Pro Slot: `muted` (Boolean), `gain` (`0–150 %`) und `solo` (1-Klick-Fokus auf einen Sprecher).
  - Summierung mehrerer aktiver Slots mit Soft-Limiter/Clipping-Schutz (analog `SoundboardEngine`), bevor das Summensignal an `pipe:6` übergeben wird.

### 3. Chat, Overlays & Status-Integration
- **Chat-Aggregation:** Einstellbar pro Multi-View, ob der Live-Chat nur vom Fokus-Slot (`primary`) oder kombiniert mit Streamer-Tag aus mehreren aktiven Slots ins Chat-Overlay einläuft; Zuschauerzahlen (`status.chat.viewers`) sauber je Slot + Summe im Status-Snapshot.
- **Overlay-Variablen (Ebenen Pro):** Exposure aktiver Slot-Namen/Status (`{{slot_1_name}}`, `{{slot_2_name}}`, …), damit Szenen passende Split-Rahmen oder Namens-Bauchbinden einblenden können.

### 4. API & Cockpit-Steuerung
- **API (`/api/multiview` oder `/api/playback/slots`):**
  - Layout setzen (`single` | `split_h` | `split_v` | `pip` | `grid_4`),
  - Streamer einem Slot zuweisen oder entfernen (`POST /api/multiview/slots/:index`),
  - Audio pro Slot (`mute`, `solo`, `gain`),
  - Slots tauschen (`swap`, z. B. PiP Haupt ↔ Neben).
- **Dashboard (`DashboardView.vue`):**
  - Kompakter Layout-Umschalter im Monitor-Bus (`1×1`, `2-Split`, `PiP`, `Grid`).
  - Quellen-Liste („Quellen & Zapper“) erlaubt neben `TAKE` (Vollbild) das gezielte Belegen eines Slots (`+ Slot 1/2/3/4`) sowie schnelle `Mute`-/Audio-`Solo`-Toggles direkt am aktiven Slot.
  - Anzeige der individuellen Slot-Telemetrie (Bitrate / Reconnect-Zustand je Slot).

## Leitplanken

- **Zero-Overhead im Single-Modus:** Solange `layout === 'single'` aktiv ist, entstehen weder zusätzliche Decoder-Prozesse noch zusätzlicher Compositor-Blit-Aufwand.
- **Keine RTMP-Unterbrechung:** Slot-Belegung, Layout-Wechsel, Swap, Mute und Solo erfolgen rein im `CompositorEngine` / `SourceSession`-Verbund, ohne `YouTubeSink` neu zu starten.
- **System-Schutz:** Konfigurierbares Limit paralleler Live-Decoder (Default max. 4, abhängig von CPU/Encoder-Kapazität) mit klarer Rückmeldung im UI.
- **Kompatibilität:** Bestehende Single-Stream-Features (Regie-Queue, Playlists, Preferred-Auto-Switch, `screen:pause`/`startup`) bleiben unverändert nutzbar (Wechsel auf Queue/Playlist oder `single` räumt Neben-Slots sauber ab).

## Akzeptanzkriterien

- [ ] Mindestens 2 (bis 4) TikTok-Lives können gleichzeitig dekodiert, im `CompositorEngine` zusammengesetzt und ohne Sink-Neustart in einem gemeinsamen `YouTubeSink`-Stream ausgegeben werden.
- [ ] Layout-Presets (`single`, `split_h`, `pip`, `grid_4`), Slot-Swap sowie Mute/Solo/Gain pro Slot lassen sich live über API und Cockpit-UI steuern.
- [ ] Bricht ein einzelner Slot ab, laufen alle übrigen Slots unterbrechungsfrei weiter; der betroffene Slot reconnected isoliert.
- [ ] Bei nur einem aktiven Stream (`single`) bleibt CPU- und RAM-Verbrauch auf dem bisherigen Niveau.
- [ ] Unit- und Integrationstests für Multi-Slot-Compositing, Audio-Mix/Clipping-Schutz und isolierten Slot-Reconnect sowie `npm run check` und `npm run build` sind grün.
