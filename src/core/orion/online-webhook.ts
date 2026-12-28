import { z } from 'zod';

export const OrionOnlineEventSchema = z.object({
  event: z.enum(['streamer.live', 'streamer.offline']),
  occurred_at: z.iso.datetime(),
  data: z.object({
    streamer_id: z.uuid(),
    handle: z.string().regex(/^[a-zA-Z0-9_.]{1,64}$/),
    room_id: z.string().regex(/^\d{1,32}$/).nullable(),
  }),
});

export type OrionOnlineEvent = z.infer<typeof OrionOnlineEventSchema>;
