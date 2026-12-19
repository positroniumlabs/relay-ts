import { PlaylistSchema, PlaylistUpdateSchema, SettingsSchema, SettingsUpdateSchema, StreamerSchema, StreamerUpdateSchema } from '../../core/config/schema.js';
import { VERSION } from '../../version.js';
import { STATUS_STATES, errorResponse, schemaOf, ref } from './helpers.js';

export const components = {
  schemas: {
    Error: {
      type: 'object',
      required: ['error'],
      properties: {
        error: {
          type: 'object',
          required: ['code', 'message'],
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
            details: { type: 'array', items: {} },
          },
        },
      },
    },
    Ok: {
      type: 'object',
      properties: { ok: { type: 'boolean', example: true } },
    },
    Status: {
      type: 'object',
      required: ['state', 'version'],
      properties: {
        state: { type: 'string', enum: [...STATUS_STATES] },
        active_streamer_id: { type: ['string', 'null'] },
        active_streamer_name: { type: ['string', 'null'] },
        active_scene_id: { type: ['string', 'null'] },
        active_scene_name: { type: ['string', 'null'] },
        manual_screen: { type: ['string', 'null'], enum: ['startup', 'pause', null] },
        uptime_seconds: { type: 'number' },
        started_at: { type: ['string', 'null'], format: 'date-time' },
        source: { type: 'object' },
        relay: { type: 'object' },
        sink: { type: 'object' },
        watchdog: { type: 'object' },
        auto_refresh: { type: 'object' },
        chat: { type: 'object' },
        media: { type: ['object', 'null'] },
        replay_chat: { type: ['object', 'null'] },
        countdown: { type: ['object', 'null'] },
        version: { type: 'string', example: VERSION },
      },
    },
    StatusEnvelope: {
      type: 'object',
      required: ['ok', 'status'],
      properties: { ok: { type: 'boolean' }, status: ref('Status') },
    },
    Queue: {
      type: 'object',
      required: ['entries', 'playing'],
      properties: {
        entries: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'channel', 'kind', 'label'],
            properties: {
              id: { type: 'string' },
              channel: { type: 'string' },
              kind: { type: 'string', enum: ['file', 'streamer', 'screen'] },
              label: { type: 'string' },
            },
          },
        },
        playing: { type: 'boolean' },
        index: { type: ['integer', 'null'] },
      },
    },
    QueueResponse: {
      type: 'object',
      required: ['queue'],
      properties: { queue: ref('Queue') },
    },
    QueueEnvelope: {
      type: 'object',
      required: ['ok', 'status', 'queue'],
      properties: { ok: { type: 'boolean' }, status: ref('Status'), queue: ref('Queue') },
    },
    Health: {
      type: 'object',
      required: ['status', 'version', 'state'],
      properties: {
        status: { type: 'string', example: 'ok' },
        version: { type: 'string', example: VERSION },
        uptime_seconds: { type: 'number' },
        state: { type: 'string', enum: [...STATUS_STATES] },
        source: { type: 'object' },
        relay: { type: 'object' },
        sink: { type: 'object' },
        pause: { type: 'object' },
      },
    },
    AuthMethods: {
      type: 'object',
      properties: {
        auth_required: { type: 'boolean' },
        password_auth: { type: 'boolean' },
        totp_enabled: { type: 'boolean' },
        telegram_auth: { type: 'boolean' },
        telegram_bot_username: { type: 'string' },
      },
    },
    TotpStatus: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        enabled_at: { type: ['string', 'null'] },
        recovery_codes_remaining: { type: 'integer' },
        pending_setup: { type: 'boolean' },
        password_configured: { type: 'boolean' },
      },
    },
    AuthMe: {
      type: 'object',
      properties: {
        authenticated: { type: 'boolean' },
        auth_required: { type: 'boolean' },
        version: { type: 'string' },
        user: { type: ['string', 'null'] },
      },
    },
    TelegramLoginRequest: {
      type: 'object',
      properties: {
        token: { type: 'string' },
        bot_username: { type: 'string' },
        deep_link: { type: 'string' },
        expires_in: { type: 'number', example: 600 },
      },
    },
    Streamer: schemaOf(StreamerSchema),
    DiscoveryHit: {
      type: 'object',
      required: ['handle', 'display_name', 'live', 'source', 'fetched_at'],
      properties: {
        handle: { type: 'string' },
        display_name: { type: 'string' },
        avatar_url: { type: ['string', 'null'] },
        cover_url: { type: ['string', 'null'] },
        bio: { type: ['string', 'null'] },
        title: { type: ['string', 'null'] },
        live: { type: 'boolean' },
        viewers: { type: ['number', 'null'] },
        age_restricted: { type: 'boolean' },
        source: { type: 'string' },
        fetched_at: { type: 'string', format: 'date-time' },
      },
    },
    DiscoveryProviderStatus: {
      type: 'object',
      required: ['name', 'status'],
      properties: {
        name: { type: 'string' },
        status: { type: 'string', enum: ['online', 'offline', 'rate_limited'] },
        last_error: { type: ['string', 'null'] },
        last_ok_at: { type: ['string', 'null'], format: 'date-time' },
      },
    },
    DiscoveryResponse: {
      type: 'object',
      required: ['hits', 'providers', 'fetched_at'],
      properties: {
        hits: { type: 'array', items: ref('DiscoveryHit') },
        providers: { type: 'array', items: ref('DiscoveryProviderStatus') },
        fetched_at: { type: 'string', format: 'date-time' },
      },
    },
    StreamerUpdate: schemaOf(StreamerUpdateSchema),
    StreamerList: {
      type: 'object',
      required: ['streamers'],
      properties: { streamers: { type: 'array', items: ref('Streamer') } },
    },
    StreamerEnvelope: {
      type: 'object',
      required: ['streamer'],
      properties: { streamer: ref('Streamer') },
    },
    Playlist: schemaOf(PlaylistSchema),
    PlaylistUpdate: schemaOf(PlaylistUpdateSchema),
    PlaylistList: {
      type: 'object',
      required: ['playlists'],
      properties: { playlists: { type: 'array', items: ref('Playlist') } },
    },
    PlaylistEnvelope: {
      type: 'object',
      required: ['playlist'],
      properties: { playlist: ref('Playlist') },
    },
    Settings: schemaOf(SettingsSchema),
    SettingsUpdate: schemaOf(SettingsUpdateSchema),
    Earnings: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        status: { type: 'string' },
        net: { type: ['number', 'null'] },
        gross: { type: ['number', 'null'] },
        coins: { type: ['number', 'null'] },
        currency: { type: 'string' },
      },
    },
    BlizzardCharacter: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        stale: { type: 'boolean' },
        region: { type: 'string' },
        namespace: { type: 'string' },
        slug: { type: 'string' },
        fetched_at: { type: ['string', 'null'] },
        error: { type: ['string', 'null'] },
        character: { type: ['object', 'null'] },
      },
    },
  },
  securitySchemes: {
    cookieAuth: {
      type: 'apiKey',
      in: 'cookie',
      name: 'relay_session',
    },
    bearerAuth: {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'API-Token',
    },
    basicAuth: {
      type: 'http',
      scheme: 'basic',
    },
  },
  responses: {
    Unauthorized: errorResponse('Nicht authentifiziert'),
    BadRequest: errorResponse('Ungültige Anfrage'),
  },
};

