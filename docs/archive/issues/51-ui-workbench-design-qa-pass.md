## Ziel

Einen visuellen QA-Pass über alle 16 Views und die Hauptkomponenten fahren, um die mechanische Workbench-Token-Migration (v0.45.0) optisch zu verifizieren — insbesondere im Light-Theme (Amber CRT), das von der Migration am stärksten betroffen ist, da viele Farbentscheidungen zuvor nur im Dark-Theme sichtbar waren.

## Hintergrund

Die Migration war rein mechanisch: undefinierte Fremd-Tokens mit Cyan-Fallbacks, Hardcode-Radii und freie Glows wurden auf Design-Tokens umgestellt (`--accent`, `--tally-*`, `--radius-*`, `--glass-*`). Struktur und Layout wurden nicht angetastet, und ein visuelles Review im Light-Theme hat nicht stattgefunden. Bekannte Review-Punkte aus dem Rollout:

- **Switches/Toggles** sind jetzt eckig (3 px statt 999 px) — gewollt, aber an allen Stellen auf Lesbarkeit/Erkennbarkeit prüfen.
- **`AutomationsView`**: drei Trigger-Typen teilen sich jetzt `--warning`, vier Aktionen teilen sich `--accent`; Node-Katalog, Kabel, Ports und Drawer im Light-Theme prüfen.
- **`DiscoveryCardItem`**: Hover nutzt `--accent-border` (Alpha 0.5) als Intensivierung von `--accent-soft` — kein „accent-soft-strong"-Token vorhanden; ggf. Token ergänzen.
- **Zapper/Preview/Cockpit-Karten**: Video-Stages und schwarze Scrims sind bewusst theme-unabhängig hart — prüfen, dass kein Token-Text auf ihnen landet (die Migration hat `--on-accent`/`--text` auf Scrims bereits auf feste Werte zurückkorrigiert).
- **`WorkbenchBottomDock`**: Text-auf-Tally (`#fff`, `#022116`, `#1a1000`) und VU-Segmente (1-px-Radius) sind bewusst hart geblieben.

## Umfang & Umsetzung

- Systematischer Durchgang beider Themes durch alle Views (Dashboard, Discovery, Streamers, Playlists, Medien, Zeitplan, Automation, Overlays, YouTube, Ausgabe, Soundboard, Einstellungen, Logs, Diagnose, Login, Stream-Deck).
- Screenshots vor/nach typischen Zuständen (live, offline, leer, Fehler).
- Fundstellen entweder direkt fixen (klein) oder mit Datei:Zeile in diesem Issue sammeln.
- Bei Bedarf fehlende Tokens ergänzen (z. B. `--accent-soft-strong`, Scrim-Text-Token), statt weitere Hardcodes einzuführen.

## Akzeptanzkriterien

- [x] Jede View wurde in beiden Themes gesichtet; Auffälligkeiten sind dokumentiert oder gefixt.
- [x] Kein unleserlicher Text (Scrim/Kontrast) in irgendeinem Theme.
- [x] Neue Tokens statt neuer Hardcodes, wo die Palette Lücken zeigt.
- [x] `npm run check`, `npm run build` und `npm run test:e2e` laufen fehlerfrei durch.
