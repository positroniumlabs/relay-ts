# Installation & Betrieb

Anleitung für lokale Entwicklung, produktives systemd-Deployment, Konfigurations-Priorität und Wartung.

> **Siehe auch:** [Home](Home) · [Architektur & Signalfluss](Architektur) · [Troubleshooting](Troubleshooting)

---

## Voraussetzungen

- **Node.js 22.24.0+** (Docker nutzt Node 22 Alpine)
- **ffmpeg** & **ffprobe** (inkl. optionaler HW-Encoder wie NVENC/QSV/AMF)
- **yt-dlp** für die Auflösung von TikTok-Live-Quellen
- Paketmanager: **npm**

---

## Lokale Entwicklung

```bash
npm ci
npm run dev            # Backend auf :3000
npm run dev:web        # Vite-Dashboard auf :5173
npm run check          # Typecheck + Vue-Typecheck + ESLint + OpenAPI + API-Types + Tests
npm run build          # Server + Web bauen
npm test               # nur Vitest
npm run build:web      # nur Dashboard
```

---

## Konfigurations-Priorität

```text
Defaults → streamers.yml (settings) → settings.yml → .env (nur fehlende Keys) → CLI
```

- Dashboard-Werte in `config/settings.yml` gewinnen standardmäßig gegen `.env` und werden atomar mit Modus `0600` gespeichert.
- Mit `SETTINGS_ENV_OVERRIDES=true` überschreibt `.env` die `settings.yml` beim Start.
- **Secrets** (`api_key`, `stream_key`, `global_youtube_key`) werden in API-Antworten niemals im Klartext ausgeliefert, sondern als `*_set`-Boolean.
- Sensible Laufzeitdaten liegen unter `data/` (gitignored, meist Modus `0600`):
  - `data/program-plan.json` – TV-Programm-Planer
  - `data/queue.json` – Regie-Queue
  - `data/scenes.json` – Overlay-Szenen
  - `data/schedules.json` – Zeitplan-Regeln
  - `data/automations.json` – Automation-Workflows
  - `data/tiktok-accounts.json` & `data/cookies/<id>.txt` – TikTok-Sessions pro Streamer
  - `data/sounds/` – Soundboard-Assets & Index
  - `data/media/` – Lokale Playlist-/Filler-Videos
  - `data/earnings-history.json` – Einnahmen-Verlauf (Aggregate, 90 Tage, max. 4000 Punkte)

---

## Produktives Deployment (nativ / systemd)

```bash
git fetch --tags
sudo scripts/deploy.sh 0.74.0          # Release bauen, Symlink wechseln, Health-Check
sudo scripts/deploy.sh --rollback      # zurück auf die vorherige Version
sudo systemctl restart caddy           # nur bei Änderungen an der Caddyfile
```

### Node.js sicher aktualisieren

```bash
scripts/update-node.sh --check                    # installierte vs. neueste Node-22.x prüfen
sudo scripts/update-node.sh --latest --restart    # unter /opt/node22 (SHA-256 + Symlink + Auto-Rollback)
sudo scripts/update-node.sh --rollback --restart  # zurück auf die vorherige Node-Version
```

### Release erstellen

```bash
./scripts/tag.sh patch --dry-run   # Vorschau
./scripts/tag.sh minor             # Version bumpen, prüfen, bauen, committen, taggen
./scripts/tag.sh minor --push      # inkl. Push nach origin
```

> **Release-Regel:** Einmal gepushte Git-Tags werden niemals überschrieben oder per Force-Push verschoben. Korrekturen folgen immer als neues Patch-Release.

---

## Health-Check & Logs

```bash
curl -fsS https://relay.positronium.dev/health
journalctl -u relay -n 50 --no-pager
```

- Das primäre Logfile (`logs/relay.log`) wird per `RotatingFileStream` bei `settings.logging.log_file_mb` (Standard `20 MB`) zu `relay-<n>.log` rotiert (begrenzt auf `settings.logging.log_files`, Standard `5`).
- Ein Re-Open nach externer Rotation wird per `SIGUSR1` unterstützt.
