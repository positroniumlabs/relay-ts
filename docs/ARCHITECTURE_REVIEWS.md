# Architektur von RELAY

Stand v0.73.0. Diese Übersicht beschreibt die
Verantwortlichkeiten aus den Reviews #126 und #127 sowie das Dashboard.

Befunde, Messergebnisse und Upgrade-Hinweise stehen im [Auditbericht zu v0.73.0](archive/AUDIT-0.73.0.md).

## Vom Regiebefehl zur Ausgabe

1. Das Dashboard sendet einen Befehl über den [API-Client](OPENAPI.md). Die
   Fastify-Routen in `src/api/routes/` prüfen die Eingaben und rufen den
   Supervisor auf. Die Wiedergabesteuerung ist unter `/api/playback/*` erreichbar.
2. In `src/core/supervisor/` koordiniert `supervisor.ts` Zustandswechsel über
   `AsyncLock` und `state-machine.ts`. Die Adapter `wiringHost` und
   `settingsHost` geben den jeweiligen Modulen typisierte Zugriffe auf
   veränderliche Zustände und gebundene Methoden.
3. `queue-controller.ts` verwaltet die persistente Warteschlange.
   `queue-playback-coordinator.ts` verbindet sie mit `playlist-controller.ts`.
   `playback-service.ts` leitet die gemeinsame Wiedergabeansicht ab.
   `chat-replay-controller.ts` synchronisiert lokale Chatlogs mit der
   Medienposition, dem Delay und dem eingestellten Zeitversatz.
4. `streamer-launcher.ts`, `source-session.ts` und `source-recovery.ts`
   steuern Quellenstart und Reconnect. `screen-controller.ts` und
   `pause-controller.ts` verwalten manuelle und automatische Screens.
   Der YouTube-Sink kann bei einem Quellenwechsel mit gleichem Schlüssel und
   kompatiblen Filtern weiterlaufen.
5. `status-builder.ts` setzt den Status zusammen. Das Dashboard erhält
   Änderungen per SSE über `/api/events`. Beim Verbindungsaufbau liefert der
   Server sofort einen Snapshot.

Der manuelle Online-Check wartet außerhalb des Supervisor-Locks auf den
Netzwerkzugriff. `OnlineMonitor` bündelt gleichzeitige Anfragen und verwirft
verspätete Ergebnisse nach einem Neustart des Monitors. Die Auflösung einer
Quelle beim Streamstart ist ein separater Vorgang.

## Zwei Medienpfade

| Pfad | Aufgabe | Rückstau und Ausfall |
|---|---|---|
| Quell-FFmpeg → lokale TCP-Ports → Compositor-Worker → Hauptthread → YouTube-Sink | YUV420p und Stereo-PCM mit 48 kHz, Ausgabe an FD 0 und FD 6 | Der Worker hält das letzte Bild und ergänzt Stille. Pro Spur wartet ein Transfer auf die Schreibbestätigung. |
| Quell-FFmpeg → MPEG-TS-Relay und DelayBuffer | Vorschau, Aufzeichnung und sekundäre Ausgabe | Die Vorschau liest passiv mit. Langsame Vorschau-Clients werden getrennt. |

In `src/core/relay/` besitzt `worker-compositor.ts` im Hauptthread die
Verbindung zum Worker und die Referenzen auf die Sink-Pipes.
`compositor-protocol.ts` beschreibt Nachrichten in beide Richtungen.
`compositor-worker.ts` betreibt `CompositorEngine` mit einem gemeinsamen
Takt für Video und 20-ms-Audiopakete. Die Sitzungsnummer verhindert, dass
späte Schreibbestätigungen den nächsten Sink beeinflussen. Bei einem
Worker-Ausfall versucht der Hauptthread, die bisherigen Ports wieder zu
öffnen. Die Quelle muss sich neu verbinden. Gepufferte Daten gehen verloren.

Die gemeinsame Berechnung in `src/shared/compositor-budget.ts` berücksichtigt
die Kapazität für Videoframes und PCM samt Reserven. Dashboard und
Settings-Schema nutzen dieselbe Berechnung. `delay_buffer.compositor_max_mib`
begrenzt die Mediendaten in den Delay-Warteschlangen. FFmpeg, der MPEG-TS-Puffer,
Arbeitskopien und ausstehende Schreibvorgänge benötigen zusätzlichen Speicher.
Die [Laufzeitmetriken](../README.md#health--metrics) helfen bei der Diagnose.

## Dashboard

Alle Pfade in diesem Abschnitt liegen unter `src/web/src/`.

| Modul | Verantwortung |
|---|---|
| `views/DashboardView.vue` | Verbindet Quellen, Monitor und Telemetrie. Hält mobile Ansicht, ausgewählte Vorschau, Countdown-Takt und Monitorgröße. |
| `components/dashboard/DashboardProgramBanner.vue` | Sendestatus, aktives Signal, Timer und Befehle für manuelle Screens |
| `components/dashboard/DashboardAssistBar.vue` | AutoLive-Hinweise, Sperren, Zeitfenster und manuelle Übernahme |
| `components/dashboard/DashboardReplayChatBar.vue` | Chatlog und Zeitversatz des laufenden Videos |
| `components/dashboard/dashboard.css` | Gemeinsames, auf die Dashboard-Ansicht begrenztes Layout und responsive Regeln |
| `composables/useDashboardActions.ts` | Regiebefehle, Bestätigungen, optimistische Updates, Busy-Zustand und Fehlerhinweise |
| `composables/useStore.ts` und `useAutoLive.ts` | Gemeinsamer Zustand, initiale Abfragen und Verarbeitung der Serverereignisse |
| `utils/dashboard-preview.ts` | Bestimmt das Ziel für den Vorschau-Monitor (PVW) aus sortierten Streamern, Queue und Auswahl. |

Eine manuelle Auswahl hat Vorrang. Sonst zeigt PVW bei laufender Queue
den nächsten Eintrag, bei ruhender Queue den ersten. Ein sicher als offline
erkannter Streamer weicht einer verfügbaren Live-Quelle. Bei unbekanntem
Status bleibt der Queue-Eintrag erhalten. Fehlt ein Cue, kommt die erste
Live-Quelle infrage, die noch nicht auf Sendung ist.

## Prüfungen

- `npm run check` prüft Server, Dashboard, Lint, OpenAPI, generierte Typen und
  Vitest. Tests unter `tests/web/` verwenden die Browser-Typen aus
  `tsconfig.web.json`.
- `npm run test:e2e` prüft die gebaute Oberfläche mit Playwright auf Desktop
  und Mobilgeräten. Der Testserver verwendet separate Daten unter `.playwright/`.
- `npm run test:load` prüft den Compositor mit beschleunigter Medienzeit.
  `tests/worker-compositor.test.ts` prüft TCP-Quellenwechsel, Rückstau und
  Wiederanlauf des Workers.
