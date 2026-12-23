import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { registerPublicShop } from '../src/api/routes/public-shop.js';
import { ChatbotSettingsSchema } from '../src/core/config/schema.js';

it('serves the complete public catalog with escaped labels and no internal target IDs', async () => {
  const app = Fastify();
  const settings = ChatbotSettingsSchema.parse({
    command_prefix: '?',
    command_aliases: { einloesen: 'sound' },
    community: {
      shop: Array.from({ length: 42 }, (_, index) => ({
        kind: 'sound',
        name: `<Sound & ${index + 1}>`,
        alias: `s-${index + 1}`,
        target_id: 'internal-sound-id',
        price: 100,
      })),
    },
  });
  registerPublicShop(app, () => settings);
  try {
    const response = await app.inject('/shop');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.body.match(/<li>/g)).toHaveLength(42);
    expect(response.body).toContain('&lt;Sound &amp; 42&gt;');
    expect(response.body).toContain('?sound s-42');
    expect(response.body).not.toContain('internal-sound-id');
  } finally {
    await app.close();
  }
});
