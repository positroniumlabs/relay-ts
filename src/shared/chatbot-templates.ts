import { formatChatbotPoints } from './chatbot-points.js';
import {
  getBuiltInCommandName,
  type ChatbotBuiltInCommandId,
  type ChatbotCommandAliases,
} from './chatbot-commands.js';

export type ChatbotTemplateGroupId =
  | 'points'
  | 'games'
  | 'minigames'
  | 'restream'
  | 'viewer'
  | 'community'
  | 'longbets'
  | 'silvester';

export interface ChatbotTemplateGroup {
  id: ChatbotTemplateGroupId;
  label: string;
  description: string;
}

export const CHATBOT_TEMPLATE_GROUPS: readonly ChatbotTemplateGroup[] = [
  { id: 'points', label: 'Punkte & Moderation', description: 'Kontostand, Rangliste, Punkteversand und Mod-Buchungen' },
  { id: 'games', label: 'Spiele', description: 'Gamble, Slots und Heist' },
  { id: 'minigames', label: 'Minispiele', description: 'Bosskampf, Tagesbonus, Serie, Abstimmung und Buchstabensalat' },
  { id: 'restream', label: 'Restream & PK', description: 'Quellenansage, Stream-Infos, PK-Wetten und Coin-Regen' },
  { id: 'viewer', label: 'Zuschauer-Befehle', description: 'Musik, Soundboard-Liste, Wünsche und Hilfe' },
  { id: 'community', label: 'Community & Shop', description: 'Schätzrunde, Verlosung, Quiz, Duell, Gemeinschaftsziel und Shop' },
  { id: 'longbets', label: 'Langzeitwetten', description: 'Einsätze, Status und Auflösung von Langzeitwetten' },
  { id: 'silvester', label: 'Silvester-Special', description: 'Raketen-Salven, Mitternachts-Prost, Orakel und Live-Raum-Tippspiel' },
] as const;

export interface ChatbotTemplatePlaceholder {
  key: string;
  label: string;
  sample: string;
}

function ph(key: string, label: string, sample: string): ChatbotTemplatePlaceholder {
  return { key, label, sample };
}

export const CHATBOT_MESSAGE_TEMPLATES = [
  // Points & Mod
  {
    id: 'points',
    commandId: 'points',
    group: 'points',
    label: 'Punktestand',
    defaultText: '{{user}} Du hast {{points}} {{currency}}.',
    placeholders: [
      ph('user', 'Erwähnung des Zuschauers', '@MaxLive'),
      ph('points', 'Aktueller Kontostand', '420'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'top',
    commandId: 'top',
    group: 'points',
    label: 'Rangliste',
    defaultText: 'Top {{currency}}: {{list}}',
    placeholders: [
      ph('currency', 'Währungsname', 'Coins'),
      ph('list', 'Formatierte Top-Liste', '1. MaxLive: 540 | 2. Anna: 320'),
    ],
  },
  {
    id: 'top_empty',
    commandId: 'top',
    group: 'points',
    label: 'Rangliste (leer)',
    defaultText: 'Noch keine {{currency}} vergeben.',
    placeholders: [ph('currency', 'Währungsname', 'Coins')],
  },
  {
    id: 'give',
    commandId: 'give',
    group: 'points',
    label: 'Punkte verschenken',
    defaultText: '{{from}} gibt {{amount}} {{currency}} an {{to}} (Stand: {{from_points}} / {{to_points}}).',
    placeholders: [
      ph('from', 'Absender', '@MaxLive'),
      ph('to', 'Empfänger', '@Anna'),
      ph('amount', 'Betrag', '50'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('from_points', 'Neuer Stand Absender', '370'),
      ph('to_points', 'Neuer Stand Empfänger', '370'),
    ],
  },
  {
    id: 'addpoints',
    commandId: 'addpoints',
    group: 'points',
    label: 'Mod: Punkte ändern',
    defaultText: '{{target}} hat jetzt {{points}} {{currency}}.',
    placeholders: [
      ph('target', 'Zielnutzer', '@Anna'),
      ph('points', 'Neuer Kontostand', '500'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('amount', 'Änderungsbetrag', '100'),
    ],
  },
  {
    id: 'setpoints',
    commandId: 'setpoints',
    group: 'points',
    label: 'Mod: Punkte setzen',
    defaultText: '{{target}} hat jetzt {{points}} {{currency}}.',
    placeholders: [
      ph('target', 'Zielnutzer', '@Anna'),
      ph('points', 'Gesetzter Kontostand', '500'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },

  // Games
  {
    id: 'gamble_win',
    commandId: 'gamble',
    group: 'games',
    label: 'Gamble: Gewinn',
    defaultText: '{{user}} [🎲 {{roll}}] Gewonnen! +{{delta}} {{currency}} (Stand: {{points}})',
    placeholders: [
      ph('user', 'Zuschauer', '@MaxLive'),
      ph('roll', 'Würfelzahl (1–100)', '74'),
      ph('delta', 'Gewinn', '100'),
      ph('amount', 'Einsatz', '100'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('points', 'Neuer Kontostand', '520'),
    ],
  },
  {
    id: 'gamble_jackpot',
    commandId: 'gamble',
    group: 'games',
    label: 'Gamble: Jackpot',
    defaultText: '{{user}} [🎲 {{roll}}] JACKPOT (3x)! +{{delta}} {{currency}} (Stand: {{points}})',
    placeholders: [
      ph('user', 'Zuschauer', '@MaxLive'),
      ph('roll', 'Würfelzahl (1–100)', '99'),
      ph('delta', 'Gewinn', '200'),
      ph('amount', 'Einsatz', '100'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('points', 'Neuer Kontostand', '620'),
    ],
  },
  {
    id: 'gamble_loss',
    commandId: 'gamble',
    group: 'games',
    label: 'Gamble: Verlust',
    defaultText: '{{user}} [🎲 {{roll}}] Verloren! -{{amount}} {{currency}} (Stand: {{points}})',
    placeholders: [
      ph('user', 'Zuschauer', '@MaxLive'),
      ph('roll', 'Würfelzahl (1–100)', '18'),
      ph('amount', 'Einsatz', '100'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('points', 'Neuer Kontostand', '320'),
    ],
  },
  {
    id: 'slots_win',
    commandId: 'slots',
    group: 'games',
    label: 'Slots: Gewinn / Jackpot',
    defaultText: '{{user}} [{{reels}}] {{label}}! {{delta}} {{currency}} (Stand: {{points}})',
    placeholders: [
      ph('user', 'Zuschauer', '@Anna'),
      ph('reels', 'Walzen-Symbole', '💎|💎|💎'),
      ph('label', 'Treffer-Bezeichnung', 'JACKPOT'),
      ph('delta', 'Gewinn mit Vorzeichen', '+90'),
      ph('amount', 'Einsatz', '10'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('points', 'Neuer Kontostand', '540'),
    ],
  },
  {
    id: 'slots_loss',
    commandId: 'slots',
    group: 'games',
    label: 'Slots: Verlust',
    defaultText: '{{user}} [{{reels}}] {{label}}! {{delta}} {{currency}} (Stand: {{points}})',
    placeholders: [
      ph('user', 'Zuschauer', '@Anna'),
      ph('reels', 'Walzen-Symbole', '🍒|🍋|⭐'),
      ph('label', 'Ergebnis-Bezeichnung', 'Leider nichts'),
      ph('delta', 'Verlust mit Vorzeichen', '-10'),
      ph('amount', 'Einsatz', '10'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('points', 'Neuer Kontostand', '440'),
    ],
  },
  {
    id: 'heist_start',
    commandId: 'heist',
    group: 'games',
    label: 'Heist: Start',
    defaultText: 'Heist gestartet von {{user}} mit {{amount}} {{currency}}! Macht mit: {{command}} <Einsatz> ({{seconds}}s).',
    placeholders: [
      ph('user', 'Starter', '@MaxLive'),
      ph('amount', 'Start-Einsatz', '100'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('command', 'Aktiver Heist-Befehl', '!heist'),
      ph('seconds', 'Beitrittszeit in Sekunden', '60'),
    ],
  },
  {
    id: 'heist_join',
    commandId: 'heist',
    group: 'games',
    label: 'Heist: Beitritt',
    defaultText: '{{user}} beim Heist dabei mit {{amount}} {{currency}}!',
    placeholders: [
      ph('user', 'Teilnehmer', '@Anna'),
      ph('amount', 'Einsatz', '50'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'heist_win',
    commandId: 'heist',
    group: 'games',
    label: 'Heist: Erfolgreich',
    defaultText: 'Heist vorbei ({{survivors}}/{{total}} geschafft): {{summary}} {{currency}}!',
    placeholders: [
      ph('survivors', 'Anzahl Überlebender', '2'),
      ph('total', 'Teilnehmer gesamt', '3'),
      ph('summary', 'Gewinner-Kurzliste', 'MaxLive +100, Anna +50'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'heist_fail',
    commandId: 'heist',
    group: 'games',
    label: 'Heist: Fehlschlag',
    defaultText: 'Heist fehlgeschlagen! Alle {{total}} Teilnehmer wurden erwischt.',
    placeholders: [
      ph('total', 'Teilnehmer gesamt', '3'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'heist_cooldown',
    commandId: 'heist',
    group: 'games',
    label: 'Heist: Cooldown',
    defaultText: '{{user}} Nächster Heist in {{seconds}}s.',
    placeholders: [
      ph('user', 'Zuschauer', '@MaxLive'),
      ph('seconds', 'Restzeit in Sekunden', '45'),
    ],
  },

  // Minigames
  {
    id: 'raid_status',
    commandId: 'raid',
    group: 'minigames',
    label: 'Bosskampf: Status / Start',
    defaultText: 'Boss: {{hp}}/{{max_hp}} HP · {{command}} <Einsatz> (1–{{max_bet}}) · {{players}} im Raid{{joined}}',
    placeholders: [
      ph('hp', 'Verbleibende HP', '350'),
      ph('max_hp', 'Start-HP des Bosses', '500'),
      ph('command', 'Aktiver Raid-Befehl', '!raid'),
      ph('max_bet', 'Maximaler Einsatz', '200'),
      ph('players', 'Teilnehmerzahl', '3'),
      ph('joined', 'Optionaler Beitrittshinweis', ' · @Anna dabei'),
    ],
  },
  {
    id: 'raid_join',
    commandId: 'raid',
    group: 'minigames',
    label: 'Bosskampf: Beitritt',
    defaultText: '{{user}} beim Raid dabei mit {{amount}} {{currency}}!',
    placeholders: [
      ph('user', 'Teilnehmer', '@Anna'),
      ph('amount', 'Einsatz', '50'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'raid_win',
    commandId: 'raid',
    group: 'minigames',
    label: 'Bosskampf: Sieg',
    defaultText: 'Raid · {{players}} dabei · {{damage}} Schaden · {{winner}} besiegt den Boss! Alle erhalten den doppelten Einsatz.',
    placeholders: [
      ph('players', 'Teilnehmerzahl', '4'),
      ph('damage', 'Gesamtschaden', '500'),
      ph('winner', 'Letzter Treffer', '@MaxLive'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'raid_loss',
    commandId: 'raid',
    group: 'minigames',
    label: 'Bosskampf: Niederlage',
    defaultText: 'Raid · {{players}} dabei · {{damage}} Schaden · Boss entkommen! Einsätze verloren.',
    placeholders: [
      ph('players', 'Teilnehmerzahl', '2'),
      ph('damage', 'Gesamtschaden', '240'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'daily',
    commandId: 'daily',
    group: 'minigames',
    label: 'Tagesbonus: Abgeholt',
    defaultText: '{{user}} +{{points}} {{currency}} · Serie: {{streak}} {{days_label}}',
    placeholders: [
      ph('user', 'Zuschauer', '@MaxLive'),
      ph('points', 'Erhaltene Punkte', '65'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('streak', 'Aktuelle Serie', '4'),
      ph('days_label', 'Tag / Tage', 'Tage'),
    ],
  },
  {
    id: 'daily_claimed',
    commandId: 'daily',
    group: 'minigames',
    label: 'Tagesbonus: Bereits abgeholt',
    defaultText: '{{user}} Heute schon abgeholt · Serie: {{streak}} {{days_label}}',
    placeholders: [
      ph('user', 'Zuschauer', '@MaxLive'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('streak', 'Aktuelle Serie', '4'),
      ph('days_label', 'Tag / Tage', 'Tage'),
    ],
  },
  {
    id: 'streak',
    commandId: 'streak',
    group: 'minigames',
    label: 'Serie abfragen',
    defaultText: '{{user}} Serie: {{streak}} {{days_label}}',
    placeholders: [
      ph('user', 'Zuschauer', '@MaxLive'),
      ph('streak', 'Aktuelle Serie', '4'),
      ph('days_label', 'Tag / Tage', 'Tage'),
    ],
  },
  {
    id: 'vote_open',
    commandId: 'vote',
    group: 'minigames',
    label: 'Abstimmung: Laufend / Start',
    defaultText: '{{question}} · {{choices}} · {{command}} 1|2|3',
    placeholders: [
      ph('question', 'Abstimmungsfrage', 'Was spielen wir als Nächstes?'),
      ph('choices', 'Antworten mit Stimmen', '1 Musik (2) · 2 Quiz (4) · 3 Gaming (1)'),
      ph('command', 'Aktiver Vote-Befehl', '!vote'),
    ],
  },
  {
    id: 'vote_result',
    commandId: 'vote',
    group: 'minigames',
    label: 'Abstimmung: Ergebnis',
    defaultText: '{{result}} · {{breakdown}}',
    placeholders: [
      ph('result', 'Ergebniszusammenfassung', 'Gewonnen: Quiz'),
      ph('breakdown', 'Stimmenverteilung', 'Musik: 2 · Quiz: 4 · Gaming: 1'),
    ],
  },
  {
    id: 'wort_open',
    commandId: 'wort',
    group: 'minigames',
    label: 'Buchstabensalat: Start',
    defaultText: 'Buchstabensalat: {{mixed}} · {{command}} Lösung · {{prize}} {{currency}}',
    placeholders: [
      ph('mixed', 'Gemischte Buchstaben', 'ramkea'),
      ph('command', 'Aktiver Wort-Befehl', '!wort'),
      ph('prize', 'Gewinnhöhe', '100'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'wort_win',
    commandId: 'wort',
    group: 'minigames',
    label: 'Buchstabensalat: Gelöst',
    defaultText: 'Lösung: {{word}} · {{user}} gewinnt {{prize}} {{currency}}',
    placeholders: [
      ph('word', 'Gesuchtes Wort', 'kamera'),
      ph('user', 'Gewinner', '@Anna'),
      ph('prize', 'Gewinnhöhe', '100'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'wort_timeout',
    commandId: 'wort',
    group: 'minigames',
    label: 'Buchstabensalat: Zeit abgelaufen',
    defaultText: 'Lösung: {{word}} · Niemand hat das Wort erraten.',
    placeholders: [
      ph('word', 'Gesuchtes Wort', 'kamera'),
      ph('prize', 'Gewinnhöhe', '100'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },

  // Restream & PK
  {
    id: 'streamer',
    commandId: 'streamer',
    group: 'restream',
    label: 'Aktuelle Quelle (Befehl)',
    defaultText: 'Aktuell: {{label}}',
    placeholders: [ph('label', 'Name der aktuellen Quelle', 'MaxLive')],
  },
  {
    id: 'streamer_announce',
    commandId: 'streamer',
    group: 'restream',
    label: 'Quellenwechsel-Ansage',
    defaultText: 'Jetzt live: {{label}}',
    placeholders: [ph('label', 'Name der neuen Quelle', 'MaxLive')],
  },
  {
    id: 'next',
    commandId: 'next',
    group: 'restream',
    label: 'Nächster Eintrag',
    defaultText: 'Als Nächstes: {{label}}',
    placeholders: [ph('label', 'Name des nächsten Eintrags', 'AnnaStream')],
  },
  {
    id: 'queue',
    commandId: 'queue',
    group: 'restream',
    label: 'Regie-Queue',
    defaultText: 'Regie-Queue: {{list}}',
    placeholders: [ph('list', 'Nächste Queue-Einträge', 'MaxLive → AnnaStream → Pause')],
  },
  {
    id: 'uptime',
    commandId: 'uptime',
    group: 'restream',
    label: 'Streamdauer',
    defaultText: 'Streamdauer: {{hours}} h {{minutes}} min {{seconds}} s',
    placeholders: [
      ph('hours', 'Stunden', '2'),
      ph('minutes', 'Minuten', '14'),
      ph('seconds', 'Sekunden', '38'),
    ],
  },
  {
    id: 'zuschauer',
    commandId: 'zuschauer',
    group: 'restream',
    label: 'TikTok-Zuschauer',
    defaultText: 'TikTok-Zuschauer: {{viewers}}',
    placeholders: [ph('viewers', 'Aktuelle Zuschauerzahl', '128')],
  },
  {
    id: 'wette_open',
    commandId: 'wette',
    group: 'restream',
    label: 'PK-Wette: Start',
    defaultText: 'PK: {{sides}}. {{command}} {{range}} <Einsatz> · Gewinn 2×{{cutoff_note}}',
    placeholders: [
      ph('sides', 'Seitenliste', '1 = @streamer, 2 = @gegner'),
      ph('command', 'Aktiver Wett-Befehl', '!wette'),
      ph('range', 'Gültige Seitennummern', '<1|2>'),
      ph('cutoff_note', 'Optionaler Annahmeschluss', ' · Annahme bis 2 Min.'),
    ],
  },
  {
    id: 'wette_placed',
    commandId: 'wette',
    group: 'restream',
    label: 'PK-Wette: Tipp angenommen',
    defaultText: '{{user}} {{amount}} {{currency}} auf Seite {{side}} gesetzt.',
    placeholders: [
      ph('user', 'Zuschauer', '@MaxLive'),
      ph('amount', 'Einsatz', '50'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('side', 'Seitennummer', '1'),
    ],
  },
  {
    id: 'wette_cutoff',
    commandId: 'wette',
    group: 'restream',
    label: 'PK-Wette: Annahmeschluss',
    defaultText: 'PK-Wettannahme geschlossen ({{minutes}} Min. erreicht).',
    placeholders: [ph('minutes', 'Eingestellte Annahmeschwelle', '2')],
  },
  {
    id: 'wette_win',
    commandId: 'wette',
    group: 'restream',
    label: 'PK-Wette: Ergebnis',
    defaultText: 'PK: Seite {{winner}} gewinnt! {{winners}} von {{total}} erhalten den doppelten Einsatz.',
    placeholders: [
      ph('winner', 'Gewinner-Seite', '1'),
      ph('winners', 'Anzahl Gewinner', '4'),
      ph('total', 'Teilnehmer gesamt', '7'),
    ],
  },
  {
    id: 'wette_refund',
    commandId: 'wette',
    group: 'restream',
    label: 'PK-Wette: Erstattung',
    defaultText: 'PK ohne eindeutiges Ergebnis. Alle Einsätze wurden erstattet.',
    placeholders: [],
  },
  {
    id: 'wette_cancelled',
    commandId: 'wette',
    group: 'restream',
    label: 'PK-Wette: Abbruch',
    defaultText: 'PK abgebrochen. Alle Einsätze wurden erstattet.',
    placeholders: [],
  },
  {
    id: 'claim_open',
    commandId: 'claim',
    group: 'restream',
    label: 'Coin-Regen: Start',
    defaultText: 'Coin-Regen! Jetzt {{command}} für {{points}} {{currency}} · {{seconds}} s',
    placeholders: [
      ph('command', 'Aktiver Claim-Befehl', '!claim'),
      ph('points', 'Punkte pro Teilnehmer', '25'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('seconds', 'Dauer in Sekunden', '30'),
    ],
  },
  {
    id: 'claim_end',
    commandId: 'claim',
    group: 'restream',
    label: 'Coin-Regen: Ende',
    defaultText: 'Coin-Regen beendet! {{participants}} Teilnehmer erhalten je {{points}} {{currency}}.',
    placeholders: [
      ph('participants', 'Teilnehmerzahl', '9'),
      ph('points', 'Punkte pro Teilnehmer', '25'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },

  // Viewer commands
  {
    id: 'sfx_header',
    commandId: 'sfx',
    group: 'viewer',
    label: 'Sounds: Kopfzeile',
    defaultText: 'Sounds · {{redeem_command}} → ',
    placeholders: [ph('redeem_command', 'Aktiver Einlöse-Befehl', '!einlösen')],
  },
  {
    id: 'sfx_empty',
    commandId: 'sfx',
    group: 'viewer',
    label: 'Sounds: Keine verfügbar',
    defaultText: 'Aktuell sind keine Sounds im Shop verfügbar.',
    placeholders: [],
  },
  {
    id: 'song_playing',
    commandId: 'song',
    group: 'viewer',
    label: 'Aktueller Titel (läuft)',
    defaultText: 'Jetzt läuft: {{title}}{{time}}',
    placeholders: [
      ph('title', 'Titelname', 'Synthwave Mix'),
      ph('time', 'Optionale Position/Dauer', ' · 1:12 / 3:45'),
    ],
  },
  {
    id: 'song_paused',
    commandId: 'song',
    group: 'viewer',
    label: 'Aktueller Titel (pausiert)',
    defaultText: 'Pausiert: {{title}}{{time}}',
    placeholders: [
      ph('title', 'Titelname', 'Synthwave Mix'),
      ph('time', 'Optionale Position/Dauer', ' · 1:12 / 3:45'),
    ],
  },
  {
    id: 'song_empty',
    commandId: 'song',
    group: 'viewer',
    label: 'Aktueller Titel (keine Musik)',
    defaultText: 'Gerade läuft keine Musik im Soundboard.',
    placeholders: [],
  },
  {
    id: 'wunsch_submitted',
    commandId: 'wunsch',
    group: 'viewer',
    label: 'Streamer-Wunsch eingereicht',
    defaultText: '{{user}} · @{{handle}} für {{cost}} bei der Regie vorgeschlagen.',
    placeholders: [
      ph('user', 'Zuschauer', '@MaxLive'),
      ph('handle', 'TikTok-Name ohne @', 'streamer_xy'),
      ph('cost', 'Preis mit Währung', '100 Coins'),
      ph('price', 'Preis als Zahl', '100'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'help_prefix',
    commandId: 'help',
    group: 'viewer',
    label: 'Befehlsübersicht: Präfix',
    defaultText: 'Befehle: ',
    placeholders: [],
  },

  // Community & Shop
  {
    id: 'schaetzen_open',
    commandId: 'schaetzenstart',
    group: 'community',
    label: 'Schätzrunde: Start',
    defaultText: 'Schätzrunde: Welche Zahl zwischen {{min}} und {{max}} ist gesucht? {{command}} <Zahl>',
    placeholders: [
      ph('min', 'Untergrenze', '1'),
      ph('max', 'Obergrenze', '100'),
      ph('command', 'Aktiver Tipp-Befehl', '!tipp'),
    ],
  },
  {
    id: 'verlosung_open',
    commandId: 'verlosungstart',
    group: 'community',
    label: 'Verlosung: Start',
    defaultText: 'Verlosung{{prize_note}}! Mit {{command}} teilnehmen.',
    placeholders: [
      ph('prize_note', 'Optionaler Sachpreis', ' · VIP-Rolle'),
      ph('command', 'Aktiver Los-Befehl', '!los'),
    ],
  },
  {
    id: 'quiz_open',
    commandId: 'antwort',
    group: 'community',
    label: 'Quiz: Start',
    defaultText: 'Quiz: {{question}} · A: {{a}} · B: {{b}} · C: {{c}} · {{command}} A/B/C',
    placeholders: [
      ph('question', 'Quizfrage', 'Wie heißt das Projekt?'),
      ph('a', 'Option A', 'RELAY'),
      ph('b', 'Option B', 'OBS'),
      ph('c', 'Option C', 'VLC'),
      ph('command', 'Aktiver Antwort-Befehl', '!antwort'),
    ],
  },
  {
    id: 'runde_cancelled',
    commandId: 'rundeabbruch',
    group: 'community',
    label: 'Runde abgebrochen',
    defaultText: 'Die Runde wurde abgebrochen.',
    placeholders: [],
  },
  {
    id: 'duell_challenge',
    commandId: 'duell',
    group: 'community',
    label: 'Duell: Herausforderung',
    defaultText: '{{target}} · Duell gegen {{user}} um {{amount}} {{currency}}. {{command}} (60 s)',
    placeholders: [
      ph('target', 'Herausgeforderter', '@Anna'),
      ph('user', 'Herausforderer', '@MaxLive'),
      ph('amount', 'Einsatz', '50'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('command', 'Aktiver Annehmen-Befehl', '!annehmen'),
    ],
  },
  {
    id: 'duell_win',
    commandId: 'annehmen',
    group: 'community',
    label: 'Duell: Ergebnis',
    defaultText: '{{winner}} gewinnt das Duell und erhält {{amount}} {{currency}}.',
    placeholders: [
      ph('winner', 'Gewinner', 'MaxLive'),
      ph('loser', 'Verlierer', 'Anna'),
      ph('amount', 'Gewinn', '50'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'ziel_open',
    commandId: 'zielstart',
    group: 'community',
    label: 'Gemeinschaftsziel: Start',
    defaultText: '{{status}} · {{command}} <Anzahl>. Abbuchung bei Zielerreichung.',
    placeholders: [
      ph('status', 'Aktuelle Ziel-Statuszeile', 'Gemeinschaftsziel: 0 / 1000 Coins zugesagt.'),
      ph('command', 'Aktiver Spenden-Befehl', '!spenden'),
      ph('total', 'Aktuelle Zusagen', '0'),
      ph('target', 'Zielbetrag', '1000'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'ziel_cancelled',
    commandId: 'zielabbruch',
    group: 'community',
    label: 'Gemeinschaftsziel: Abbruch',
    defaultText: 'Gemeinschaftsziel abgebrochen. Zusagen wurden freigegeben.',
    placeholders: [],
  },
  {
    id: 'ziel_status',
    commandId: 'ziel',
    group: 'community',
    label: 'Gemeinschaftsziel: Stand',
    defaultText: 'Gemeinschaftsziel: {{total}} / {{target}} {{currency}} zugesagt.',
    placeholders: [
      ph('total', 'Aktuelle Zusagen', '450'),
      ph('target', 'Zielbetrag', '1000'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'ziel_empty',
    commandId: 'ziel',
    group: 'community',
    label: 'Gemeinschaftsziel: Keines aktiv',
    defaultText: 'Aktuell läuft kein Gemeinschaftsziel.',
    placeholders: [],
  },
  {
    id: 'ziel_reached',
    commandId: 'spenden',
    group: 'community',
    label: 'Gemeinschaftsziel: Erreicht',
    defaultText: 'Gemeinschaftsziel erreicht!',
    placeholders: [],
  },
  {
    id: 'ziel_reward',
    commandId: 'spenden',
    group: 'community',
    label: 'Gemeinschaftsziel: Belohnung ausgelöst',
    defaultText: 'Gemeinschaftsziel erreicht! Die Belohnung wurde ausgelöst.',
    placeholders: [],
  },
  {
    id: 'shop_list',
    commandId: 'shop',
    group: 'community',
    label: 'Shop: Übersicht',
    defaultText: 'Shop: {{entries}}{{more}} · {{redeem_command}} <Name/Kürzel>',
    placeholders: [
      ph('entries', 'Artikel-Einträge', 'Horn [horn] (50)'),
      ph('more', 'Optionale Seitenanzeige', ' (1/2) · !shop <Seite>'),
      ph('redeem_command', 'Aktiver Einlöse-Befehl', '!einlösen'),
    ],
  },
  {
    id: 'shop_empty',
    commandId: 'shop',
    group: 'community',
    label: 'Shop: Leer',
    defaultText: 'Der Shop ist leer.',
    placeholders: [],
  },
  {
    id: 'shop_redeem',
    commandId: 'einloesen',
    group: 'community',
    label: 'Shop: Eingelöst',
    defaultText: '{{user}} hat „{{item}}“ eingelöst.',
    placeholders: [
      ph('user', 'Zuschauer', '@MaxLive'),
      ph('item', 'Artikelname', 'Horn'),
      ph('price', 'Preis', '50'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },

  // Long bets
  {
    id: 'langwette_joined',
    commandId: 'langwette',
    group: 'longbets',
    label: 'Langzeitwette: Tipp abgegeben',
    defaultText: '{{user}} · #{{id}} · {{amount}} {{currency}} auf {{option}}',
    placeholders: [
      ph('user', 'Zuschauer', 'Anna'),
      ph('id', 'Wett-ID', '1'),
      ph('amount', 'Einsatz', '50'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('option', 'Gewählte Option', 'Ja'),
    ],
  },
  {
    id: 'langwetten_empty',
    commandId: 'langwetten',
    group: 'longbets',
    label: 'Langzeitwetten: Keine aktiv',
    defaultText: 'Keine laufenden Wetten.',
    placeholders: [],
  },
  {
    id: 'meinewetten_empty',
    commandId: 'meinewetten',
    group: 'longbets',
    label: 'Eigene Tipps: Keine aktiv',
    defaultText: 'Keine laufenden Tipps.',
    placeholders: [],
  },
  {
    id: 'wettadmin_created',
    commandId: 'wettadmin',
    group: 'longbets',
    label: 'Langzeitwette: Erstellt',
    defaultText: '#{{id}} {{question}} · {{options}}',
    placeholders: [
      ph('id', 'Wett-ID', '1'),
      ph('question', 'Wettfrage', 'Wer gewinnt?'),
      ph('options', 'Nummerierte Optionen', '1 Rot / 2 Blau'),
    ],
  },
  {
    id: 'wettadmin_locked',
    commandId: 'wettadmin',
    group: 'longbets',
    label: 'Langzeitwette: Gesperrt',
    defaultText: '#{{id}} gesperrt.',
    placeholders: [ph('id', 'Wett-ID', '1')],
  },
  {
    id: 'wettadmin_resolved',
    commandId: 'wettadmin',
    group: 'longbets',
    label: 'Langzeitwette: Aufgelöst',
    defaultText: '#{{id}} Gewonnen: {{option}} · {{paid}} {{currency_label}} an {{count}} ausgezahlt.',
    placeholders: [
      ph('id', 'Wett-ID', '1'),
      ph('option', 'Gewinnoption', 'Rot'),
      ph('paid', 'Ausgezahlte Summe', '150'),
      ph('count', 'Anzahl Gewinner', '2'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('currency_label', 'Standardlabel „Punkte“', 'Punkte'),
    ],
  },
  {
    id: 'wettadmin_refunded',
    commandId: 'wettadmin',
    group: 'longbets',
    label: 'Langzeitwette: Erstattet / Abgebrochen',
    defaultText: '#{{id}} {{status}} · {{paid}} {{currency_label}} an {{count}} erstattet.',
    placeholders: [
      ph('id', 'Wett-ID', '1'),
      ph('status', 'Status (Abgebrochen oder Gewonnen: …)', 'Abgebrochen'),
      ph('paid', 'Erstattete Summe', '100'),
      ph('count', 'Anzahl Erstattungen', '2'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('currency_label', 'Standardlabel „Punkte“', 'Punkte'),
    ],
  },

  // Silvester-Special
  {
    id: 'silvester_rakete',
    commandId: 'rakete',
    group: 'silvester',
    label: 'Silvester: Rakete gezündet',
    defaultText: '🎆 {{user}} zündet eine Rakete{{note}}! ({{count}}/{{goal}} bis Mega-Salve){{bonus}}',
    placeholders: [
      ph('user', 'Erwähnung des Zuschauers', '@MaxLive'),
      ph('note', 'Optionaler Gruß mit Trennzeichen', ' · Frohes Neues!'),
      ph('count', 'Aktueller Barometer-Stand', '4'),
      ph('goal', 'Ziel bis Mega-Salve', '10'),
      ph('bonus', 'Optionaler Glücksbonus-Hinweis', ' ✨ Sternschnuppe +50 Coins!'),
      ph('cost', 'Kosten der Rakete', '25'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'silvester_salvo',
    commandId: 'rakete',
    group: 'silvester',
    label: 'Silvester: Mega-Salve ausgelöst',
    defaultText: '🎇 MEGA-SALVE! {{participants}} Schützen knacken das Feuerwerk-Ziel · je +{{bonus}} {{currency}}!',
    placeholders: [
      ph('participants', 'Anzahl beteiligter Schützen', '6'),
      ph('bonus', 'Bonus pro Schütze', '50'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'silvester_prost_open',
    commandId: 'prost',
    group: 'silvester',
    label: 'Silvester: Prost-Runde gestartet',
    defaultText: '🥂 {{title}} Jetzt {{command}} schreiben ({{seconds}} s) · {{points}} {{currency}}{{room_note}}!',
    placeholders: [
      ph('title', 'Anlass der Runde', 'Anstoßen zum Jahreswechsel!'),
      ph('command', 'Prost-Befehl', '!prost'),
      ph('seconds', 'Dauer in Sekunden', '60'),
      ph('points', 'Basis-Bonus', '50'),
      ph('currency', 'Währungsname', 'Coins'),
      ph('room_note', 'Optionaler Live-Raum-Multiplikator', ' + Live-Raum-Bonus'),
    ],
  },
  {
    id: 'silvester_prost_end',
    commandId: 'prost',
    group: 'silvester',
    label: 'Silvester: Prost-Runde beendet',
    defaultText: '🥂 Prost beendet! {{participants}} haben angestoßen · je +{{points}} {{currency}}!',
    placeholders: [
      ph('participants', 'Anzahl Teilnehmer', '14'),
      ph('points', 'Ausgezahlter Bonus pro Person', '75'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'silvester_orakel',
    commandId: 'orakel',
    group: 'silvester',
    label: 'Silvester: Bleigießen / Orakel',
    defaultText: '🔮 {{user}} gießt {{symbol}} {{figure}}: {{prophecy}}{{bonus}}',
    placeholders: [
      ph('user', 'Erwähnung des Zuschauers', '@Anna'),
      ph('symbol', 'Symbol der Figur', '🍀'),
      ph('figure', 'Name der Figur', 'Kleeblatt'),
      ph('prophecy', 'Orakel-Spruch mit Live-Raum-Bezug', 'Glück im neuen Jahr – der Live-Raum bringt dir Glück!'),
      ph('bonus', 'Optionaler Glücks-Bonus', ' (+45 Coins)'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'silvester_tipp_open',
    commandId: 'silvestertipp',
    group: 'silvester',
    label: 'Silvester: Live-Raum-Tipp gestartet',
    defaultText: '🎯 Live-Raum-Tipp: {{prompt}} Tipp mit {{command}} <Zahl> ({{duration}}) · Preis: {{prize}} {{currency}}!',
    placeholders: [
      ph('prompt', 'Wettfrage zum TikTok-Live-Raum', 'Wie viele TikTok-Zuschauer um 00:00?'),
      ph('command', 'Tipp-Befehl', '!silvestertipp'),
      ph('duration', 'Restzeit / Ziel', 'bis 00:00'),
      ph('prize', 'Gewinn', '250'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'silvester_tipp_win',
    commandId: 'silvestertipp',
    group: 'silvester',
    label: 'Silvester: Live-Raum-Tipp aufgelöst',
    defaultText: '🎆 Live-Raum-Ergebnis: {{actual}} {{metric}}! Am nächsten: {{winners}} (Tipp {{guess}}) · +{{prize}} {{currency}}!',
    placeholders: [
      ph('actual', 'Tatsächlicher Live-Raum-Wert', '412'),
      ph('metric', 'Metrik-Bezeichnung', 'Zuschauer'),
      ph('winners', 'Gewinner-Liste', '@MaxLive'),
      ph('guess', 'Gewinn-Tipp', '410'),
      ph('prize', 'Ausgezahlter Gewinn', '250'),
      ph('currency', 'Währungsname', 'Coins'),
    ],
  },
  {
    id: 'silvester_tipp_empty',
    commandId: 'silvestertipp',
    group: 'silvester',
    label: 'Silvester: Live-Raum-Tipp ohne Tipps',
    defaultText: '🎯 Live-Raum-Tipp beendet ({{actual}} {{metric}}) – leider keine Tipps eingegangen.',
    placeholders: [
      ph('actual', 'Tatsächlicher Live-Raum-Wert', '412'),
      ph('metric', 'Metrik-Bezeichnung', 'Zuschauer'),
    ],
  },
] as const;

export type ChatbotMessageTemplateDef = (typeof CHATBOT_MESSAGE_TEMPLATES)[number];
export type ChatbotMessageTemplateId = ChatbotMessageTemplateDef['id'];
export type ChatbotMessageTemplates = Partial<Record<ChatbotMessageTemplateId, string>>;

export const CHATBOT_MESSAGE_TEMPLATE_IDS = CHATBOT_MESSAGE_TEMPLATES.map(
  (def) => def.id,
) as readonly ChatbotMessageTemplateId[];

export const CHATBOT_MESSAGE_TEMPLATE_MAP = new Map<
  ChatbotMessageTemplateId,
  ChatbotMessageTemplateDef
>(CHATBOT_MESSAGE_TEMPLATES.map((def) => [def.id, def]));

const TEMPLATE_TOKEN_RE = /\{\{\s*([a-z0-9_]+)\s*\}\}/gi;

/** Renders a single template pass without re-interpreting placeholder tokens inside values. */
export function renderChatbotTemplate(
  template: string,
  vars: Record<string, string | number | undefined>,
): string {
  return template.replace(TEMPLATE_TOKEN_RE, (_match, rawKey: string) => {
    const value = vars[rawKey.toLowerCase()];
    return value === undefined || value === null ? '' : String(value);
  });
}

const pointPlaceholders = new Set([
  'amount', 'cost', 'damage', 'delta', 'from_points', 'hp', 'max_bet', 'max_hp',
  'paid', 'points', 'price', 'prize', 'to_points',
]);

/** Resolves a built-in command output template, falling back to its default text. */
export function formatChatbotMessage(
  id: ChatbotMessageTemplateId,
  customTemplates: ChatbotMessageTemplates | undefined,
  vars: Record<string, string | number | undefined> = {},
): string {
  const def = CHATBOT_MESSAGE_TEMPLATE_MAP.get(id)!;
  const custom = customTemplates?.[id]?.trim();
  const template = custom && custom.length > 0 ? custom : def.defaultText;
  const displayVars = { ...vars };
  for (const [key, value] of Object.entries(vars)) {
    const isGoalAmount = (id === 'ziel_open' || id === 'ziel_status') &&
      (key === 'total' || key === 'target');
    if (typeof value === 'number' && (pointPlaceholders.has(key) || isGoalAmount)) {
      displayVars[key] = formatChatbotPoints(value);
    }
  }
  return renderChatbotTemplate(template, displayVars);
}

/** Strips empty entries so settings files only persist customized templates. */
export function cleanChatbotMessageTemplates(
  raw: ChatbotMessageTemplates | undefined,
): ChatbotMessageTemplates {
  const cleaned: ChatbotMessageTemplates = {};
  if (!raw) return cleaned;
  for (const def of CHATBOT_MESSAGE_TEMPLATES) {
    const value = raw[def.id]?.trim();
    if (value && value !== def.defaultText) {
      cleaned[def.id] = value;
    }
  }
  return cleaned;
}

/** Builds a sample-rendered preview for the dashboard Ausgabe editor. */
export function previewChatbotMessage(
  id: ChatbotMessageTemplateId,
  customText: string | undefined,
  options?: {
    currency?: string;
    prefix?: string;
    aliases?: ChatbotCommandAliases;
  },
): string {
  const def = CHATBOT_MESSAGE_TEMPLATE_MAP.get(id)!;
  const vars: Record<string, string> = {};
  for (const item of def.placeholders) {
    vars[item.key] = item.sample;
  }
  if (options?.currency?.trim()) {
    vars.currency = options.currency.trim();
    if ('cost' in vars) {
      vars.cost = `${vars.price ?? '100'} ${vars.currency}`;
    }
  }
  const prefix = options?.prefix ?? '!';
  const cmd = (target: ChatbotBuiltInCommandId) =>
    prefix + getBuiltInCommandName(target, options?.aliases);
  if ('command' in vars) {
    const targetCmd: ChatbotBuiltInCommandId =
      id === 'schaetzen_open'
        ? 'tipp'
        : id === 'verlosung_open'
          ? 'los'
          : id === 'ziel_open'
            ? 'spenden'
            : id === 'duell_challenge'
              ? 'annehmen'
              : def.commandId;
    vars.command = cmd(targetCmd);
  }
  if ('redeem_command' in vars) {
    vars.redeem_command = cmd('einloesen');
  }
  const template = customText?.trim() ? customText.trim() : def.defaultText;
  return renderChatbotTemplate(template, vars);
}
