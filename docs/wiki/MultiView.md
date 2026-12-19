# MultiView / Splitscreen

Mit **MultiView** (`#111`, ab **v0.75.1+**) lassen sich bis zu **4 TikTok-Live-Streams gleichzeitig** (konfigurierbar über `multiview.max_slots`, Standard `4`) im selben `YouTubeSink`-Ausgang kombinieren – ohne RTMP-Neustart.

> **Siehe auch:** [Home](Home) · [Architektur & Signalfluss](Architektur) · [Overlays, Szenen & Audio](Overlays-und-Audio)

---

## Layouts

| Layout | Beschreibung | Slots |
| --- | --- | --- |
| `single` | Einzelbild (Standard, **Zero-Overhead**) | 1 |
| `split_h` | 2er-Split nebeneinander (ideal für 9:16-TikToks in 16:9) | 2 |
| `split_v` | 2er-Split übereinander | 2 |
| `pip` | Bild-in-Bild (`top_left`, `top_right`, `bottom_left`, `bottom_right`) | 2 |
| `grid_4` | 2×2-Raster | 4 |

---

## Architektur & Verhalten

- **Zero-Overhead im `single`-Modus:** Slot 0 nutzt den regulären Compositor-Pfad ohne Zusatz-Buffer oder Kopien; Sekundär-Slots (1–3) nutzen lazy `127.0.0.1:0`-Loopback-TCP-Eingänge (`compositorOnly: true`) und geben beim Rückwechsel auf `single` sämtliche Puffer sofort frei.
- **Option A (Live-Layout-Wechsel ohne Aussetzer):** Laufende Decoder bleiben bei Layout-Wechseln ununterbrochen aktiv (Cover-Scaling im `FrameMixer`). Neue oder reconnectede Sekundär-Slots skalieren direkt auf die Ziel-Kachelgröße.
- **Swap ohne Sink-/Socket-Neustart:** `POST /api/multiview/swap` tauscht das logische Slot-Mapping (`slotMap`) im Compositor – alle TCP-Sockets und der `YouTubeSink` laufen weiter.
- **Isolierte Reconnects & globaler Pause-Guard:** Fällt ein einzelner Slot aus, hält er seinen letzten Frame (Stille im Audio) und reconnected isoliert mit eigenem Backoff. Der globale Pausenscreen startet erst, wenn **alle** belegten Slots offline sind.
- **Audio-Mixer (48 kHz Stereo `s16le`):** Pro Slot `muted`, `gain` (`0–150 %`) und `solo` mit Soft-Limiting. Broadcast-Semantik: Wird der einzige per `Solo` isolierte Slot zusätzlich stummgeschaltet, entsteht saubere Stille.
- **Chat & Overlays:**
  - `chatSource: 'primary'` (Default, keine zusätzlichen Webcast-Clients) oder `'all'` (`MultiViewChatAggregator` mit `[Label]`-Präfix und Deduplizierung).
  - Ebenen-Pro-Variablen: `{{multiview_layout}}`, `{{slot_1_name}}`..`{{slot_4_name}}`, `{{slot_1_status}}`..`{{slot_4_status}}`.

---

## REST-API

| Methode | Pfad | Beschreibung |
| --- | --- | --- |
| `GET` | `/api/multiview` | Zustand, Layout-Rechtecke und Overlay-Variablen |
| `PUT` | `/api/multiview/layout` | Layout, `pipCorner` und `chatSource` setzen |
| `POST` | `/api/multiview/slots/:index` | Streamer zuweisen (`409` bei Duplikat oder `single`-Modus auf Slot > 0) |
| `DELETE` | `/api/multiview/slots/:index` | Slot leeren |
| `PUT` | `/api/multiview/slots/:index/audio` | `muted`, `solo`, `gain` aktualisieren |
| `POST` | `/api/multiview/swap` | Zwei Slots ohne Socket-/Sink-Neustart tauschen |
