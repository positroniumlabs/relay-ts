# Overlays, Szenen & Audio

Alle Overlays sind **global** in `config/settings.yml` gespeichert (Alt-Per-Streamer-Overlays werden beim Laden entfernt).

> **Siehe auch:** [Home](Home) · [Architektur & Signalfluss](Architektur)

---

## Globale Overlays

- **Chat-Canvas (`settings.overlays.chat`)**: Gerendert auf `pipe:3` mit +5 % Taktreserve. Unterstützt eine integrierte **Queue-Leiste** (`queue_*`), die per `OverlayRuntime.updateQueue()` ohne Sink-Neustart aktualisiert wird.
- **Logo-Overlay (`settings.overlays.logo`)**: Eigene `rawvideo`-Pipe (`pipe:4`), einmaliges Schreiben + EOF (`eof_action=repeat:repeatlast=1`). Asset: `web/dist/logo.png`.
- **Clock / Text / Einnahmen**: Bearbeitbar im Overlay-Studio (`PUT /api/overlays`).
- **Einnahmen-Overlay**: Speist sich aus Orion-Analytics oder einer externen JSON-Quelle (`today`, `24h`, `7d`, `30d`, `all`), Verlauf in `data/earnings-history.json` (90 Tage, max. 4000 Punkte). Der Platzhalter `{queue}` zeigt die Regie-Queue live im Overlay an.
- **Preview-Caching**: `/api/overlays/preview.png` liefert `ETag` und antwortet bei unverändertem Stand mit `304 Not Modified`.

> **Hinweis:** Änderungen an Overlays oder `video.layout` beim aktiven Stream bauen Sink/Chat-Engine bewusst kontrolliert neu auf.

---

## Overlay-Szenen

Szenen (`data/scenes.json`, Modus `0600`) speichern komplette `overlays`- und `video.layout`-Snapshots unter einem Namen (ohne `overlays.chat.api_key`).

- Aktivierung über `POST /api/scenes/:id/activate`, Telegram `/scene` oder optional im [TV-Programm-Planer](TV-Programm-Planer) (`slot.scene_id`).
- Direkte Änderungen an Overlays oder Video-Layout heben `active_scene_id` automatisch auf.

---

## Video-Layout (`video.layout`)

Skaliert und positioniert das Relay-Bild global im Sink per `scale`/`crop`/`pad`:

- `100 %` = eingepasstes Bild.
- `> 100 %` = Zoom & Beschnitt.
- Gilt für Live-Quelle, Pause-/Startbildschirm und lokale Videos.

---

## Pause- & Startbildschirm

- **Pausenscreen**: Startet bei Quellenausfall nach `pause.grace_seconds` (Standard `2 s`). `pause.max_minutes` begrenzt automatische Offline-Pausen (`0` = unbegrenzt).
- **Startbildschirm (`startup`)**: Läuft nur beim Start aus dem Idle-Zustand für `startup.duration_seconds`.
- **Manuelle Screens**: `/api/screens/:type/start` und `/api/screens/stop` funktionieren jederzeit, auch im Idle-Zustand (ohne Zeitlimit).
- **Assets**: Uploads über `POST /api/pause/assets` (max. 50 MB, Magic-Byte-Prüfung) nach `data/pause/`. Statische SVGs werden per Skia zu PNG gerastert; für Animationen WebM/GIF/MP4 nutzen. `pause.fit=stretch` füllt ohne Beschnitt.

---

## Lokale Videos & Regie-Queue

- **Mediathek (`data/media/`)**: Einträge mit `file:<dateiname>` werden einmalig mit `-re` abgespielt und zeigen im Sink automatisch einen `drawtext`-Countdown („Noch MM:SS“ bzw. „Noch H:MM:SS“) aus der ffprobe-Dauer.
- **Regie-Queue (`data/queue.json`, `0600`)**: Persistente, live editierbare Warteschlange aus `file:`-Videos, Streamer-IDs und `screen:pause`/`screen:startup` (synthetische Playlist `__regie__`). Nach einem Neustart bleibt der Inhalt erhalten, die Wiedergabe startet nicht automatisch.

---

## Audio-Verarbeitung & Musik-Soundboard

- **Audio-Pipeline (`settings.audio`)**:
  - `normalize`: `off` | `dynaudnorm` | `loudnorm` (bei `loudnorm` schützt `dcshift=0.00001` vor AAC-NaN auf digitaler Stille).
  - `gain_db`: Verstärkung/Absenkung in dB.
  - `silence_detect`: Schaltet `-loglevel info` am Sink, loggt und zählt `[silencedetect]`-Events (`sink_silence_events_total`).
- **Musik-Soundboard (#96)**:
  - `SoundboardEngine` mischt SFX-Pads und Musikbett (`48 kHz`, Stereo, `s16le`, 20-ms-Frames) über `pipe:5` direkt im YouTube-Sink (`amix` + optionales `sidechaincompress`-Ducking + `alimiter`).
  - Bei deaktiviertem Board bleibt der Sink ohne zusätzliche Pipe unverändert; Wiedergabe, Stopp und Lautstärke lösen **keinen** Sink-Neustart aus.
  - Assets und Cache liegen unter `data/sounds/` (`index.json`, Modus `0600`).
