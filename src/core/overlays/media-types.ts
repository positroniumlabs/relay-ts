import { z } from 'zod';

export const OVERLAY_MEDIA_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'] as const;
export const MAX_OVERLAY_MEDIA_BYTES = 20 * 1024 * 1024;
export const MAX_OVERLAY_ANIMATION_FRAMES = 300;

export const OverlayMediaModeSchema = z.enum(['pinned', 'alert']);
export type OverlayMediaMode = z.infer<typeof OverlayMediaModeSchema>;

export const OverlayMediaEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  filename: z.string().min(1),
  mime: z.string().min(1),
  size: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  animated: z.boolean().default(false),
  frame_count: z.number().int().positive().default(1),
  duration_ms: z.number().int().nonnegative().default(4000),
  mode: OverlayMediaModeSchema.default('alert'),
  visible: z.boolean().default(false),
  /** Horizontal center position in percent (0..100) of canvas width. */
  position_x: z.number().min(0).max(100).default(50),
  /** Vertical center position in percent (0..100) of canvas height. */
  position_y: z.number().min(0).max(100).default(50),
  /** Target render width in output pixels (height scales proportionally). */
  render_width: z.number().int().min(24).max(1920).default(280),
  opacity: z.number().min(0).max(1).default(1),
  /** Number of loops for animated alerts (0 = loop for duration_ms). */
  loop_count: z.number().int().min(0).max(50).default(0),
  fade_ms: z.number().int().min(0).max(2000).default(200),
  z_index: z.number().int().min(0).max(100).default(10),
  soundboard_pad_id: z.string().nullable().default(null),
  layer_id: z.string().max(64).nullable().default(null),
  created_at: z.string(),
});

export type OverlayMediaEntry = z.infer<typeof OverlayMediaEntrySchema>;

export const OverlayMediaPatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  mode: OverlayMediaModeSchema.optional(),
  visible: z.boolean().optional(),
  position_x: z.number().min(0).max(100).optional(),
  position_y: z.number().min(0).max(100).optional(),
  render_width: z.number().int().min(24).max(1920).optional(),
  opacity: z.number().min(0).max(1).optional(),
  duration_ms: z.number().int().min(250).max(120_000).optional(),
  loop_count: z.number().int().min(0).max(50).optional(),
  fade_ms: z.number().int().min(0).max(2000).optional(),
  z_index: z.number().int().min(0).max(100).optional(),
  soundboard_pad_id: z.string().nullable().optional(),
  layer_id: z.string().max(64).nullable().optional(),
});

export type OverlayMediaPatch = z.infer<typeof OverlayMediaPatchSchema>;

export interface OverlayMediaTriggerState {
  id: string;
  name: string;
  started_at: string;
  ends_at: string;
}

export interface OverlayMediaLiveState {
  entries: OverlayMediaEntry[];
  active_pinned_ids: string[];
  active_trigger: OverlayMediaTriggerState | null;
  queued_count: number;
}
