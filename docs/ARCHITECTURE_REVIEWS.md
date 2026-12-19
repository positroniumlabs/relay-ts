# Architecture Reviews (#126, #127)

Stand: **v0.71.1**

## `src/core/supervisor/supervisor.ts` (~1,905 LOC) — #126

Bereits ausgelagert:
- `state-machine.ts`, `playlist-controller.ts`, `queue-controller.ts`, `reconnect-policy.ts`, `pause-limit.ts`
- `sink-controller.ts`, `overlay-runtime.ts`, `settings-applier.ts`, `source-session.ts`

Sinnvolle nächste Extraktions-Schnittstellen (risikoarm, schrittweise):
1. **Metrics & Status Snapshot Builder** (`status-builder.ts`): Bündelung der Prometheus-/SSE-Felder (`getStatus()`, Watchdog-/Delay-Metriken).
2. **Pause/Screen Lifecycle Coordinator** (`screen-coordinator.ts`): `startScreenLocked()`, automatische Offline-Pause (`pause.grace_seconds`, `pause.max_minutes`) und Rückkehr zur Quelle.
3. **File/Media Playback Helper** (`media-playback.ts`): `startFileLocked()` inkl. Seek-Offset & Countdown-Filter.

## `src/core/relay/compositor.ts` (~1,838 LOC) — #127

Kritischer Echtzeit-Pfad (Video `1000/fps` ms → `pipe:0`, Audio `20` ms / `3840` B → `pipe:6`).

Beobachtungen:
- Die TCP-Ingest-Server-Logik (Verbindungsaufbau, Disconnect-Handling, Frame-Framing) ist klar von der driftkompensierten Ausgabe-Taktung trennbar.
- Für **Multi-Slot (#111)** empfiehlt sich im nächsten Schritt ein eigener `FrameMixer` (`src/core/relay/frame-mixer.ts`), der `computeSlotRects()` und `mixSlotAudioPcm()` aus `src/core/multiview/schema.ts` nutzt, **ohne** den `single`-Pfad zu verlangsamen.
- Ein Big-Bang-Umbau wird bewusst vermieden, um PTS-/A-V-Sync-Regressionen am Live-Sink auszuschließen.
