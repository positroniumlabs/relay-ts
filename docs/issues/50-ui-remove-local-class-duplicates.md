## Ziel

Lokale CSS-Klassen, die bereits existierende globale Klassen oder UI-Primitives duplizieren, entfernen und die verbleibenden Stellen auf die globalen Klassen umziehen. Die Workbench-Token-Migration (v0.45.0) hat alle Werte vereinheitlicht — die strukturellen Duplikate bleiben bestehen und sollen nicht weiter wachsen.

## Hintergrund

Bei der Design-Migration wurden folgende Duplikate bewusst nicht angefasst (nur Werte tokenisiert), um den Rollout nicht zu riskieren:

- **`StreamersView.vue`** – `.group-chip` dupliziert die globale `.chip` (LogsView nutzt sie korrekt); `.chip-count` ebenfalls mit eigenem Styling.
- **`SoundboardView.vue`** – lokale `.field`-Duplikate (:694 ff.) und eigenes `.modal-backdrop`/`.modal-card` statt `ModalDialog.vue`/`ConfirmDialog.vue`.
- **`DiscoveryView.vue`** – lokale `.empty`, `.search-icon`, `.page-header`, `.topic-chip`, `.provider-pill` statt globaler `.chip`/`.badge`/`.page-head`.
- **`AutomationsView.vue`** – Drawer-Inputs und Buttons (:1792–1929) duplizieren `.field`/`.btn`/`.hw-btn`.

## Umfang & Umsetzung

- Je Datei prüfen, ob die lokale Klasse tatsächlich identisches Verhalten hat (inkl. Modifier-Zustände wie `:hover`, `.active`, Fokus-Ringe).
- Wo identisch: lokale Klasse löschen, Template auf die globale Klasse bzw. Komponente umziehen.
- Wo fast identisch: die globale Klasse nutzen und die Abweichung als zusätzliche Klasse daneben setzen (z. B. `.chip.sb-narrow`), statt den kompletten Block zu kopieren.
- Soundboard-Modal auf `ModalDialog.vue` migrieren; dabei das Verhalten (Esc, Backdrop-Klick, Fokus-Falle) prüfen.
- Keine optischen Änderungen — das Design bleibt 1:1 erhalten; nur Struktur.

## Akzeptanzkriterien

- [x] Die vier genannten Dateien nutzen die globalen Klassen/Komponenten; die aufgelisteten lokalen Duplikate sind entfernt.
- [x] Kein visueller Unterschied (Dark- und Light-Theme) in den vier Views.
- [x] `npm run check`, `npm run build` und `npm run test:e2e` laufen fehlerfrei durch.
