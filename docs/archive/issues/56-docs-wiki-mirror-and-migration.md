## Ziel

Die Projektdokumentation (Architektur, Betrieb, Konfiguration, API, Overlay-Studio, Compositor, Deployment und Runbooks) zunächst automatisiert ins GitHub-Wiki spiegeln und `docs/` langfristig schrittweise durch das Wiki ablösen, sodass das Repository schlank bleibt und Dokumentation zentral pflegbar ist.

## Hintergrund

Aktuell liegt die Dokumentation verteilt im Repository (`README.md`, `AGENTS.md`, `docs/ROADMAP.md`, `docs/issues/`, einzelne Architektur-/Setup-Dokumente). Dadurch bläht jeder Doku-Patch die Git-Historie auf, und Anwender/Betreiber müssen zwischen Repo-Dateien und Wiki wechseln.

Ein zweistufiger Ansatz reduziert Risiko und Migrationsaufwand:
1. **Spiegeln (Phase 1):** Bestehende Doku-Inhalte strukturiert ins Wiki übernehmen und per GitHub Action (z. B. bei Push auf `main` oder Release-Tag) synchron halten.
2. **Ablösen (Phase 2):** Nach Etablierung der Wiki-Struktur (`Home`, `Architektur`, `Deployment & Betrieb`, `Konfiguration`, `Overlay-Studio & Compositor`, `API & Automationen`) redundante Markdown-Dokumente im Repo durch kompakte Einstiegslinks ersetzen – während `AGENTS.md`, `docs/openapi.json` und `docs/issues/` als technische Repo-Artefakte gezielt erhalten bleiben.

## Umfang & Umsetzung

### 1. Wiki-Struktur & Initial-Sync
- Zielstruktur im GitHub-Wiki definieren (`_Sidebar.md`, `Home.md`, Themen-Seiten).
- Inhalte aus `README.md` und `docs/` (ohne `openapi.json` / `issues/`) in die Wiki-Seiten überführen.
- Konsistente interne Verlinkung und Versionshinweise einrichten.

### 2. Automatisierter Mirror-Workflow (`.github/workflows/`)
- GitHub-Actions-Workflow einrichten, der Änderungen an `docs/` und `README.md` automatisch ins `*.wiki.git`-Repository spiegelt (mit Commit-Deduplizierung, sodass ohne Diff kein leerer Wiki-Commit entsteht).

### 3. Langfristige Ablösung redundanter Repo-Doku
- Veraltete oder doppelte Detail-Dokumente aus `docs/` archivieren bzw. entfernen, sobald die entsprechenden Wiki-Seiten stabil gepflegt sind.
- `README.md` auf einen kompakten Projekt-Überblick + Quickstart + direkte Wiki-Links verschlanken.
- `AGENTS.md` behalten als verbindliche Laufzeit-/Code-Referenz für Entwickler und AI-Agenten (mit Verweis auf das Wiki für Betriebs-Doku).

## Akzeptanzkriterien

- [ ] Wiki-Seitenstruktur (`_Sidebar.md`, `Home.md` und Kernkapitel) ist angelegt und vollständig befüllt.
- [ ] Automatisierter Sync-Workflow spiegelt Doku-Änderungen zuverlässig ins Wiki.
- [ ] `README.md` verlinkt sauber auf die zentralen Wiki-Kapitel.
- [ ] Redundante Repo-Dokumente sind identifiziert und in Phase 2 abgelöst; `AGENTS.md` und `docs/openapi.json` bleiben im Repo erhalten.
