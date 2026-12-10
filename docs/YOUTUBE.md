# YouTube-Verwaltung

RELAY verbindet sich über OAuth 2.0 mit **einem** YouTube-Konto. Die Verbindung
wird für die Broadcast-Verwaltung (#18) genutzt: Login, automatische
Token-Erneuerung, Trennen sowie eine Übersicht der geplanten, laufenden und
beendeten Broadcasts inklusive Ingest-Health.

## Google-Cloud-Projekt einrichten

1. Projekt anlegen: https://console.cloud.google.com/projectcreate
2. **YouTube Data API v3** aktivieren:
   https://console.cloud.google.com/apis/library/youtube.googleapis.com
3. **Google Auth Platform** öffnen: https://console.cloud.google.com/auth/overview
   - Branding: App-Name `RELAY`, Support-E-Mail
   - Audience: `External` (oder `Internal` mit Google Workspace)
   - Data Access: `https://www.googleapis.com/auth/youtube.force-ssl`
4. **OAuth-Client** erstellen: https://console.cloud.google.com/apis/credentials
   - Typ: **Webanwendung**
   - Autorisierte Weiterleitungs-URI (exakt):
     `https://relay.positronium.dev/api/youtube/oauth/callback`
   - Lokal zusätzlich: `http://localhost:3000/api/youtube/oauth/callback`
5. Client-ID und Clientschlüssel in `.env` eintragen:

```bash
GOOGLE_CLIENT_ID=123456789012-abcdef.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-...
GOOGLE_REDIRECT_URI=https://relay.positronium.dev/api/youtube/oauth/callback
```

6. Container neu starten: `docker compose up -d`
7. Im Dashboard **YouTube → Konto verbinden** wählen und die Zustimmung erteilen.

Ohne `GOOGLE_CLIENT_ID` und `GOOGLE_CLIENT_SECRET` bleibt die Funktion
deaktiviert; das Dashboard zeigt dann einen Konfigurationshinweis.

## Publishing-Status

| Konfiguration | Refresh-Token |
| --- | --- |
| External + `Testing` | läuft nach **7 Tagen** ab |
| External + `In production` | kein 7-Tage-Ablauf, Warnung „nicht verifiziert“, 100-Nutzer-Cap |
| `Internal` (Workspace) | kein Ablauf, keine Verifizierung |

Für Dauerbetrieb muss die App **In production** sein oder `Internal` genutzt
werden. Nach dem Umschalten kann es einige Stunden dauern, bis der
Zustimmungsbildschirm den neuen Status übernimmt.

## Scopes und Quota

- Scope: `https://www.googleapis.com/auth/youtube.force-ssl`
  (Broadcasts, Streams, Statusübergänge, Thumbnails)
- Standardquota: **10.000 Units/Tag** pro Projekt
- Grobe Kosten: `liveBroadcasts.insert`, `liveStreams.insert`, `update`,
  `transition`, Thumbnail-Upload je ca. 50 Units; Listen je 1 Unit.

## Automatik und Overrides

Die Automation ist bewusst in Schichten aufgebaut, damit sie ohne Codeänderung
abgeschaltet oder je Broadcast angepasst werden kann:

```text
Defaults → config/settings.yml → .env (nur mit SETTINGS_ENV_OVERRIDES=true)
        → Request-Override beim Anlegen/Ändern
```

`config/settings.yml`:

```yaml
online:
  enabled: true
  preferred_auto_mode: idle_only  # off | idle_only | takeover

youtube:
  auto_transition: true           # Hauptschalter für Start/Stop-Automatik
  auto_mode: relay_only           # off | relay_only | all
  auto_start: true                # Broadcast beim Stream-Start live schalten
  auto_stop: true                 # Broadcast beim vollständigen Stop beenden
  auto_create_broadcast: true     # Broadcast beim Stream-Start anlegen, falls keiner existiert
  default_privacy: unlisted       # public | unlisted | private
  default_dvr: true
  broadcast_template:
    title_separator: ' · '
    title_modules:
      - { id: streamer, label: 'Streamer-Name', enabled: true, value: '{streamer}' }
      - { id: tiktok_title, label: 'TikTok-Titel', enabled: true, value: '{tiktok_title}' }
      - { id: badge, label: 'LIVE-Tag', enabled: true, value: 'LIVE' }
      - { id: date, label: 'Datum', enabled: false, value: '{date}' }
    description_modules:
      - id: intro
        label: 'Einleitung'
        enabled: true
        kind: intro
        content: 'Willkommen im Live-Restream von {streamer} (@{handle})!'
      - id: streamer_info
        label: 'Stream-Details'
        enabled: true
        kind: streamer_info
        content: "TikTok-Titel: {tiktok_title}\nKanal: {tiktok_url}\nGestartet am {date} um {time} Uhr"
      - id: streamer_note
        label: 'Streamer-Hinweis'
        enabled: true
        kind: streamer_note
        content: '{streamer_note}'
      - id: hashtags
        label: 'Hashtags'
        enabled: true
        kind: hashtags
        content: '#tiktoklive #livestream #{handle_clean}'
```

Entsprechende Umgebungsvariablen: `YOUTUBE_AUTO_TRANSITION`,
`YOUTUBE_AUTO_MODE`, `YOUTUBE_AUTO_START`, `YOUTUBE_AUTO_STOP`,
`YOUTUBE_DEFAULT_PRIVACY`, `YOUTUBE_DEFAULT_DVR`.

**Pro Broadcast** überschreibt ein Request die Defaults: `privacy` und
`enable_dvr` beim Anlegen/Ändern gelten nur für diesen Broadcast.
`POST …/publish`, `…/transition` und `…/assign` sind explizite Einzelaktionen
und ignorieren die Automatik vollständig.

Die Auswahl logik liegt in `src/core/youtube/automation.ts` und akzeptiert
zusätzlich einen Override-Resolver pro Broadcast-ID. Damit lässt sich später
eine lokale Ausnahme-Datei ergänzen, ohne die Automatik umzubauen.

## Broadcasts anlegen und planen

- **Anlegen** bindet den Broadcast immer an den RELAY-Ingest: aktiver
  Streamer, sonst bevorzugter (nach `priority`), sonst erster aktivierter mit
  Key. Ein neuer YouTube-Ingest wird nicht mehr still erzeugt. Fehlt ein Key,
  schlägt das Anlegen mit einer klaren Meldung fehl; der Key wird nie
  übertragen oder angezeigt.
- **Sichtbarkeit** ist standardmäßig `unlisted`. Ein späteres
  **Veröffentlichen** setzt `privacyStatus=public` mit einem einzigen
  `liveBroadcasts.update` – ca. 50 Quota-Einheiten, kein Polling.
- **Auto-Transition & Auto-Create:** RELAY verwaltet im Modus `relay_only` nur
  Broadcasts, die es selbst angelegt hat (`data/youtube-broadcasts.json`).
  Vorhandene Broadcasts werden innerhalb von ±30 Minuten um die geplante
  Startzeit automatisch live geschaltet. Ist `auto_create_broadcast: true`
  gesetzt und existiert am Ziel-Ingest noch kein passender Broadcast, legt
  `YouTubeAuthService.onStreamStarted` automatisch einen neuen Broadcast über
  den modularen Metadaten-Baukasten an, bindet ihn an den aktiven Stream-Key
  und schaltet ihn mit Retry-Schutz (`testing` → `live`) live. Ein In-Flight-Lock
  pro Stream-Key verhindert doppelte Broadcast-Anlagen bei schnellen Starts.
  Der Hook läuft erst, wenn der Sink tatsächlich sendet, nicht beim
  Quellenstart. Beim vollständigen Stop wird nur der RELAY-Broadcast beendet;
  Studio-/Quick-Live-Broadcasts bleiben unberührt. Pausenscreen und
  Streamerwechsel mit gleichem Key beenden nichts. Der Hook ist best-effort und
  beeinflusst den Stream nie; `auto_mode` steuert `off`, `relay_only` (Default)
  oder `all`.
- **Titel & Beschreibung:** Beim manuellen Anlegen kommen die Werte aus dem
  Formular; beim automatischen Anlegen (`auto_create_broadcast`) setzt der
  Baukasten (`src/core/youtube/metadata-builder.ts`) Titel und Beschreibung
  modular zusammen. Änderungen am laufenden Broadcast laufen über
  `PUT /api/youtube/broadcasts/:id`.

## Auto-Live-Modus (`idle_only`)

Der **Auto-Live-Modus** kombiniert den Online-Monitor mit der YouTube-Automatik
für einen vollautomatischen Standby-Betrieb ohne Unterbrechung laufender Shows:

1. **Aktivierung:** Über den 1-Klick-Schalter **Auto-Live** im Cockpit-Monitor-Header
   (`DashboardView.vue`), in **YouTube → Automatik & Auto-Live** oder über
   **Einstellungen → Online-Monitor**. Dabei werden `online.enabled = true`,
   `online.preferred_auto_mode = 'idle_only'` und `youtube.auto_create_broadcast = true`
   gesetzt.
2. **Startbedingung (strikt nur bei reinem Idle):** Der `PreferredSwitchCoordinator`
   startet den höchstpriorisierten Streamer mit `preferred: true` (kleinste
   `priority`) **ausschließlich**, wenn `state === 'idle'` gilt – es läuft also
   weder ein anderer Streamer noch eine Playlist, die Regie-Queue oder ein
   manueller Pausen-/Startbildschirm. Im Unterschied zu `takeover`
   (`auto_switch_preferred: true`) wird kein laufendes Programm unterbrochen.
3. **YouTube-Live anlegen & starten:** Sobald der YouTube-Sink läuft, erkennt
   `onStreamStarted` den aktiven Streamer sowie dessen aktuellen TikTok-Titel,
   legt bei Bedarf den YouTube-Broadcast mit den modularen Bausteinen an und
   schaltet ihn auf `live`.
4. **Offline-Pause & Abschluss:** Bricht der TikTok-Stream ab, wartet RELAY
   zunächst wie gewohnt mit Pausenscreen und Reconnect-Versuchen bis zum Ablauf
   von `pause.max_minutes`. Erst wenn das Pause-Limit erreicht ist (oder
   manuell gestoppt wird), beendet RELAY den Stream und setzt den von RELAY
   erstellten YouTube-Broadcast auf `complete` und kehrt in `idle` zurück.
   Ein manueller Stopp sperrt den gestoppten bevorzugten Streamer für 5 Minuten
   (`endedPreferred`), damit er nicht sofort wieder neu startet, solange er auf
   TikTok noch als online gelistet ist.

## Modularer Titel- & Beschreibungs-Baukasten

Unter **YouTube → Titel & Beschreibung (Baukasten)** (`BroadcastTemplateBuilder.vue`)
lassen sich YouTube-Metadaten aus frei sortier- und schaltbaren Bausteinen
zusammenstellen:

- **Titel-Baukasten (`title_modules` + `title_separator`):**
  - Jedes Modul besitzt Name, Aktiv-Schalter und Text/Platzhalter (Standard-Trenner
    `' · '`).
  - Ergeben Platzhalter keinen Wert (z. B. fehlender TikTok-Titel), wird das
    leere Modul automatisch übersprungen – ohne doppelte Trennzeichen.
  - Das Ergebnis wird automatisch auf maximal **100 Zeichen** (YouTube-Limit)
    begrenzt.
- **Beschreibungs-Baukasten (`description_modules`):**
  - Geordnete, einzeln aktivierbare Blöcke (`intro`, `streamer_info`,
    `streamer_note`, `links`, `hashtags`, `custom`).
  - Einzelzeilen innerhalb eines Blocks, deren Platzhalter komplett leer sind
    (z. B. `TikTok-Titel: {tiktok_title}` ohne Raumtitel), entfallen sauber.
  - Aktive Blöcke werden mit Leerzeile verbunden und auf maximal **5000 Zeichen**
    gekürzt.
- **Verfügbare Platzhalter:**

| Platzhalter | Bedeutung |
| --- | --- |
| `{streamer}` / `{name}` | Anzeigename des Streamers |
| `{handle}` | TikTok-Handle ohne `@` |
| `{handle_clean}` | Bereinigtes Handle für Hashtags (nur `[a-zA-Z0-9_]`) |
| `{tiktok_url}` | Profil-URL (`https://www.tiktok.com/@<handle>`) |
| `{tiktok_title}` | Aktuell aufgelöster TikTok-Streamtitel (falls vorhanden) |
| `{streamer_note}` | Individueller Hinweistext aus dem Streamer-Profil |
| `{date}` | Aktuelles Datum (`Europe/Berlin`, `DD.MM.YYYY`) |
| `{time}` | Aktuelle Uhrzeit (`Europe/Berlin`, `HH:MM`) |
| `{weekday}` | Ausgeschriebener Wochentag auf Deutsch |

- **Pro-Streamer-Overrides:** Im Streamer-Editor (`StreamerEditor.vue`) können
  optional `youtube_title_template` (überschreibt die globalen Titel-Module für
  diesen Streamer) und `youtube_description_note` (speist `{streamer_note}`)
  hinterlegt werden.
- **Live-Vorschau:** `POST /api/youtube/metadata/preview` rendert Entwürfe für
  einen gewählten Test-Streamer inklusive Zeichenzähler in Echtzeit.

### Quota-Kosten (ca.)

| Aktion | Units |
| --- | --- |
| Broadcast anlegen (`insert`) | 50 |
| Ingest anlegen (`liveStreams.insert`) | 50 |
| Binden (`bind`) | 50 |
| Statuswechsel (`transition`) | 50 |
| Aktualisieren / Veröffentlichen | 50 |
| Listen (`list`) | 1 |

Bei 10.000 Units/Tag sind das ca. 60–70 vollständige Anlege-Vorgänge pro Tag.
Die Broadcast-Liste wird 20 s gecacht.

## Tokenablage

- Datei: `data/youtube-auth.json`, Modus `0600`
- Klartext (kein AES), damit ein Wechsel von `SESSION_SECRET` die Verbindung
  nicht zerstört
- Enthält Access-Token, Refresh-Token, Ablaufzeit, Scope und Kanalname
- Tokens werden **nie** über die API ausgeliefert oder geloggt
- Beim Trennen wird der Token bei Google widerrufen und die Datei gelöscht
- `data/` ist aus Git ausgeschlossen; Backups enthalten die Datei, solange sie
  nicht explizit ausgenommen wird

## Verhalten

- Access-Tokens werden 60 s vor Ablauf automatisch erneuert.
- Antwortet Google mit `invalid_grant`, gilt die Verbindung als abgelaufen: die
  Datei wird gelöscht und das Dashboard verlangt ein erneutes Verbinden.
- Der OAuth-Flow nutzt State + PKCE (S256); der State ist einmalig und 10
  Minuten gültig. Der Callback ist der einzige unauthentifizierte API-Endpunkt.
- Es wird immer `prompt=consent` angefordert, damit Google zuverlässig einen
  Refresh-Token ausstellt.

## API

| Methode | Endpunkt | Beschreibung |
| --- | --- | --- |
| `GET` | `/api/youtube/status` | Verbindungsstatus ohne Tokens |
| `PUT` | `/api/youtube/automation` | Automatik, `auto_create_broadcast` & Baukasten speichern |
| `POST` | `/api/youtube/metadata/preview` | Vorschau für modularen Titel & Beschreibung rendern |
| `GET` | `/api/youtube/broadcasts` | Broadcasts inkl. Status und Ingest-Health |
| `GET` | `/api/youtube/chat` | Live-Chat-Nachrichten eines Broadcasts abrufen |
| `POST` | `/api/youtube/broadcasts` | Broadcast anlegen und binden |
| `PUT` | `/api/youtube/broadcasts/:id` | Titel, Beschreibung, Zeit, Sichtbarkeit |
| `POST` | `/api/youtube/broadcasts/:id/publish` | Sichtbarkeit auf `public` setzen |
| `POST` | `/api/youtube/broadcasts/:id/transition` | `testing`, `live`, `complete` |
| `POST` | `/api/youtube/broadcasts/:id/assign` | Ingest eines Streamers binden |
| `DELETE` | `/api/youtube/broadcasts/:id` | Broadcast löschen |
| `GET` | `/api/youtube/oauth/start` | `{ url }` für die Google-Zustimmung |
| `GET` | `/api/youtube/oauth/callback` | Google-Redirect; State + PKCE, ohne Session |
| `POST` | `/api/youtube/oauth/disconnect` | Token widerrufen und Verbindung löschen |

## Fehlerbehebung

- **`redirect_uri_mismatch`**: URI im OAuth-Client stimmt nicht exakt mit
  `GOOGLE_REDIRECT_URI` überein (kein trailing slash, `https`).
- **`invalid_client`**: Client-ID/Secret falsch oder aus einem anderen Projekt.
- **`invalid_grant` nach ca. 7 Tagen**: App steht noch auf `Testing`; auf
  `In production` umstellen und neu verbinden.
- **`quotaExceeded`**: Tageslimit erreicht; Retry-Loops vermeiden.
- **Kanalname leer**: Konto hat keinen YouTube-Kanal oder `channels.list` wurde
  abgelehnt; die Verbindung bleibt trotzdem gültig.

## Grenzen

- Ein Konto pro RELAY-Instanz; keine Multi-Account-Verwaltung.
- Broadcast-Liste ist auf eine Seite (50 Einträge) begrenzt.
- Ingest-Keys aus `liveStreams.cdn` werden bewusst verworfen und nie ausgeliefert.
- Keine YouTube-Analytics oder Chat-Moderation.
