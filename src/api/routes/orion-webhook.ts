import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { OrionOnlineEventSchema, type OrionOnlineEvent } from '../../core/orion/online-webhook.js';

export const ORION_ONLINE_WEBHOOK_PATH = '/api/orion/webhook';
const TestEventSchema = z.object({ event: z.literal('webhook.test') });

function verifySignature(secret: string, header: string | undefined, body: Buffer): boolean {
  const match = header?.match(/^t=(\d{1,12}),v1=([a-f0-9]{64})$/);
  if (!match || Math.abs(Date.now() / 1000 - Number(match[1])) > 300) return false;
  const digest = createHmac('sha256', secret).update(`${match[1]}.`).update(body).digest();
  return timingSafeEqual(digest, Buffer.from(match[2], 'hex'));
}

export async function registerOrionWebhook(
  server: FastifyInstance,
  secret: string,
  onStatus: (event: OrionOnlineEvent) => void,
): Promise<void> {
  await server.register(async (app) => {
    app.removeContentTypeParser('application/json');
    app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => {
      done(null, body);
    });

    app.post('/api/orion/webhook', { bodyLimit: 8192 }, async (request, reply) => {
      if (!secret) return reply.code(404).send();
      const signature = request.headers['x-orion-signature'];
      if (!Buffer.isBuffer(request.body) ||
          !verifySignature(secret, typeof signature === 'string' ? signature : undefined, request.body)) {
        return reply.code(401).send();
      }

      let body: unknown;
      try {
        body = JSON.parse(request.body.toString('utf8'));
      } catch {
        return reply.code(400).send();
      }

      if (TestEventSchema.safeParse(body).success) return reply.code(204).send();
      const parsed = OrionOnlineEventSchema.safeParse(body);
      if (!parsed.success) return reply.code(400).send();

      onStatus(parsed.data);
      return reply.code(204).send();
    });
  });
}
