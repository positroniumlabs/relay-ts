# API, Automationen & Webhooks

Übersicht über Authentifizierung, REST-Endpunkte, Automation-Flows, Zeitplan-Scheduler, Alerting-Webhooks, Prometheus-Metriken und MCP.

> **Siehe auch:** [Home](Home) · [TV-Programm-Planer](TV-Programm-Planer) · [OpenAPI-Referenz (Repo)](https://github.com/positroniumlabs/relay-ts/blob/main/docs/OPENAPI.md)

---

## REST-API & Authentifizierung

- Die vollständige Spezifikation liegt unter [`docs/openapi.json`](https://github.com/positroniumlabs/relay-ts/blob/main/docs/openapi.json) und wird mit `npm run openapi:check` bzw. `npm run api:types:check` geprüft.
- **Authentifizierung**:
  - Session-Cookie (Dashboard-Login, geschützt durch Same-Origin-CSRF-Prüfung bei schreibenden Methoden)
  - API-Key (`Authorization: Bearer <key>`) mit granularen Scopes (`read:status`, `read:streamers`, `read:recordings`, `read:logs`, `control:stream`, `control:queue`, `control:overlays`, `manage:streamers`, `manage:media`, `admin`)
  - Telegram WebApp-Auth
- **Read-Scopes**: Kontroll-Flächen (`/api/settings`, `/api/api-keys`, `/api/system`, `/api/automations`) erfordern für API-Keys den Scope `admin`.
- **Echtzeit-Status**: Server-Sent Events (SSE) liefern Status, Playback und Logs an verbundene Dashboards.

---

## Automation-Flows & IF-Conditions

Workflows liegen in `data/automations.json` und werden im Dashboard unter **Programm & Automation → Automation & Flows** bearbeitet.

### `flow_condition`-Felder (ab v0.74.0)

| Feld | Wert |
| --- | --- |
| `state` | Aktueller Relay-Zustand (`idle`, `starting`, `live`, `reconnecting`, `paused`, `error`) |
| `active_streamer` | ID des aktiven Streamers |
| `sink_running` | `'true'` / `'false'` |
| `streamer_online` | `'true'` / `'false'` für `params.streamer_id` |
| `time_range` | Uhrzeitfenster `HH:MM-HH:MM` (mitternachtsübergreifend, z. B. `22:00-06:00`, Zeitzone konfigurierbar) |
| `program_current` | Name des aktiven TV-Programm-Slots |
| `program_next` | Name des nächsten Slots |
| `program_next_time` | Startzeit (`HH:MM`) des nächsten Slots |
| `program_filler_active` | `'true'` / `'false'` |
| `program_mode` | `disabled`, `manual_hold`, `slot`, `fallback`, `filler`, `idle` |

Unterstützte Operatoren: `equals`, `not_equals`, `contains`, `not_contains`, `is_empty`, `not_empty` (sowie implizit `in_range` bei `time_range`).

---

## Zeitplan-Scheduler

Der Scheduler (`data/schedules.json`, Modus `0600`) wertet aktive Regeln (`days`, `HH:MM`, IANA-Zeitzone) minütlich einmalig aus. Unterstützte Aktionen: `start_streamer`, `start_playlist`, `start_queue`, `start_screen`, `stop` und `playback`.

- API: `GET/POST /api/schedules`, `PUT/DELETE /api/schedules/:id`, `POST /api/schedules/:id/run`.

---

## Alerting-Webhooks

Konfiguriert über `settings.webhooks`, testbar per `POST /api/webhooks/test`:

- Formate: **Discord**, **Slack** oder **Generic JSON**
- 5-s-Timeout, optionales Event-Cooldown und HMAC-Signatur (`x-relay-signature`)
- Vollständig fehlerisoliert (Fehler erhöhen `webhook_errors_total`)

---

## Prometheus-Metriken & MCP

- **Prometheus / OpenMetrics**: `GET /api/metrics?format=prometheus` (oder `Accept: text/plain`) liefert alle Zähler plus Live-Status.
- **MCP (`/api/mcp`)**: Optional über `settings.mcp.require_auth` abgesichert; für API-Keys ist der Scope `admin` erforderlich.
