## Ziel

Den `YouTubeSink` nach dem Vorbild von OBS vollständig von den TikTok-/Media-Quellen entkoppeln: Ein persistenter, taktgebundener **Frame-/PCM-Compositor** speist den `YouTubeSink` mit exakt konstanten `rawvideo`- und `s16le`-PCM-Takten (`0, 1/fps, 2/fps, …`), sodass Quellenwechsel, Reconnects, Stalls und Pausenscreens **ohne PTS-Sprünge, ohne Mid-GOP-Decoder-Fehler und ohne Sink-Neustart** ablaufen.

## Hintergrund

Im Live-Betrieb (`sink-monitor.jsonl`, `ss -tinp`) hat sich gezeigt, dass das direkte Durchreichen wechselnder MPEG-TS-Producer (`TikTokSource`, `PauseScreen`, lokale Videos) über einen gemeinsamen TCP-Port (`127.0.0.1:19351`) an einen laufenden `YouTubeSink` zu strukturellen Problemen führt:

- Jeder Quellenwechsel bzw. Reconnect erzeugt neue Container-/Stream-Header, Mid-GOP-Einstiege (`Error submitting packet to decoder`), PTS-Versatz zwischen Video (`[0:v]`), Audio (`[0:a]`), Chat-Overlay (`pipe:3`) und Soundboard (`pipe:5`) sowie Input-Pausen während Resolve/Reconnect.
- Bei großen PTS-Sprüngen oder Asynchronitäten zwischen den Inputs verklemmt der `ffmpeg`-Filtergraph (`overlay` / `amix` / `loudnorm`), bis der TCP-Sendepuffer des Relays voll läuft und der RTMP-Upload auf `0.01 Mbit/s` einfriert.
- Workarounds über `-output_ts_offset`, `-readrate` oder `realtime`-Filter bekämpfen nur Symptome und erzeugen bei hängenden Quellen neue Edge-Cases.

OBS löst dies durch einen **eigenen, durchlaufenden Compositor-Takt**: Der Encoder sieht ausschließlich einen konstanten Frame- und Audio-Takt; Quellen liefern in Puffer, und bei Ausfall/Wechsel wird der letzte Frame (bzw. das Pause-Bild) und Audio-Stille im selben Takt weitergegeben.

## Umfang & Umsetzung

### 1. Persistenter Compositor-Feeder (`CompositorEngine` / `src/core/relay/`)
- **Video-Puffer (`yuv420p` oder `rgba` @ `settings.video.resolution` & `fps`):**
  - Fester Taktgeber (`1000 / fps` ms, analog `OverlayEngine` mit Drift-Kompensation).
  - Schreibt pro Tick exakt 1 Frame in eine `rawvideo`-Pipe (`pipe:0` bzw. dedizierter Deskriptor) des `YouTubeSink`.
  - Bleibt ein neuer Quell-Frame aus (Wechsel, Stall, Reconnect), wiederholt der Feeder den letzten gültigen Frame (bzw. nach konfigurierbarer Grace-Zeit den gerenderten Pausenscreen-Frame) **ohne** jede Pause im Sink-Input.
- **Audio-Puffer (`s16le`, `48000 Hz`, Stereo):**
  - Fester 20-ms-Takt (`3840` Bytes/Tick, analog `SoundboardEngine` mit Backpressure-Schutz).
  - Quellen schreiben dekodiertes PCM in einen kleinen Jitter-Ringpuffer (z. B. 100–300 ms); läuft er leer, füllt der Feeder exakt 20 ms Stille (`0`-Bytes).
- **A/V-Sync & Delay:**
  - Optionales `delay_buffer.size` (> 0 s) lässt sich direkt als Frame-/PCM-Ringpuffer im Compositor abbilden, sodass Video und Audio immer exakt gekoppelt verzögert werden.

### 2. Quellen-Adapter (`TikTokSource`, `PauseScreen`, lokale Videos)
- Statt MPEG-TS in `127.0.0.1:19350` zu muxen und mit `-output_ts_offset` zusammenzukleben, dekodieren/skalieren die Quellen direkt in das Zielformat (`scale`/`pad` auf `settings.video.resolution` @ `fps` + `48 kHz` Stereo PCM) und liefern in zwei lokale Pipes/Sockets (Video-Raw + Audio-PCM) an den Compositor.
- **Preview-Tap (`/api/preview.ts`):** Entweder leichter MPEG-TS-Tee am Compositor-Ausgang oder separater lightweight-Encoder-Tap, damit die Live-Vorschau weiter funktioniert und das Umschalten ebenfalls unterbrechungsfrei sieht.

### 3. `YouTubeSink` vereinfachen (`src/core/source/ffmpeg.ts`)
- `Input 0` wird auf `rawvideo` (Video) + `Input 1` `s16le` (Audio) umgestellt (statt `mpegts` TCP-Socket).
- `setpts=PTS-STARTPTS`, `asetpts=PTS-STARTPTS`, `aresample=async=1000`, `-fflags +genpts+discardcorrupt`, `-err_detect ignore_err` sowie die gesamte `SourceSession.nextOffset()` / `-output_ts_offset`-Logik entfallen für den Sink.
- Chat-Overlay (`pipe:3`), Logo (`pipe:4`) und Soundboard (`pipe:5`) bleiben nahtlos im Filtergraphen und laufen auf demselben `0`-basierten Takt.

### 4. Schutz & Beobachtbarkeit
- **Quellen-Watchdog bleibt aktiv:** Hängt TikTok (keine neuen Frames am Compositor-Eingang für `disconnect_stall_seconds`), schaltet der Supervisor wie gewohnt auf Pause-Slate + Reconnect – für YouTube sichtbar als flüssiger Übergang auf das Pausenbild ohne RTMP-Unterbrechung.
- **Tests & Verifikation:** Unit-Tests für Ringpuffer/Underrun-Stille/Frame-Hold, Integrationstest für Quellenwechsel ohne Sink-Neustart, sowie Verifikation mit `scripts/monitor-sink.mjs` (0 `SPIKE`, 0 `FREEZE`).

## Akzeptanzkriterien

- [ ] `YouTubeSink` liest Video (`rawvideo`) und Audio (`s16le` 48 kHz Stereo) aus einem taktgebundenen Compositor statt aus einem MPEG-TS-Socket.
- [ ] Quellenwechsel (Streamer → Streamer, Streamer → Pausenscreen, Pausenscreen → Streamer, Lokal-Video → Streamer) erzeugen am `YouTubeSink` weder `Error submitting packet to decoder`, noch `Non-monotonic DTS`, noch einen `FREEZE` (`rtmpMbps = 0`) oder `SPIKE`.
- [ ] Bei hängender/abbrechender TikTok-Quelle läuft der `YouTubeSink` mit konstanter Ziel-Bitrate (`±10 %`) weiter und blendet nach Grace-Zeit sauber den Pausenscreen ein.
- [ ] `-output_ts_offset` / `nextOffset()`-Workarounds am Sink-Pfad sind vollständig entfernt bzw. vereinfacht.
- [ ] Live-Vorschau (`/api/preview.ts`), Chat-/Logo-Overlay, Soundboard und `DelayBuffer` funktionieren weiterhin vollständig.
- [ ] `npm run check` und `npm run build` sind grün; neue Unit-/Integrationstests decken den Compositor ab.
