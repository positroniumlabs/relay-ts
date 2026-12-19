# Troubleshooting

Praktische Checkliste für typische Betriebs- und Streaming-Probleme.

> **Siehe auch:** [Home](Home) · [Architektur & Signalfluss](Architektur) · [Installation & Betrieb](Installation-und-Betrieb)

---

## 1. TikTok-Stream wird nicht aufgelöst oder bleibt „offline“

- **Auflösungs-Reihenfolge:** RELAY prüft `/api-live/user/room`, fällt bei Bedarf auf das Profil-SSR (`https://www.tiktok.com/@<handle>`) und anschließend `/@<handle>/live` sowie `webcast.tiktok.com/webcast/room/info` zurück.
- **Session-Cookies pro Streamer (#95):** Prüfe, ob `streamer.tiktok_account` auf ein gültiges Konto in `data/tiktok-accounts.json` verweist (`data/cookies/<id>.txt`, Modus `0600`). Ein gelöschtes Konto fällt mit einmaliger Warnung auf das aktive Konto zurück.
- **Unbekannte/umbenannte Handles:** Gelten im Online-Monitor als „unbekannt“ (lösen kein falsches Offline-Event aus).

---

## 2. Live-Chat / Zuschauerzahlen fehlen

- **Primärclient (`DirectWebcastClient`, `tiklive/core`):** Verbindet direkt über die aufgelöste `roomId` (inkl. Streamer-Session-Cookies für 18+-Räume) mit Backoff (`30 s` → `5 Min.`).
- **Legacy-Fallback (`tiktok-live-connector`):** Greift nur, wenn keine `roomId` vorliegt oder `tiklive` scheitert (bei `rate_limit_daily_rooms_day` gilt ein 30-Min.-Cooldown).
- **Zuschauerzahl (`status.chat.viewers`):** Verwendet `roomUser.total`; frische WebSocket-Events haben Vorrang vor dem 15-s-Poll.

---

## 3. Hardware-Encoder fällt auf `libx264` zurück

- Beim Start führt RELAY einen kurzen Testencode mit echten Laufzeit-Argumenten aus.
- Prüfe die Start-Logs (`journalctl -u relay -n 100 --no-pager`) auf fehlende Treiber, Geräte-Permissions (z. B. `/dev/dri/renderD128` bei QSV) oder nicht unterstützte Optionskombinationen.
- `video.encoder: auto` wählt in der Reihenfolge **NVENC → QSV → AMF → libx264**.

---

## 4. YouTube buffert, DTS-Fehler oder RTMP-Disconnects

- `source.reencode: on_reconnect` (Standard) verhindert Mid-GOP-Fehler nach Reconnects, indem ein sauberer IDR-Keyframe erzeugt wird.
- Der Sink nutzt `-avoid_negative_ts make_zero`, `-max_interleave_delta 0` und `-tcp_nodelay 1 -rw_timeout 15000000`.
- Bei ≥ 10 DTS-Fehlern in 15 s startet RELAY den Sink kontrolliert neu.
- **RTMP-Live-Monitoring:**

```bash
node scripts/monitor-sink.mjs
```

Das Skript misst sekündlich physische RTMP-Mbit/s (`ss -tinp`), `relayIn`-Rate, `Send-Q`/RTT und `journalctl`-Events nach `logs/sink-monitor.jsonl`.

---

## 5. Hoher Speicherverbrauch bei aktiviertem DelayBuffer

- Der `CompositorEngine`-Delay-Puffer hält rohe Video- und PCM-Frames. Prüfe `delay_buffer.compositor_max_mib` (Standard `3072 MiB`) und reduziere bei Bedarf `delay_buffer.size`.

---

## 6. TV-Programm-Planer schaltet nicht um

- Prüfe im Tab **Programm & Automation → TV-Programm**:
  1. Ist **Automatik aktivieren** (`auto_enabled: true`) eingeschaltet?
  2. Steht der Status auf **`Manuell / HOLD`**? Ein manueller Screen oder HOLD hat immer Vorrang.
  3. Gibt es Konflikte/Überlappungen in der Wochen-Timeline?
  4. Liegt ein Fehler in `controller.last_error` vor (z. B. fehlender YouTube-Stream-Key für lokale Filler-Videos)?

---

## 7. Health-Check & schnelle Diagnose

```bash
curl -fsS https://relay.positronium.dev/health
journalctl -u relay -n 80 --no-pager
```

Über `GET /api/metrics?format=prometheus` lassen sich alle internen Zähler (inkl. `sink_silence_events_total` und `webhook_errors_total`) einsehen.
