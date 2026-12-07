import type {
  EarningsSettings,
  OverlayLayer,
  OverlayPosition,
  StreamerOverlays,
} from '@/src/api/types';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function parseRes(resolution: string): [number, number] {
  const [w, h] = resolution.split('x').map(Number);
  return [w && Number.isFinite(w) ? w : 1920, h && Number.isFinite(h) ? h : 1080];
}

function anchoredPercent(
  resW: number,
  resH: number,
  position: OverlayPosition,
  margin: number,
  offsetX: number,
  offsetY: number,
  boxW: number,
  boxH: number,
  fullWidth = false,
): { x: number; y: number; width: number; height: number } {
  const cw = Math.max(20, Math.min(resW, Math.round(boxW)));
  const ch = Math.max(16, Math.min(resH, Math.round(boxH)));
  if (fullWidth) {
    const baseY = position.startsWith('top') ? margin : resH - ch - margin;
    const py = clamp(baseY + offsetY, 0, Math.max(0, resH - ch));
    const y = clamp(round1((py / resH) * 100), 0, 98);
    return { x: 0, y, width: 100, height: clamp(round1((ch / resH) * 100), 2, 100 - y) };
  }
  const baseX = position.endsWith('left') ? margin : resW - cw - margin;
  const baseY = position.startsWith('top') ? margin : resH - ch - margin;
  const px = clamp(baseX + offsetX, 0, Math.max(0, resW - cw));
  const py = clamp(baseY + offsetY, 0, Math.max(0, resH - ch));
  const x = clamp(round1((px / resW) * 100), 0, 98);
  const y = clamp(round1((py / resH) * 100), 0, 98);
  return {
    x,
    y,
    width: clamp(round1((cw / resW) * 100), 2, 100 - x),
    height: clamp(round1((ch / resH) * 100), 2, 100 - y),
  };
}

function makeBaseLayer(partial: Partial<OverlayLayer> & { id: string; name: string }): OverlayLayer {
  return {
    kind: 'text',
    enabled: true,
    locked: false,
    visible_when: 'always',
    z_index: 20,
    x: 4,
    y: 4,
    width: 30,
    height: 10,
    opacity: 1,
    text: '',
    subtext: '',
    speed: 90,
    separator: '   •   ',
    goal_source: 'coins',
    goal_target: 10000,
    goal_value: 0,
    goal_unit: 'Coins',
    show_percent: true,
    countdown_mode: 'duration',
    countdown_seconds: 300,
    countdown_started_at: '',
    countdown_until: '',
    show_goal_bar: false,
    queue_max_entries: 5,
    chat_style: 'bubbles',
    chat_max_lines: 8,
    chat_show_timestamps: false,
    chat_show_tiers: true,
    chat_show_stats: false,
    chat_name_colors: true,
    gift_min_coins: 1,
    gift_duration_ms: 4500,
    gift_combo_window_ms: 3000,
    gift_show_icon: true,
    gift_match_all_streamers: false,
    gift_soundboard_sound_id: '',
    gift_animation: 'slide_up',
    frame_style: 'solid',
    frame_follow_video: true,
    frame_padding: 0,
    media_id: '',
    media_fit: 'contain',
    avoid_video: false,
    ...partial,
    style: {
      bg_color: 'rgba(0,0,0,0)',
      bg_gradient_end: '',
      border_color: 'rgba(0,0,0,0)',
      border_width: 0,
      border_radius: 6,
      glow_color: '',
      text_color: '#ffffff',
      subtext_color: 'rgba(226,232,240,0.78)',
      accent_color: '#3b82f6',
      track_color: 'rgba(255,255,255,0.14)',
      font_size: 24,
      subtext_size: 16,
      font_weight: 'bold',
      align: 'left',
      padding: 8,
      ...(partial.style ?? {}),
    },
    animation: {
      enter: 'none',
      enter_ms: 0,
      loop: 'none',
      ...(partial.animation ?? {}),
    },
  };
}

/**
 * Client-side mirror of `migrateLegacyOverlaysToLayers` for imported presets
 * or unmigrated drafts in the Overlay-Studio (#60 Phase 1).
 */
export function migrateDraftLegacyOverlays(
  overlays: StreamerOverlays,
  earnings?: EarningsSettings | null,
  resolution = '1920x1080',
): boolean {
  const [resW, resH] = parseRes(resolution);
  overlays.layers ??= [];
  const existing = new Set(overlays.layers.map((l) => l.id));
  let changed = false;

  if (overlays.clock?.enabled) {
    if (!existing.has('legacy-clock') && overlays.layers.length < 40) {
      const c = overlays.clock;
      const boxW = Math.min(
        resW - 32,
        Math.max(120, Math.round(c.font_size * (c.format.includes('%S') ? 6.8 : 4.8)) + 24),
      );
      const boxH = Math.max(28, Math.round(c.font_size * 1.6 + 16));
      const bounds = anchoredPercent(resW, resH, c.position, c.margin, c.offset_x, c.offset_y, boxW, boxH);
      overlays.layers.push(
        makeBaseLayer({
          id: 'legacy-clock',
          name: 'Uhrzeit',
          z_index: 20,
          ...bounds,
          text: c.format.replace(/%H:%M:%S/g, '{{time}}').replace(/%H:%M/g, '{{time_short}}').replace(/%%/g, '%'),
          style: {
            bg_color: c.show_box ? c.box_color : 'rgba(0,0,0,0)',
            bg_gradient_end: '',
            border_color: 'rgba(0,0,0,0)',
            border_width: 0,
            border_radius: 6,
            glow_color: '',
            text_color: c.font_color,
            subtext_color: 'rgba(226,232,240,0.78)',
            accent_color: '#3b82f6',
            track_color: 'rgba(255,255,255,0.14)',
            font_size: clamp(c.font_size, 8, 160),
            subtext_size: 16,
            font_weight: 'bold',
            align: c.position.endsWith('right') ? 'right' : 'left',
            padding: 8,
          },
        }),
      );
      existing.add('legacy-clock');
    }
    overlays.clock.enabled = false;
    changed = true;
  }

  if (overlays.text?.enabled) {
    if (!existing.has('legacy-text') && overlays.layers.length < 40) {
      const t = overlays.text;
      const isTicker = Boolean(t.marquee);
      const lines = Math.max(1, (t.text || '').split(/\r?\n/).length);
      const boxW = Math.min(resW - 32, Math.max(180, Math.round(resW * 0.36)));
      const boxH = isTicker
        ? Math.max(36, Math.round(t.font_size * 1.7 + 16))
        : Math.max(32, Math.round(t.font_size * 1.45 * lines + 18));
      const bounds = anchoredPercent(resW, resH, t.position, t.margin, t.offset_x, t.offset_y, boxW, boxH, isTicker);
      overlays.layers.push(
        makeBaseLayer({
          id: 'legacy-text',
          name: isTicker ? 'Lauftext' : 'Freitext',
          kind: isTicker ? 'ticker' : 'text',
          z_index: 25,
          ...bounds,
          text: t.text || '',
          speed: clamp(t.speed || 90, 10, 800),
          style: {
            bg_color: t.show_box ? t.box_color : 'rgba(0,0,0,0)',
            bg_gradient_end: '',
            border_color: 'rgba(0,0,0,0)',
            border_width: 0,
            border_radius: isTicker ? 0 : 6,
            glow_color: '',
            text_color: t.font_color,
            subtext_color: 'rgba(226,232,240,0.78)',
            accent_color: '#3b82f6',
            track_color: 'rgba(255,255,255,0.14)',
            font_size: clamp(t.font_size, 8, 160),
            subtext_size: 16,
            font_weight: 'bold',
            align: isTicker ? 'left' : t.position.endsWith('right') ? 'right' : 'left',
            padding: 8,
          },
        }),
      );
      existing.add('legacy-text');
    }
    overlays.text.enabled = false;
    changed = true;
  }

  if (earnings?.overlay_enabled) {
    if (!existing.has('legacy-earnings') && overlays.layers.length < 40) {
      const converted = earnings.overlay_template
        .replaceAll('{period}', '{{earnings_period}}')
        .replaceAll('{net}', '{{net}}')
        .replaceAll('{gross}', '{{gross}}')
        .replaceAll('{coins}', '{{coins}}')
        .replaceAll('{gifts}', '{{gifts}}')
        .replaceAll('{gifters}', '{{gifters}}')
        .replaceAll('{session_net}', '{{session_net}}')
        .replaceAll('{session_gross}', '{{session_gross}}')
        .replaceAll('{session_coins}', '{{session_coins}}')
        .replaceAll('{viewers}', '{{viewers}}')
        .replaceAll('{followers}', '{{followers}}')
        .replaceAll('{live}', '{{state}}')
        .replaceAll('{top_gift}', '{{top_gift}}')
        .replaceAll('{top_gifter}', '{{top_gifter}}')
        .replaceAll('{display_name}', '{{streamer}}')
        .replaceAll('{name}', '{{streamer}}')
        .replaceAll('{username}', '{{tiktok}}')
        .replaceAll('{currency}', '{{currency}}')
        .replaceAll('{goal_percent}', '{{goal_percent}}')
        .replaceAll('{goal}', '{{goal_target}}')
        .replaceAll('{queue}', '{{queue_lines}}');
      const lines = Math.max(1, converted.split(/\r?\n/).length);
      const boxW = Math.min(resW - 32, Math.max(220, Math.round(resW * 0.42)));
      const boxH = Math.max(36, Math.round(earnings.overlay_font_size * 1.45 * lines + 20));
      const bounds = anchoredPercent(
        resW,
        resH,
        earnings.overlay_position,
        earnings.overlay_margin,
        earnings.overlay_offset_x,
        earnings.overlay_offset_y,
        boxW,
        boxH,
      );
      overlays.layers.push(
        makeBaseLayer({
          id: 'legacy-earnings',
          name: 'Einnahmen-Text',
          z_index: 30,
          ...bounds,
          text: converted,
          goal_source: 'net',
          goal_target: Math.max(1, earnings.goal_amount || 100),
          goal_unit: '€',
          style: {
            bg_color: earnings.overlay_show_box ? earnings.overlay_box_color : 'rgba(0,0,0,0)',
            bg_gradient_end: '',
            border_color: 'rgba(0,0,0,0)',
            border_width: 0,
            border_radius: 6,
            glow_color: '',
            text_color: earnings.overlay_font_color,
            subtext_color: 'rgba(226,232,240,0.78)',
            accent_color: '#3b82f6',
            track_color: 'rgba(255,255,255,0.14)',
            font_size: clamp(earnings.overlay_font_size, 8, 160),
            subtext_size: 16,
            font_weight: 'bold',
            align: earnings.overlay_position.endsWith('right') ? 'right' : 'left',
            padding: 10,
          },
        }),
      );
      existing.add('legacy-earnings');
    }
    earnings.overlay_enabled = false;
    changed = true;
  }

  if (overlays.version?.enabled) {
    if (!existing.has('legacy-version') && overlays.layers.length < 40) {
      const v = overlays.version;
      const hint = v.show_update_hint && v.update_hint.trim() ? ` · ${v.update_hint.trim()}` : '';
      const boxW = Math.min(resW - 32, Math.max(140, Math.round(v.font_size * 11)));
      const boxH = Math.max(24, Math.round(v.font_size * 1.7 + 12));
      const bounds = anchoredPercent(resW, resH, v.position, v.margin, v.offset_x, v.offset_y, boxW, boxH);
      overlays.layers.push(
        makeBaseLayer({
          id: 'legacy-version',
          name: 'Version',
          z_index: 35,
          ...bounds,
          text: `${v.prefix}{{version}}${hint}`,
          style: {
            bg_color: v.show_box ? v.box_color : 'rgba(0,0,0,0)',
            bg_gradient_end: '',
            border_color: 'rgba(0,0,0,0)',
            border_width: 0,
            border_radius: 6,
            glow_color: '',
            text_color: v.font_color,
            subtext_color: 'rgba(226,232,240,0.78)',
            accent_color: '#3b82f6',
            track_color: 'rgba(255,255,255,0.14)',
            font_size: clamp(v.font_size, 8, 160),
            subtext_size: 16,
            font_weight: 'bold',
            align: v.position.endsWith('right') ? 'right' : 'left',
            padding: 6,
          },
        }),
      );
      existing.add('legacy-version');
    }
    overlays.version.enabled = false;
    changed = true;
  }

  if (overlays.logo?.enabled) {
    if (!existing.has('legacy-logo') && overlays.layers.length < 40) {
      const l = overlays.logo;
      const boxSize = Math.max(32, Math.min(l.width, resW));
      const bounds = anchoredPercent(resW, resH, l.position, l.margin, l.offset_x, l.offset_y, boxSize, boxSize);
      overlays.layers.push(
        makeBaseLayer({
          id: 'legacy-logo',
          name: 'Logo',
          kind: 'media',
          z_index: 40,
          ...bounds,
          opacity: clamp(l.opacity, 0, 1),
          media_id: 'logo.png',
          media_fit: 'contain',
          style: {
            bg_color: 'rgba(0,0,0,0)',
            bg_gradient_end: '',
            border_color: 'rgba(0,0,0,0)',
            border_width: 0,
            border_radius: 0,
            glow_color: '',
            text_color: '#ffffff',
            subtext_color: 'rgba(226,232,240,0.78)',
            accent_color: '#3b82f6',
            track_color: 'rgba(255,255,255,0.14)',
            font_size: 16,
            subtext_size: 16,
            font_weight: 'bold',
            align: 'left',
            padding: 0,
          },
        }),
      );
      existing.add('legacy-logo');
    }
    overlays.logo.enabled = false;
    changed = true;
  }

  const chat = overlays.chat;
  if (chat?.enabled && chat.engine === 'canvas') {
    const isBroadcast = chat.layout_mode === 'glass_minimal' || chat.layout_mode === 'ultra_clean';
    const isGlass = chat.layout_mode === 'glass_minimal';
    const margin = Math.max(16, Math.round(Math.min(resW, resH) * 0.022));
    const baseFont = clamp(chat.font_size || 18, 12, 48);
    const smallFont = Math.max(11, Math.round(baseFont * 0.72));
    const opacity = clamp(chat.bubble_opacity ?? 1, 0.15, 1);
    const hudBg = isGlass ? 'rgba(12,15,22,0.64)' : 'rgba(0,0,0,0)';
    const hudBorder = isGlass ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0)';
    const hudBorderW = isGlass ? 1 : 0;

    if (isBroadcast && chat.top_banner_enabled !== false) {
      if (!existing.has('legacy-status') && overlays.layers.length < 40) {
        const fontSize = (chat.status_font_size ?? 0) > 0 ? chat.status_font_size! : smallFont;
        const boxW = Math.min(resW - margin * 2, Math.max(260, Math.round(fontSize * 20)));
        const boxH = Math.max(28, Math.round(fontSize * 2.1));
        const bounds = anchoredPercent(
          resW,
          resH,
          chat.status_position ?? 'top-left',
          margin,
          chat.status_offset_x ?? 0,
          chat.status_offset_y ?? 0,
          boxW,
          boxH,
        );
        overlays.layers.push(
          makeBaseLayer({
            id: 'legacy-status',
            name: 'Status-HUD',
            kind: 'status_hud',
            z_index: 42,
            ...bounds,
            opacity,
            style: {
              bg_color: hudBg,
              bg_gradient_end: '',
              border_color: hudBorder,
              border_width: hudBorderW,
              border_radius: Math.round(boxH / 2),
              glow_color: '',
              text_color: '#ffffff',
              subtext_color: 'rgba(226,232,240,0.78)',
              accent_color: '#22d3ee',
              track_color: 'rgba(255,255,255,0.14)',
              font_size: clamp(fontSize, 8, 160),
              subtext_size: 16,
              font_weight: 'bold',
              align: 'left',
              padding: 14,
            },
          }),
        );
        existing.add('legacy-status');
      }
      chat.top_banner_enabled = false;
      changed = true;
    }

    if (isBroadcast && chat.banner_show_stats !== false) {
      if (!existing.has('legacy-earnings-hud') && overlays.layers.length < 40) {
        const fontSize = (chat.earnings_hud_font_size ?? 0) > 0 ? chat.earnings_hud_font_size! : smallFont;
        const showGoal = Boolean(
          chat.banner_show_goal !== false && earnings?.goal_amount && earnings.goal_amount > 0,
        );
        const boxW = Math.min(resW - margin * 2, Math.max(200, Math.round(fontSize * 15)));
        const boxH = Math.max(28, Math.round(fontSize * 2.1)) + (showGoal ? 10 : 0);
        const bounds = anchoredPercent(
          resW,
          resH,
          chat.earnings_hud_position ?? 'top-right',
          margin,
          chat.earnings_hud_offset_x ?? 0,
          chat.earnings_hud_offset_y ?? 0,
          boxW,
          boxH,
        );
        overlays.layers.push(
          makeBaseLayer({
            id: 'legacy-earnings-hud',
            name: 'Einnahmen-HUD',
            kind: 'earnings_hud',
            visible_when: 'earnings_available',
            z_index: 44,
            ...bounds,
            opacity,
            show_goal_bar: showGoal,
            goal_source: 'net',
            goal_target: Math.max(1, earnings?.goal_amount || 100),
            goal_unit: '€',
            style: {
              bg_color: hudBg,
              bg_gradient_end: '',
              border_color: hudBorder,
              border_width: hudBorderW,
              border_radius: showGoal ? 14 : Math.round(boxH / 2),
              glow_color: '',
              text_color: '#ffffff',
              subtext_color: 'rgba(226,232,240,0.78)',
              accent_color: '#22d3ee',
              track_color: 'rgba(255,255,255,0.14)',
              font_size: clamp(fontSize, 8, 160),
              subtext_size: 16,
              font_weight: 'bold',
              align: 'left',
              padding: 14,
            },
          }),
        );
        existing.add('legacy-earnings-hud');
      }
      chat.banner_show_stats = false;
      changed = true;
    }

    if (isBroadcast && chat.music_overlay_enabled !== false) {
      if (!existing.has('legacy-music') && overlays.layers.length < 40) {
        const fontSize = (chat.music_font_size ?? 0) > 0 ? chat.music_font_size! : smallFont;
        const boxW = Math.min(resW - margin * 2, Math.max(220, Math.round(fontSize * 16)));
        const boxH = Math.max(28, Math.round(fontSize * 2.1));
        const bounds = anchoredPercent(
          resW,
          resH,
          chat.music_position ?? 'top-right',
          margin,
          chat.music_offset_x ?? 0,
          chat.music_offset_y ?? 54,
          boxW,
          boxH,
        );
        overlays.layers.push(
          makeBaseLayer({
            id: 'legacy-music',
            name: 'Musik-HUD',
            kind: 'music_hud',
            visible_when: 'music_playing',
            z_index: 46,
            ...bounds,
            opacity,
            style: {
              bg_color: hudBg,
              bg_gradient_end: '',
              border_color: hudBorder,
              border_width: hudBorderW,
              border_radius: Math.round(boxH / 2),
              glow_color: '',
              text_color: '#ffffff',
              subtext_color: 'rgba(226,232,240,0.78)',
              accent_color: '#22d3ee',
              track_color: 'rgba(255,255,255,0.14)',
              font_size: clamp(fontSize, 8, 160),
              subtext_size: 16,
              font_weight: 'bold',
              align: 'left',
              padding: 14,
            },
          }),
        );
        existing.add('legacy-music');
      }
      chat.music_overlay_enabled = false;
      changed = true;
    }

    if (chat.queue_enabled) {
      if (!existing.has('legacy-queue') && overlays.layers.length < 40) {
        const fontSize = chat.queue_font_size > 0 ? chat.queue_font_size : smallFont;
        const isLandscape = resW >= resH;
        const centerFeedW = isLandscape ? Math.round((resH * 9) / 16) : resW;
        const pillarW = isLandscape
          ? Math.max(200, Math.floor((resW - centerFeedW) / 2) - margin * 2)
          : resW - margin * 2;
        const boxW =
          (chat.queue_width ?? 0) > 0
            ? Math.min(resW - margin * 2, chat.queue_width!)
            : Math.min(resW - margin * 2, pillarW);
        const boxH = Math.max(46, Math.round(fontSize * 3.1));
        const bounds = anchoredPercent(
          resW,
          resH,
          chat.queue_position ?? 'bottom-right',
          margin,
          chat.queue_offset_x ?? 0,
          chat.queue_offset_y ?? 0,
          boxW,
          boxH,
        );
        overlays.layers.push(
          makeBaseLayer({
            id: 'legacy-queue',
            name: 'Regie-Queue',
            kind: 'queue_hud',
            visible_when: 'queue_active',
            z_index: 48,
            ...bounds,
            opacity,
            queue_max_entries: clamp(chat.queue_max_entries || 5, 1, 10),
            style: {
              bg_color: isBroadcast
                ? hudBg
                : chat.queue_show_box !== false
                  ? chat.queue_box_color || 'black@0.45'
                  : 'rgba(0,0,0,0)',
              bg_gradient_end: '',
              border_color: isBroadcast ? hudBorder : 'rgba(0,0,0,0)',
              border_width: isBroadcast ? hudBorderW : 0,
              border_radius: isBroadcast ? 14 : 8,
              glow_color: '',
              text_color: chat.queue_font_color || '#ffffff',
              subtext_color: 'rgba(226,232,240,0.78)',
              accent_color: chat.queue_active_color || (isBroadcast ? '#22d3ee' : '#00f0ff'),
              track_color: 'rgba(255,255,255,0.14)',
              font_size: clamp(fontSize, 8, 160),
              subtext_size: 16,
              font_weight: 'bold',
              align: 'left',
              padding: 14,
            },
          }),
        );
        existing.add('legacy-queue');
      }
      chat.queue_enabled = false;
      changed = true;
    }

    if (!isBroadcast || chat.chat_monitor_enabled !== false) {
      if (!existing.has('legacy-chat')) {
        const panelMargin = isBroadcast ? margin : Math.max(16, Math.round(resW * 0.03));
        const isLandscape = resW >= resH;
        const centerFeedW = isLandscape ? Math.round((resH * 9) / 16) : resW;
        const autoW = isBroadcast
          ? isLandscape
            ? Math.max(220, Math.floor((resW - centerFeedW) / 2) - panelMargin * 2)
            : Math.round(resW * 0.62)
          : Math.round(resW * (isLandscape ? 0.6 : 0.92));
        const boxW = Math.max(
          200,
          Math.min(resW - panelMargin * 2, chat.panel_width > 0 ? chat.panel_width : autoW),
        );
        const fontSize = clamp(chat.font_size || 22, 8, 96);
        const lineH = Math.round(fontSize * 1.55);
        const nameLineH = Math.round(fontSize * 0.82 * 1.3);
        const autoH = isBroadcast
          ? Math.round(resH * 0.44)
          : chat.max_lines * (32 + nameLineH + lineH * 2) + 32;
        const boxH =
          chat.panel_height > 0
            ? Math.max(80, Math.min(resH - panelMargin * 2, chat.panel_height))
            : Math.min(resH - panelMargin * 2, Math.max(120, autoH));
        const bounds = anchoredPercent(
          resW,
          resH,
          chat.position,
          panelMargin,
          chat.offset_x,
          chat.offset_y,
          boxW,
          boxH,
        );
        overlays.layers.push(
          makeBaseLayer({
            id: 'legacy-chat',
            name: 'Live-Chat',
            kind: 'chat',
            visible_when: 'always',
            z_index: 35,
            ...bounds,
            opacity: clamp(chat.bubble_opacity ?? 1, 0, 1),
            chat_style: chat.style,
            chat_max_lines: clamp(chat.max_lines || 8, 1, 30),
            chat_show_timestamps: Boolean(chat.show_timestamps),
            chat_show_tiers: Boolean(chat.show_badges && chat.show_tiers),
            chat_show_stats: Boolean(chat.show_stats),
            chat_name_colors: chat.name_colors !== false,
            style: {
              bg_color: chat.box_color || 'black@0.45',
              bg_gradient_end: '',
              border_color: 'rgba(255,255,255,0.12)',
              border_width: 0,
              border_radius: chat.style === 'panel' ? 12 : 10,
              glow_color: '',
              text_color: chat.font_color || '#ffffff',
              subtext_color: 'rgba(226,232,240,0.78)',
              accent_color: '#3b82f6',
              track_color: 'rgba(255,255,255,0.14)',
              font_size: fontSize,
              subtext_size: 16,
              font_weight: 'bold',
              align: 'left',
              padding: 12,
            },
          }),
        );
        existing.add('legacy-chat');
      }
      chat.chat_monitor_enabled = false;
    }

    chat.enabled = false;
    changed = true;
  }

  const ga = overlays.gift_alerts;
  if (ga?.enabled) {
    if (!existing.has('legacy-gift-alerts')) {
      const fontSize = clamp(ga.font_size || 22, 10, 72);
      const kickerSize = Math.max(10, Math.round(fontSize * 0.58));
      const padY = Math.max(10, Math.round(fontSize * 0.52));
      const iconSize = ga.show_icon ? Math.round(fontSize * 1.95) : 0;
      const textAreaH = Math.round(kickerSize * 1.3 + fontSize * 1.32 + 4);
      const boxH = padY * 2 + Math.max(iconSize, textAreaH);
      const boxW = Math.max(200, Math.min(Math.max(200, resW - ga.margin * 2), ga.width));
      const bounds = anchoredPercent(
        resW,
        resH,
        ga.position,
        ga.margin,
        ga.offset_x,
        ga.offset_y,
        boxW,
        boxH,
      );
      overlays.layers.push(
        makeBaseLayer({
          id: 'legacy-gift-alerts',
          name: 'Gift-Alerts',
          kind: 'gift_alerts',
          visible_when: 'always',
          z_index: 60,
          ...bounds,
          opacity: 1,
          text: ga.template || '{{user}} · {{count}}× {{gift}} (+{{coins}} Coins)',
          gift_min_coins: clamp(ga.min_coins || 1, 1, 1_000_000),
          gift_duration_ms: clamp(ga.duration_ms || 4500, 1000, 30_000),
          gift_combo_window_ms: clamp(ga.combo_window_ms ?? 3000, 0, 15_000),
          gift_show_icon: Boolean(ga.show_icon),
          gift_match_all_streamers: Boolean(ga.match_all_streamers),
          gift_soundboard_sound_id: ga.soundboard_sound_id || '',
          gift_animation: ga.animation || 'slide_up',
          style: {
            bg_color: ga.bg_color,
            bg_gradient_end: '',
            border_color: ga.border_color,
            border_width: 1.5,
            border_radius: 12,
            glow_color: ga.glow_color,
            text_color: ga.text_color,
            subtext_color: 'rgba(226,232,240,0.78)',
            accent_color: ga.accent_color,
            track_color: 'rgba(255,255,255,0.14)',
            font_size: fontSize,
            subtext_size: 16,
            font_weight: 'bold',
            align: 'left',
            padding: Math.max(10, Math.round(fontSize * 0.65)),
          },
        }),
      );
      existing.add('legacy-gift-alerts');
    }
    ga.enabled = false;
    changed = true;
  }

  return changed;
}
