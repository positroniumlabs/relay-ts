# OpenAPI

Die HTTP-API wird als OpenAPI-3.1-Dokument gepflegt. `src/api/openapi/index.ts`
verbindet die Routen unter `paths/` mit den Schemas in `components.ts`.
`src/api/openapi.ts` exportiert das Dokument. Die erzeugte Datei liegt unter
`docs/openapi.json`.

## Erzeugen und prüfen

```bash
npm run openapi:generate   # docs/openapi.json neu schreiben
npm run openapi:check      # Dokument prüfen
npm run api:types          # src/web/src/api/generated.ts aus dem Dokument erzeugen
npm run api:types:check    # generierte Schematypen und Pfade prüfen
```

`npm run check` und die GitHub-CI führen beide Prüfungen aus. Der Test
`tests/openapi.test.ts` stellt zusätzlich sicher, dass jede registrierte
`/api`-Route im Dokument vorkommt und alle `$ref`-Verweise auflösbar sind.

## Abruf

- `GET /api/openapi.json` liefert die Spezifikation.
- Der Endpunkt liegt unter `/api` und ist damit durch die normale
  API-Authentifizierung geschützt.
- Eine Swagger-UI ist bewusst nicht eingebunden. Die Spezifikation kann
  extern (z. B. mit Swagger Editor oder Redoc) geöffnet werden.

## Authentifizierung

Definiert sind drei Sicherheitsschemata:

| Schema | Art |
|---|---|
| `cookieAuth` | Session-Cookie `relay_session` |
| `bearerAuth` | `Authorization: Bearer <API-TOKEN>` |
| `basicAuth` | Basic Auth mit Passwort oder API-Token |

Öffentlich bleiben nur Health-Check, Auth-Methoden/-Login, Telegram-Login und
der Google-OAuth-Callback. Alle anderen Endpunkte erben die globale
`security`-Vorgabe.

## Neue Routen

1. Route in `src/api/routes/` registrieren.
2. Metadaten in `src/api/openapi/paths/` und bei Bedarf Schemas in
   `src/api/openapi/components.ts` ergänzen.
3. `npm run openapi:generate` und anschließend `npm run api:types` ausführen.
4. Bei Nutzung im Dashboard die Methode im passenden Fachmodul ergänzen.
   Neue Gruppen zusätzlich in `client.ts` einbinden.
5. `npm run check` ausführen und die Änderungen an Dokument und Typen einchecken.

## Typisierter Client

Das Dashboard importiert `api`, `ApiError`, `errorMessage` und
`setUnauthorizedHandler` aus `src/web/src/api/client.ts`. Die Datei bündelt
die Fachmodule und exportiert die bisherigen Schnittstellen. Fachmodule
importieren den HTTP-Transport direkt, damit kein Importzyklus entsteht.

| Datei unter `src/web/src/api/` | Öffentliche Methoden und Gruppen |
|---|---|
| `access.ts` | `auth`, `apiKeys` |
| `sources.ts` | `streamers`, `discovery`, `quickstart` |
| `playback.ts` | `playlists`, `queue`, `playback`, `countdown` |
| `media.ts` | `media`, `recordings` |
| `studio.ts` | `overlays`, `overlayMedia`, `overlayAlerts`, `scenes`, `chat` |
| `screens.ts` | `screens`, `pause` |
| `automation.ts` | `schedules`, `automations` |
| `youtube.ts` | `youtube` |
| `soundboard.ts` | `soundboard` |
| `system.ts` | `status`, `settings`, `system`, `webhooks`, `logs`, `audit` |
| `integrations.ts` | `earnings`, `blizzard` |

`http.ts` verarbeitet JSON, FormData, Downloads, Abbrüche und API-Fehler.
Die Anwendung registriert einen gemeinsamen Handler für HTTP 401. Einzelne
Methoden wie der Login behandeln 401 lokal. `media-upload.ts` verwendet
XMLHttpRequest für Fortschrittsmeldungen und teilt Dateien ab 16 MiB in
Blöcke auf. Auch dieser Pfad nutzt die gemeinsame Fehlerbehandlung.

`types.ts` enthält die manuell gepflegten Dashboard-Modelle.
`generated.ts` enthält die aus OpenAPI erzeugten Schematypen und `ApiPath`.
`tests/type-parity.test.ts` prüft die Kompatibilität der Streamer- und
Playlist-Modelle. `tests/web/dashboard-api.test.ts` prüft das Verhalten
des Clients mit simulierten HTTP-Antworten.
