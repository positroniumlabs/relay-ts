## Ziel

Die semantische Zuordnung der Node-Farben im Automation-Canvas schärfen. Nach der Token-Migration (v0.45.0) teilen sich mehrere Node-Typen dieselben Tokens, weil die begrenzte Token-Palette auf 19 ehemals individuelle Farben abgebildet wurde:

- `trigger_stream_state`, `trigger_schedule`, `trigger_vital_threshold` → `--warning`
- `trigger_streamer_status`, `flow_condition`, `flow_cooldown` → `--success`
- `trigger_webhook`, `flow_delay`, `action_telegram`, `action_webhook` → `--accent`
- `trigger_chat_event`, `action_send_chat` → `--module-chat`
- `action_start_playlist`, `action_queue_item`, `action_screen`, `action_overlay_scene` → `--module-media`
- `action_restart_sink` → `--module-sink`
- `action_switch_streamer` → `--module-relay`

## Hintergrund

Alle Farben fließen über `:style`-Bindings in Inline-Styles (DOM/SVG, kein Canvas-2D), können also beliebig auf CSS-Variablen zeigen. Die aktuelle Zuordnung ist konsistent, aber farblich verarmt: Im Katalog und auf der Canvas-Fläche sind Trigger bzw. Aktionen nicht mehr eindeutig unterscheidbar. Ziel ist eine Palette, die sowohl die Workbench-Tokens nutzt als auch die Lesbarkeit der Automations-Typen erhält.

## Umfang & Umsetzung

- Entscheidung: Either feingranulare `-soft`-Varianten der `--module-*`-Tokens auch für fehlende Domänen ergänzen (z. B. `--module-telegram`, `--module-webhook`), oder bewusst bei der kompakten Zuordnung bleiben und stattdessen über Icon/Form/Label unterscheiden (Katalog-Chips, Node-Header).
- Farbgebung zentral in `AutomationsView.vue` (`:61–199`) pflegen; keine Streuung in Unterstile.
- Dark- und Light-Theme berücksichtigen (Light-Modul-Paletten existieren bereits in `tokens.css`).
- Konsistenz mit `ModuleVital`/Vitals-Farbwelt wahren (hue = identity).

## Akzeptanzkriterien

- [ ] Jeder Trigger-/Aktions-Typ ist im Katalog und auf der Canvas eindeutig erkennbar (Farbe, Form oder Icon).
- [ ] Farben kommen ausschließlich aus `tokens.css` (ggf. neu ergänzte Module-Tokens).
- [ ] Dark- und Light-Theme geprüft.
- [ ] `npm run check`, `npm run build` und `npm run test:e2e` laufen fehlerfrei durch.
