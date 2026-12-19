# RELAY – Auditbericht zu v0.73.0

**19. Dezember 2026** · [Ausgangsstand 1490616](https://github.com/positroniumlabs/relay-ts/commit/14906165d82afceda02fb0d38533eeac659dcd91) · [Release v0.73.0](https://github.com/positroniumlabs/relay-ts/tree/v0.73.0) · [Änderungen im Vergleich](https://github.com/positroniumlabs/relay-ts/compare/1490616...v0.73.0)

## Ergebnis

Die beiden größten Betriebsrisiken im untersuchten Code waren der hohe
Speicherbedarf des Rohvideo-Puffers und eine blockierte Regie während manueller
Online-Prüfungen. RELAY prüft jetzt die Pufferkapazität vor dem Speichern und
beim Start. Ein laufender Online-Check lässt die Stream-Steuerung frei.
Alle neun priorisierten Maßnahmen aus dem Audit wurden umgesetzt und lokal geprüft.

**Vor dem Upgrade die Delay-Einstellungen prüfen.** Für 1080p60 mit 30 Sekunden
Verzögerung benötigt der Compositor einschließlich Reserven 5.702 MiB.
Das überschreitet das neue Standardbudget von 3.072 MiB. Mit dieser Kombination
verweigert RELAY den Start, bis Auflösung, Bildrate, Verzögerung oder Budget
angepasst sind.

## Ausgangslage und Stärken

Das Audit untersuchte die lokale Node.js-/TypeScript-Anwendung und das
Vue-Dashboard. Im Mittelpunkt standen Quellenwechsel, A/V-Taktung,
Speicherverbrauch, Steuerbarkeit und die Wartbarkeit der Modulgrenzen.
Die produktive Instanz war nicht Teil der Prüfung.

Bewährt hat sich die Trennung von Quelle und YouTube-Sink. Bei kompatiblen
Einstellungen kann die RTMP-Verbindung über Quellenwechsel und Pausen hinweg
bestehen bleiben. Die separate MPEG-TS-Vorschau, die explizite Zustandsmaschine
und die vorhandenen Reconnect- und Watchdog-Tests bildeten die Grundlage für
die Änderungen.

## Maßnahmen nach Priorität

| Priorität | Befund | Umsetzung in v0.73.0 |
|---|---|---|
| P1 | Der MPEG-TS-Puffer begrenzte den Speicher für dekodierte Frames nicht. | Gemeinsame Kapazitätsberechnung für Dashboard und Server, konfigurierbares Budget sowie Grenzen für Video- und Audio-Warteschlangen. |
| P1 | Der manuelle Online-Check hielt den zentralen Lock während der Netzwerkanfragen. | Abfragen laufen außerhalb des Locks. Nach einem Neustart des Monitors werden verspätete Ergebnisse verworfen. Ein Integrationstest stoppt einen laufenden Stream bei blockierter Abfrage. |
| P1 | Für realistische Auflösungen und Verzögerungen fehlte ein reproduzierbarer Lasttest. | `npm run test:load` prüft Pufferfüllung, Reihenfolge, A/V-Taktung und Freigabe der Warteschlangen beim Reset. |
| P2 | Die Diagnose zeigte Engpässe bei der Bildverarbeitung nur indirekt. | Event-Loop-Latenz, Zeit pro Bild, A/V-Versatz, Pufferbelegung, verworfene und gehaltene Bilder sowie Audio-Unterläufe sind im Dashboard, in JSON und in Prometheus sichtbar. |
| P2 | Bildverarbeitung und API teilten sich den Hauptthread. | Ein Worker übernimmt die TCP-Eingänge, den Delay, die Taktung und die Bildkomposition. Der Hauptthread bestätigt Schreibvorgänge pro Spur und verwirft veraltete Bestätigungen nach einem Sink-Wechsel. |
| P2 | Der Supervisor bündelte die Chat-Wiedergabe und überging an zwei Modulgrenzen die Typprüfung. | Eigener Chat-Replay-Controller und typisierte Adapter für Initialisierung und Einstellungsänderungen. |
| P2 | Die CI prüfte die generierten API-Typen nur indirekt. | Der GitHub-Workflow führt `npm run api:types:check` zusätzlich zum OpenAPI-Abgleich aus. |
| P3 | Dashboard und API-Client vereinten viele unabhängige Aufgaben. | Eigene Komponenten für Sendestatus, AutoLive und Replay-Chat, separate Vorschauauswahl und Regieaktionen sowie elf API-Fachmodule mit gemeinsamem HTTP-Transport. |
| P3 | Die Architekturbeschreibung enthielt bereits erledigte Arbeit als offene Vorschläge. | Die [Architekturübersicht](ARCHITECTURE_REVIEWS.md) beschreibt den aktuellen Datenfluss. Die [API-Dokumentation](OPENAPI.md) ordnet die öffentlichen Methoden ihren Modulen zu. |

Die Dashboard-Ansicht umfasst jetzt 369 statt 1.317 Zeilen, der Einstiegspunkt
des API-Clients 50 statt 1.463. Die ausgelagerte Logik liegt in eigenen
Dateien. Ein Vergleich der öffentlichen Schnittstelle bestätigte für alle
203 Methoden die gleichen Namen und Parameterzahlen. Die Browser-Tests deckten
außerdem ein Problem bei 320 Pixel Breite auf. Ebenennamen im Overlay-Studio
haben nun eine eigene Zeile und bleiben auswählbar.

## Messungen und Prüfungen

Der [Lasttest](../scripts/load-compositor.ts) verwendet beschleunigte Medienzeit.
Die gemessenen Spitzenwerte betreffen die in den Delay-Warteschlangen
gespeicherten Mediendaten. Die höheren Planwerte enthalten zwei Sekunden
Videoreserve und fünf Sekunden Audioreserve. Alle Angaben sind auf volle MiB
aufgerundet.

| Auflösung | Bildrate | Delay | Gemessene Spitze | Planwert mit Reserve |
|---|---:|---:|---:|---:|
| 720 × 1280 | 25 fps | 30 s | 995 MiB | 1.062 MiB |
| 1920 × 1080 | 60 fps | 5 s | 891 MiB | 1.248 MiB |

Beide Lastfälle erreichten am Testende 0 ms A/V-Versatz. Ein zusätzlicher
kurzer lokaler Lauf mit zwei FFmpeg-Prozessen bei 720 × 1280 und 25 fps
zeigte im letzten Messfenster 0 ms Versatz, keine verworfenen Bilder und
keine Audio-Unterläufe. Die Ausgabe ging an einen lokalen Test-Sink.

| Prüfung | Lokales Ergebnis |
|---|---|
| `npm run check` | 729 Tests in 105 Dateien bestanden. TypeScript, Vue, ESLint, OpenAPI und generierte Typen erfolgreich geprüft. |
| `npm run test:e2e -- --workers=2` | 48 Playwright-Tests bestanden, einschließlich mobiler Ansicht, Regiebefehlen und Speichern mit anschließendem Neuladen. |
| [Worker-Integration](../tests/worker-compositor.test.ts) | TCP-Quellenwechsel, blockierte Pipe, verspätete Schreibbestätigung und Wiederanlauf auf denselben Ports geprüft. |
| `./scripts/tag.sh minor --push` | Prüfungen und Produktionsbuild mit Node.js 26.13.1 erfolgreich. Der annotierte Tag und `origin/main` zeigten beim Release auf `96baae3`. |

## Hinweise für den Betrieb

- **Speicher planen.** `delay_buffer.compositor_max_mib` oder
  `COMPOSITOR_MAX_MIB` legt das Budget fest. Für FFmpeg, Node.js, den
  MPEG-TS-Puffer und ausstehende Schreibvorgänge zusätzlich RAM einplanen.
  Die [Berechnung](../src/shared/compositor-budget.ts) begrenzt die
  Delay-Nutzdaten. Der gesamte Prozess kann mehr Speicher belegen.
- **Worker-Ausfall berücksichtigen.** Beim Neustart gehen die gepufferten
  Daten verloren. Die Quelle muss sich neu verbinden. Die Worker-Zähler
  beginnen erneut bei null.
- **Dauerbetrieb prüfen.** Ein Deployment und ein längerer Test mit YouTube-RTMP
  stehen aus. Bei einem Probelauf mit der vorgesehenen Auflösung und
  Verzögerung sollten Prozessspeicher, A/V-Versatz, Frame-Verluste und
  Audio-Unterläufe auch über Quellenwechsel und Reconnects hinweg beobachtet
  werden. Die [Metrikbeschreibung](../README.md#health--metrics) erklärt die
  Messintervalle und Einheiten.
