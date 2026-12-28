import { createHmac } from 'node:crypto';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { ORION_ONLINE_WEBHOOK_PATH, registerOrionWebhook } from '../src/api/routes/orion-webhook.js';

it('authenticates Orion deliveries using the raw body and accepts test pings', async () => {
  const app = Fastify();
  const secret = 'whsec_test';
  const onStatus = vi.fn();
  await registerOrionWebhook(app, secret, onStatus);

  const event = {
    event: 'streamer.live',
    occurred_at: new Date().toISOString(),
    data: { streamer_id: '98962372-a9cb-4e27-bab6-c664b6c09ec1', handle: 'alice', room_id: '9007199254740993' },
  };
  const time = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify(event, null, 2);
  const sign = (raw: string, timestamp = time) =>
    `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex')}`;
  const send = (raw: string, signature?: string) => app.inject({
    method: 'POST',
    url: ORION_ONLINE_WEBHOOK_PATH,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(signature ? { 'x-orion-signature': signature } : {}),
    },
    payload: raw,
  });

  try {
    expect((await send(payload)).statusCode).toBe(401);
    expect((await send(JSON.stringify(event), sign(payload))).statusCode).toBe(401);
    expect((await send(payload, sign(payload, time - 301))).statusCode).toBe(401);
    expect((await send('{', sign('{'))).statusCode).toBe(400);
    expect(onStatus).not.toHaveBeenCalled();

    expect((await send(payload, sign(payload))).statusCode).toBe(204);
    expect(onStatus).toHaveBeenCalledExactlyOnceWith(event);
    const ping = JSON.stringify({ event: 'webhook.test' });
    expect((await send(ping, sign(ping))).statusCode).toBe(204);
    expect(onStatus).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
});
