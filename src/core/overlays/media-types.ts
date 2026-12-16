import { z } from 'zod';

export const OVERLAY_MEDIA_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'] as const;
export const MAX_OVERLAY_MEDIA_BYTES = 20 * 1024 * 1024;
export const MAX_OVERLAY_ANIMATION_FRAMES = 300;

/**
 * Pure media asset metadata stored in `data/overlays/index.json`.
 * Layout (x, y, width, height, opacity, z_index, visible_when) lives exclusively
 * on each isolated `kind: 'media'` OverlayLayer inside scenes/settings.
 */
export const OverlayMediaAssetSchema = z.object({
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
  created_at: z.string(),
});

export type OverlayMediaAsset = z.infer<typeof OverlayMediaAssetSchema>;
export type OverlayMediaEntry = OverlayMediaAsset;

export const OverlayMediaPatchSchema = z.object({
  name: z.string().trim().min(1).max(80),
});

export type OverlayMediaPatch = z.infer<typeof OverlayMediaPatchSchema>;

export const MediaAlertEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(80),
  asset_id: z.string().min(1),
  /** Horizontal center position in percent (0..100) of canvas width. */
  position_x: z.number().min(0).max(100).default(50),
  /** Vertical center position in percent (0..100) of canvas height. */
  position_y: z.number().min(0).max(100).default(50),
  /** Target width in percent (4..100) of canvas width (height scales proportionally). */
  width_pct: z.number().min(4).max(100).default(24),
  opacity: z.number().min(0).max(1).default(1),
  duration_ms: z.number().int().min(250).max(120_000).default(4000),
  /** Number of loops for animated alerts (0 = loop for duration_ms). */
  loop_count: z.number().int().min(0).max(50).default(0),
  fade_ms: z.number().int().min(0).max(2000).default(200),
  soundboard_pad_id: z.string().nullable().default(null),
  created_at: z.string(),
});

export type MediaAlertEntry = z.infer<typeof MediaAlertEntrySchema>;

export const MediaAlertCreateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  asset_id: z.string().min(1),
  position_x: z.number().min(0).max(100).default(50),
  position_y: z.number().min(0).max(100).default(50),
  width_pct: z.number().min(4).max(100).default(24),
  opacity: z.number().min(0).max(1).default(1),
  duration_ms: z.number().int().min(250).max(120_000).optional(),
  loop_count: z.number().int().min(0).max(50).default(0),
  fade_ms: z.number().int().min(0).max(2000).default(200),
  soundboard_pad_id: z.string().nullable().default(null),
});

export type MediaAlertCreateInput = z.infer<typeof MediaAlertCreateSchema>;

export const MediaAlertPatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  asset_id: z.string().min(1).optional(),
  position_x: z.number().min(0).max(100).optional(),
  position_y: z.number().min(0).max(100).optional(),
  width_pct: z.number().min(4).max(100).optional(),
  opacity: z.number().min(0).max(1).optional(),
  duration_ms: z.number().int().min(250).max(120_000).optional(),
  loop_count: z.number().int().min(0).max(50).optional(),
  fade_ms: z.number().int().min(0).max(2000).optional(),
  soundboard_pad_id: z.string().nullable().optional(),
});

export type MediaAlertPatch = z.infer<typeof MediaAlertPatchSchema>;

export interface OverlayMediaTriggerState {
  id: string;
  name: string;
  asset_id: string;
  started_at: string;
  ends_at: string;
}

export interface OverlayMediaAssetUsage {
  layers: number;
  scenes: number;
  alerts: number;
}

export interface OverlayMediaLiveState {
  entries: OverlayMediaAsset[];
  usage?: Record<string, OverlayMediaAssetUsage>;
}

export interface MediaAlertLiveState {
  alerts: MediaAlertEntry[];
  active_trigger: OverlayMediaTriggerState | null;
  queued_count: number;
}
