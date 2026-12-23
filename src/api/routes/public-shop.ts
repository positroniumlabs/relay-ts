import type { FastifyInstance } from 'fastify';
import type { ChatbotSettings } from '../../core/config/schema.js';
import { getBuiltInCommandName } from '../../shared/chatbot-commands.js';

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const priceFormat = new Intl.NumberFormat('de-DE');

export function registerPublicShop(app: FastifyInstance, getSettings: () => ChatbotSettings): void {
  app.get('/shop', (_request, reply) => {
    const settings = getSettings();
    const redeem = escapeHtml(settings.command_prefix + getBuiltInCommandName('einloesen', settings.command_aliases));
    const currency = escapeHtml(settings.currency_name);
    const entries = settings.community.shop.map(({ name, alias, price, kind }) => {
      const command = alias || name;
      return `<li><div><small>${kind === 'sound' ? 'Soundeffekt' : 'Overlay-Alert'}</small>
        <h2>${escapeHtml(name)}</h2><code>${redeem} ${escapeHtml(command)}</code></div>
        <strong>${priceFormat.format(price)} ${currency}</strong></li>`;
    }).join('');

    return reply.type('text/html; charset=utf-8').send(`<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Punkte-Shop · RELAY</title>
  <style>
    :root { color-scheme: dark; font-family: system-ui, sans-serif; background: #101318; color: #e9edf4; }
    body { margin: 0; }
    main { max-width: 62rem; margin: auto; padding: clamp(1rem, 5vw, 3rem); }
    h1 { margin: 0; font-size: clamp(2rem, 6vw, 3.25rem); }
    h2 { margin: .25rem 0 .65rem; font-size: 1.15rem; overflow-wrap: anywhere; }
    p, small { color: #aeb9ca; }
    ul { list-style: none; padding: 0; margin-top: 2rem; display: grid; gap: .5rem; }
    li { display: flex; flex-wrap: wrap; align-items: start; justify-content: space-between;
      gap: .75rem 1rem; padding: 1rem 1.2rem; background: #191e27; border: 1px solid #303a4a; border-radius: 3px; }
    code { color: #adcaff; overflow-wrap: anywhere; user-select: all; }
    strong { color: #d3e2ff; }
  </style>
</head>
<body><main>
  <h1>Punkte-Shop</h1>
  ${entries ? `<p>Sende den Einlöse-Befehl des Artikels im Live-Chat.</p><ul>${entries}</ul>`
    : '<p>Der Shop ist leer.</p>'}
</main></body>
</html>`);
  });
}
