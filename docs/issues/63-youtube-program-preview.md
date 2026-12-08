## Ziel

Den PGM-Monitor im Cockpit (`DashboardView.vue` / `LivePreview.vue`) zu einer **echten YouTube-Programmvorschau** erweitern, sodass der Operator in Echtzeit genau das Bild und den Ton sieht/hört, die tatsächlich an YouTube gesendet werden (inklusive Overlays/Ebenen Pro, Video-Layout, CRT-Filter, Audio-Normalisierung und Soundboard-Mix) — bei **minimalem CPU-, RAM- und Netzwerk-Overhead**.

## Ist-Zustand & Problem

- Aktuell greift `LivePreview.vue` ausschließlich `/api/preview.ts` ab (`src/api/routes/preview.ts` → `supervisor.subscribePreview()` → `MpegTsRelay`).
- `MpegTsRelay` liefert jedoch nur das **unbearbeitete Rohsignal** vor `CompositorEngine` und `YouTubeSink`.
- Sämtliche Regie-Ebenen (Chat-Canvas, Logo, dynamische Overlay-Medien/GIFs, CRT-Nachtsicht, Video-Layout-Zoom/Crop, Soundboard-Audio auf `pipe:5` und Lautstärke/Normalisierung) sind in der aktuellen Live-Vorschau **nicht sichtbar bzw. nicht hörbar**.
- Für eine echte Kontrolle muss der Operator bisher entweder auf das statische 5-s-PNG-Thumbnail im Telemetrie-Panel ausweichen oder extern den YouTube-Stream (mit 10+ Sekunden Latenz) öffnen.

## Architektur mit minimalem Overhead

### 1. Zero-Reencode Program-Tap direkt aus `YouTubeSink` (kein zweiter Encoder!)
`YouTubeSink` (`src/core/source/ffmpeg.ts` → `buildSinkCommand`) encodiert das finale Programm (H.264 + AAC) ohnehin genau einmal. Statt einen zweiten ffmpeg-Prozess zu starten, wird der bereits encodierte Bitstream über den ffmpeg-**`tee`-Muxer** verlust- und rechenfrei abgezweigt:

- **Primary Output(s):** `[f=flv:onfail=ignore]rtmp://...` (unveränderter YouTube-RTMP-Ingest, inklusive Backup-URL falls konfiguriert).
- **Local Preview Tap:** `[f=flv:onfail=ignore]tcp://127.0.0.1:<port>` (oder `mpegts` via `h264_mp4toannexb` + `aac_adtstoasc`) an einen leichtgewichtigen Node-TCP-Listener im `YouTubeSink` / `Supervisor`.
- **On-Demand Fanout:** Solange kein Dashboard-Client die Programmvorschau abonniert hat, werden eingehende Chunks sofort verworfen (kein Buffer-Wachstum, 0 B Allokation in den Fanout-Clients). Sobald ein Client verbunden ist, verteilt ein `PassThrough`-Tap mit Backpressure-Schutz (analog `MAX_BUFFERED_BYTES = 8 MB` in `src/api/routes/preview.ts`) die Daten an `mpegts.js` (welches nativ sowohl FLV als auch MPEG-TS per MSE unterstützt).
- **Strikte Fehlerisolation (`onfail=ignore`):** Ein Verbindungsabbruch oder Rückstau in der Browser-Vorschau darf den laufenden YouTube-RTMP-Stream niemals verlangsamen oder beenden.
- **Overhead:** ~0 % zusätzliche Video-/Audio-Encode-CPU, nur minimaler Muxer- und Loopback-Copy-Overhead (< 1–2 % eines Kerns bei aktiver Betrachtung), bei geschlossener Vorschau nahezu null.

### 2. Optionaler Client-Check: Eingebetteter YouTube-Player (End-to-End)
Wenn ein aktiver YouTube-Broadcast über die YouTube-API bekannt ist (`api.youtube.broadcasts()` liefert bereits die `broadcast.id` in `LivePreview.vue`), lässt sich im Monitor optional eine **YouTube-End-to-End-Ansicht** (`https://www.youtube.com/embed/<id>?autoplay=1&mute=1`) umschalten:
- **Server-Overhead:** 0 % (läuft rein im Browser).
- **Nutzen:** Prüft auf Knopfdruck, ob YouTube das Signal auch wirklich öffentlich/unlisted annimmt und wiedergibt (mit natürlicher YouTube-Latenz), ohne die latenzarme Regievorschau zu ersetzen.

## Dashboard-UI: Monitor-Erweiterung

Im PGM-Monitor (`DashboardView.vue` & `LivePreview.vue`) wird ein kompakter Modus-Umschalter im Monitor-Header bzw. den Monitor-Actions ergänzt:

1. **PGM (YouTube-Mix)** *(neuer Standard bei laufendem Sink)*: Zeigt den echten Ausgangs-Stream aus `YouTubeSink` inkl. Overlays, CRT und Soundboard-Ton (bei deaktiviertem Sink automatischer Hinweis/Fallback auf `Rohsignal`).
2. **Rohsignal (Relay)**: Bisheriger `/api/preview.ts`-Tap (für A/B-Vergleich oder Vorab-Check ohne laufenden Sink).
3. **YouTube Live (Embed)** *(nur aktiv, wenn ein Live-Broadcast verbunden ist)*: Zeigt den echten YouTube-Player im selben 16:9-Monitorfenster + optionalen Broadcast-Status.

Zusätzliche Detailverbesserungen:
- **Persistenz pro Browser:** Gewählter Monitormodus in `localStorage` merken.
- **Idle-/Offline-Verhalten:** Läuft nur der `Compositor` / `PauseScreen` ohne aktiven Sink, fällt die Vorschau sauber auf `/api/preview.ts` zurück (klar gekennzeichnet als `Rohsignal`).
- **Ressourcenschutz:** Bestehende `IntersectionObserver`-Pause (außerhalb des Viewports) und Auto-Mute bleiben unverändert aktiv; Wechsel zwischen `PGM` und `Rohsignal` zerstört den alten `mpegts.js`-Player sauber und startet den neuen Stream ohne Page-Reload.

## Betroffene Bereiche

- `src/core/source/ffmpeg.ts` (`buildSinkCommand`: `tee`-Muxer mit `onfail=ignore` für Primär-RTMP + lokalen Preview-Endpunkt, Kompatibilität mit Primary+Backup-URLs & Hardware-Encodern prüfen)
- `src/core/sink/youtube-sink.ts` (lokaler Preview-Socket/Ring-Subscriber, sauberes Start/Stop-Lifecycle-Handling)
- `src/core/supervisor/supervisor.ts` & `src/api/routes/preview.ts` (Endpunkt `/api/preview/program` bzw. `/api/preview.ts?source=program` mit Fallback-Status)
- `src/web/src/components/LivePreview.vue` & `src/web/src/views/DashboardView.vue` (Modus-Umschalter `PGM (YT-Mix)` / `Rohsignal` / `YouTube Embed`, klare Statusanzeige)
- Tests: Unit-Tests für `buildSinkCommand` (`tee`-Args, Redaction des Stream-Keys bei `tee`-Strings!), Stream-Fanout/Backpressure-Test sowie E2E-Check.

## Leitplanken

- **Keine Regression der RTMP-Stabilität:** Stream-Keys in `tee`-Argumenten müssen weiterhin durch `redact()` geschützt bleiben (keine Leaks in Logs!).
- **Keine zweite Encodier-Pipeline:** Video und Audio werden nicht neu encodiert.
- **Kein Sink-Neustart durch Zuschauer:** Öffnen, Schließen oder Umschalten der Dashboard-Vorschau startet `YouTubeSink` niemals neu.

## Akzeptanzkriterien

- [x] `YouTubeSink` stellt den encodierten Program-Ausgang (inkl. Overlays, Video-Layout, CRT, Soundboard-Mix) über `tee`-Muxer (`onfail=ignore`) ohne zweites Re-Encoding für das Dashboard bereit.
- [x] Stream-Keys bleiben in Logs und Fehlermeldungen vollständig redigiert, auch im `tee`-Ausgabeformat.
- [x] Im PGM-Monitor des Dashboards lässt sich nahtlos zwischen **PGM (YT-Mix)**, **Rohsignal (Relay)** und – bei verknüpftem Broadcast – **YouTube Live (Embed)** umschalten.
- [x] Disconnects oder Rückstau im Browser-Preview-Client beeinflussen den YouTube-RTMP-Upload zu keinem Zeitpunkt.
- [x] Ohne verbundene Preview-Clients entsteht kein wachsender Speicherverbrauch (Zero-Fanout-Drop); `npm run check`, `npm run build` und relevante Tests sind grün.
