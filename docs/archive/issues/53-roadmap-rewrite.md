## Ziel

`docs/ROADMAP.md` neu aufsetzen. Das Dokument ist als Archiv markiert (Stand 0.7.0 im Header, inhaltlich bei v0.36.2 abgebrochen, aktuelle Version 0.44.0); die Meilensteine 0.37–0.44 — darunter Discovery-Panel, TikTok-Sessions pro Streamer (#95), Musik-Soundboard (#96), zentrale Abspielsteuerung (#94) und der komplette Industrial-Workbench-Redesign — fehlen vollständig, und abgeschlossene Features (#94) standen noch auf „geplant".

## Hintergrund

Die Roadmap ist das Planungsdokument des Repos und dient `scripts/create-issues.sh` als Quelle für Issue-Entwürfe. In ihrem aktuellen Zustand vermittelt sie einen acht Minor-Versionen alten Projektstand und ist als Arbeitsinstrument unbrauchbar. Der Vermerk „Bekannte offene Punkte" in `AGENTS.md` (Telegram-Komfortbefehle, ASR/Vosk-Wort-Tracker, Per-Streamer-Log-Ansicht, Versions-Overlay/Chat-Einnahmenkarte) ist de facto die inoffizielle Roadmap.

## Umfang & Umsetzung

- Abgeschlossene Meilensteine 0.37–0.44 kompakt nachtragen (je 3–6 Zeilen, mit Verweis auf die zugehörigen Issues #92–#96 und den Workbench-Redesign).
- Die „Bekannten offenen Punkte" aus `AGENTS.md` als neue priorisierte Einträge übernehmen und mit Issue-Entwürfen unter `docs/issues/` hinterlegen.
- Header mit aktuellem Stand/Version versehen; Archiv-Vermerk entfernen.
- Optional: künftig pro Release einen kurzen Meilenstein-Eintrag pflegen, damit das Dokument nicht wieder veraltet.

## Akzeptanzkriterien

- [ ] Header zeigt die aktuelle Version.
- [ ] Meilensteine 0.37–0.44 sind nachgetragen und faktisch korrekt (keine „geplant"-Einträge für bereits veröffentlichte Features).
- [ ] Die offenen Punkte aus `AGENTS.md` sind als priorisierte Roadmap-Einträge mit Issue-Entwürfen hinterlegt.
- [ ] `AGENTS.md` verweist weiterhin korrekt auf `docs/ROADMAP.md`.
