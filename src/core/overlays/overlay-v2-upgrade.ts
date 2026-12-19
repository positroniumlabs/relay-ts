import { videoLayerFromLegacyLayout, type LegacyVideoLayoutLike } from './video-layer.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Strips v1 overlay/video fields and upgrades raw overlays + legacy `video.layout`
 * into Overlay v2 (`kind: 'video'` inside `layers`, no `video.layout` / `clock` / `text` / `logo` / `gift_alerts`).
 */
export function upgradeRawOverlaysToV2(
  rawOverlays: unknown,
  legacyVideoLayout?: LegacyVideoLayoutLike | null,
): { overlays: Record<string, unknown>; changed: boolean } {
  const overlays: Record<string, unknown> = isRecord(rawOverlays)
    ? structuredClone(rawOverlays)
    : {};
  let changed = overlays.version !== 2;
  overlays.version = 2;

  for (const legacyKey of ['clock', 'text', 'logo', 'gift_alerts']) {
    if (legacyKey in overlays) {
      delete overlays[legacyKey];
      changed = true;
    }
  }

  const rawLayers = Array.isArray(overlays.layers) ? overlays.layers : [];
  const cleanLayers: Record<string, unknown>[] = [];
  for (const entry of rawLayers) {
    if (!isRecord(entry)) continue;
    // Drop old unisolated unified media shell containers (kind: 'media' with empty media_id).
    if (entry.kind === 'media' && !String(entry.media_id ?? '').trim()) {
      changed = true;
      continue;
    }
    // Drop removed WoW/Blizzard layers (removed in v0.75.0) so existing configs upgrade cleanly.
    if (entry.kind === 'wow_hud' || entry.kind === 'wow_model') {
      changed = true;
      continue;
    }
    if (entry.visible_when === 'wow_available') {
      entry.visible_when = 'always';
      changed = true;
    }
    cleanLayers.push(entry);
  }

  const hasVideoLayer = cleanLayers.some((layer) => layer.kind === 'video');
  if (!hasVideoLayer) {
    const videoLayer = videoLayerFromLegacyLayout(legacyVideoLayout);
    // Shift existing low z-index layers if needed or place video at z_index 10.
    cleanLayers.unshift(videoLayer as unknown as Record<string, unknown>);
    changed = true;
  }

  overlays.layers = cleanLayers;
  return { overlays, changed };
}

export function upgradeRawSettingsToV2(rawSettings: unknown): {
  settings: Record<string, unknown>;
  changed: boolean;
} {
  if (!isRecord(rawSettings)) {
    return { settings: {}, changed: false };
  }
  const copy = structuredClone(rawSettings);
  let changed = false;
  if ('blizzard' in copy) {
    delete copy.blizzard;
    changed = true;
  }
  let legacyLayout: LegacyVideoLayoutLike | null = null;
  if (isRecord(copy.video) && 'layout' in copy.video) {
    legacyLayout = isRecord(copy.video.layout) ? (copy.video.layout as LegacyVideoLayoutLike) : null;
    delete copy.video.layout;
    changed = true;
  }
  if ('overlays' in copy || legacyLayout) {
    const res = upgradeRawOverlaysToV2(copy.overlays, legacyLayout);
    copy.overlays = res.overlays;
    if (res.changed) changed = true;
  }
  return { settings: copy, changed };
}

export function upgradeRawSceneToV2(rawScene: unknown): {
  scene: Record<string, unknown>;
  changed: boolean;
} {
  if (!isRecord(rawScene)) {
    return { scene: {}, changed: false };
  }
  const copy = structuredClone(rawScene);
  let changed = false;
  if ('blizzard' in copy) {
    delete copy.blizzard;
    changed = true;
  }
  let legacyLayout: LegacyVideoLayoutLike | null = null;
  if ('video_layout' in copy) {
    legacyLayout = isRecord(copy.video_layout)
      ? (copy.video_layout as LegacyVideoLayoutLike)
      : null;
    delete copy.video_layout;
    changed = true;
  }
  if ('pinned_media_ids' in copy) {
    delete copy.pinned_media_ids;
    changed = true;
  }
  if ('overlays' in copy || legacyLayout) {
    const res = upgradeRawOverlaysToV2(copy.overlays, legacyLayout);
    copy.overlays = res.overlays;
    if (res.changed) changed = true;
  }
  return { scene: copy, changed };
}
