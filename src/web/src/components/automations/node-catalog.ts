import type {
  AutomationConnection,
  AutomationNode,
  AutomationNodeType,
} from '@/src/api/types';

export type WorkflowTemplateId =
  | 'empty'
  | 'failover'
  | 'welcome_chat'
  | 'scene_switch'
  | 'yt_autopilot_live'
  | 'yt_marathon_rotate';

export interface NodeTypeDef {
  type: AutomationNodeType;
  label: string;
  category: 'trigger' | 'flow' | 'action';
  icon: string;
  color: string;
  outputs: string[];
}

export const NODE_CATALOG: NodeTypeDef[] = [
  // Triggers
  {
    type: 'trigger_stream_state',
    label: 'Stream-Status',
    category: 'trigger',
    icon: '⚡',
    color: 'var(--warning)',
    outputs: ['out'],
  },
  {
    type: 'trigger_streamer_status',
    label: 'Streamer Online/Offline',
    category: 'trigger',
    icon: '📡',
    color: 'var(--success)',
    outputs: ['out'],
  },
  {
    type: 'trigger_vital_threshold',
    label: 'Vital-Schwellwert',
    category: 'trigger',
    icon: '📉',
    color: 'var(--warning)',
    outputs: ['out'],
  },
  {
    type: 'trigger_chat_event',
    label: 'Chat-Keyword',
    category: 'trigger',
    icon: '💭',
    color: 'var(--module-chat)',
    outputs: ['out'],
  },
  {
    type: 'trigger_gift',
    label: 'Gift-Event (TokTracker)',
    category: 'trigger',
    icon: '🎁',
    color: 'var(--warning)',
    outputs: ['out'],
  },
  {
    type: 'trigger_schedule',
    label: 'Zeitplan (Uhrzeit/Intervall)',
    category: 'trigger',
    icon: '⏱️',
    color: 'var(--warning)',
    outputs: ['out'],
  },
  {
    type: 'trigger_webhook',
    label: 'Webhook Trigger',
    category: 'trigger',
    icon: '🪝',
    color: 'var(--accent)',
    outputs: ['out'],
  },
  {
    type: 'trigger_youtube_broadcast',
    label: 'YT-Broadcast Event',
    category: 'trigger',
    icon: '📺',
    color: 'var(--module-youtube)',
    outputs: ['out'],
  },
  // Flow & Logic
  {
    type: 'flow_condition',
    label: 'Bedingung (IF)',
    category: 'flow',
    icon: '🔀',
    color: 'var(--success)',
    outputs: ['true', 'false'],
  },
  {
    type: 'flow_cooldown',
    label: 'Cooldown Filter',
    category: 'flow',
    icon: '🛡️',
    color: 'var(--success)',
    outputs: ['out'],
  },
  {
    type: 'flow_delay',
    label: 'Verzögerung',
    category: 'flow',
    icon: '⏳',
    color: 'var(--accent)',
    outputs: ['out'],
  },
  // Actions
  {
    type: 'action_switch_streamer',
    label: 'Streamer wechseln',
    category: 'action',
    icon: '👤',
    color: 'var(--module-relay)',
    outputs: ['out'],
  },
  {
    type: 'action_start_playlist',
    label: 'Playlist abspielen',
    category: 'action',
    icon: '📋',
    color: 'var(--module-media)',
    outputs: ['out'],
  },
  {
    type: 'action_queue_item',
    label: 'In Queue einreihen',
    category: 'action',
    icon: '🎞️',
    color: 'var(--module-media)',
    outputs: ['out'],
  },
  {
    type: 'action_screen',
    label: 'Pause / Startbild',
    category: 'action',
    icon: '📺',
    color: 'var(--module-media)',
    outputs: ['out'],
  },
  {
    type: 'action_overlay_scene',
    label: 'Overlay-Szene',
    category: 'action',
    icon: '🎨',
    color: 'var(--module-media)',
    outputs: ['out'],
  },
  {
    type: 'action_overlay_layer',
    label: 'Overlay-Ebene',
    category: 'action',
    icon: '🧩',
    color: 'var(--module-media)',
    outputs: ['out'],
  },
  {
    type: 'action_send_chat',
    label: 'Chat-Nachricht',
    category: 'action',
    icon: '💬',
    color: 'var(--module-chat)',
    outputs: ['out'],
  },
  {
    type: 'action_restart_sink',
    label: 'Sink neu starten',
    category: 'action',
    icon: '🔄',
    color: 'var(--module-sink)',
    outputs: ['out'],
  },
  {
    type: 'action_youtube_create_broadcast',
    label: 'YT-Broadcast erstellen',
    category: 'action',
    icon: '🎬',
    color: 'var(--module-youtube)',
    outputs: ['out'],
  },
  {
    type: 'action_youtube_go_live',
    label: 'YT: Live schalten',
    category: 'action',
    icon: '🔴',
    color: 'var(--module-youtube)',
    outputs: ['out'],
  },
  {
    type: 'action_youtube_update_broadcast',
    label: 'YT: Broadcast aktualisieren',
    category: 'action',
    icon: '✏️',
    color: 'var(--module-youtube)',
    outputs: ['out'],
  },
  {
    type: 'action_youtube_set_thumbnail',
    label: 'YT: Thumbnail setzen',
    category: 'action',
    icon: '🖼️',
    color: 'var(--module-youtube)',
    outputs: ['out'],
  },
  {
    type: 'action_youtube_autopilot',
    label: 'YT: Autopilot steuern',
    category: 'action',
    icon: '🤖',
    color: 'var(--module-youtube)',
    outputs: ['out'],
  },
  {
    type: 'action_ai_generate_metadata',
    label: 'KI: Titel & Beschreibung',
    category: 'action',
    icon: '✨',
    color: 'var(--accent)',
    outputs: ['out'],
  },
  {
    type: 'action_telegram',
    label: 'Telegram Alert',
    category: 'action',
    icon: '✈️',
    color: 'var(--accent)',
    outputs: ['out'],
  },
  {
    type: 'action_webhook',
    label: 'HTTP Request (🌐)',
    category: 'action',
    icon: '🌐',
    color: 'var(--accent)',
    outputs: ['out'],
  },
];

export function buildTemplate(tpl: WorkflowTemplateId): {
  nodes: AutomationNode[];
  connections: AutomationConnection[];
} {
  if (tpl === 'failover') {
    return {
      nodes: [
        {
          id: 'n_trigger_state',
          type: 'trigger_stream_state',
          name: 'Stream Status Changed',
          position: { x: 80, y: 150 },
          parameters: { target_state: 'error' },
        },
        {
          id: 'n_cooldown',
          type: 'flow_cooldown',
          name: 'Flapping Guard',
          position: { x: 340, y: 150 },
          parameters: { seconds: 30 },
        },
        {
          id: 'n_action_screen',
          type: 'action_screen',
          name: 'Pausenscreen aktivieren',
          position: { x: 600, y: 150 },
          parameters: { screen: 'pause', action: 'start' },
        },
      ],
      connections: [
        { id: 'c1', fromNode: 'n_trigger_state', fromOutput: 'out', toNode: 'n_cooldown', toInput: 'in' },
        { id: 'c2', fromNode: 'n_cooldown', fromOutput: 'out', toNode: 'n_action_screen', toInput: 'in' },
      ],
    };
  }
  if (tpl === 'welcome_chat') {
    return {
      nodes: [
        {
          id: 'n_live',
          type: 'trigger_stream_state',
          name: 'Stream geht Live',
          position: { x: 80, y: 150 },
          parameters: { target_state: 'live' },
        },
        {
          id: 'n_delay',
          type: 'flow_delay',
          name: 'Kurz warten',
          position: { x: 330, y: 150 },
          parameters: { seconds: 3 },
        },
        {
          id: 'n_chat',
          type: 'action_send_chat',
          name: 'Regie-Begrüßung',
          position: { x: 580, y: 150 },
          parameters: { user: 'RELAY', text: 'Stream gestartet – viel Spaß!' },
        },
      ],
      connections: [
        { id: 'c1', fromNode: 'n_live', fromOutput: 'out', toNode: 'n_delay', toInput: 'in' },
        { id: 'c2', fromNode: 'n_delay', fromOutput: 'out', toNode: 'n_chat', toInput: 'in' },
      ],
    };
  }
  if (tpl === 'scene_switch') {
    return {
      nodes: [
        {
          id: 'n_state',
          type: 'trigger_stream_state',
          name: 'Status-Wechsel',
          position: { x: 80, y: 150 },
          parameters: { target_state: '' },
        },
        {
          id: 'n_cond',
          type: 'flow_condition',
          name: 'Ist Live?',
          position: { x: 330, y: 150 },
          parameters: { field: 'state', operator: 'equals', value: 'live' },
        },
        {
          id: 'n_scene',
          type: 'action_overlay_scene',
          name: 'Live-Szene laden',
          position: { x: 600, y: 110 },
          parameters: { scene_id: '' },
        },
      ],
      connections: [
        { id: 'c1', fromNode: 'n_state', fromOutput: 'out', toNode: 'n_cond', toInput: 'in' },
        { id: 'c2', fromNode: 'n_cond', fromOutput: 'true', toNode: 'n_scene', toInput: 'in' },
      ],
    };
  }
  if (tpl === 'yt_autopilot_live') {
    return {
      nodes: [
        {
          id: 'n_start',
          type: 'trigger_stream_state',
          name: 'Stream geht Live',
          position: { x: 60, y: 150 },
          parameters: { target_state: 'live' },
        },
        {
          id: 'n_ai',
          type: 'action_ai_generate_metadata',
          name: 'KI Titel & Beschreibung',
          position: { x: 290, y: 150 },
          parameters: { topic_hint: '' },
        },
        {
          id: 'n_create',
          type: 'action_youtube_create_broadcast',
          name: 'YT Broadcast erstellen',
          position: { x: 520, y: 150 },
          parameters: { title: '{{broadcast_title}}', privacy: 'unlisted', start_in_minutes: 0 },
        },
        {
          id: 'n_live',
          type: 'action_youtube_go_live',
          name: 'YT Live schalten',
          position: { x: 750, y: 150 },
          parameters: { transition: 'live' },
        },
      ],
      connections: [
        { id: 'c1', fromNode: 'n_start', fromOutput: 'out', toNode: 'n_ai', toInput: 'in' },
        { id: 'c2', fromNode: 'n_ai', fromOutput: 'out', toNode: 'n_create', toInput: 'in' },
        { id: 'c3', fromNode: 'n_create', fromOutput: 'out', toNode: 'n_live', toInput: 'in' },
      ],
    };
  }
  if (tpl === 'yt_marathon_rotate') {
    return {
      nodes: [
        {
          id: 'n_sched',
          type: 'trigger_schedule',
          name: 'Alle 11 Stunden prüfen',
          position: { x: 80, y: 150 },
          parameters: { interval_minutes: 660 },
        },
        {
          id: 'n_ap',
          type: 'action_youtube_autopilot',
          name: 'Autopilot Evaluation',
          position: { x: 350, y: 150 },
          parameters: { action: 'evaluate_now' },
        },
        {
          id: 'n_tg',
          type: 'action_telegram',
          name: 'Telegram Info',
          position: { x: 620, y: 150 },
          parameters: { text: 'YouTube Autopilot Marathon-Check ausgeführt ({{state}})' },
        },
      ],
      connections: [
        { id: 'c1', fromNode: 'n_sched', fromOutput: 'out', toNode: 'n_ap', toInput: 'in' },
        { id: 'c2', fromNode: 'n_ap', fromOutput: 'out', toNode: 'n_tg', toInput: 'in' },
      ],
    };
  }
  return { nodes: [], connections: [] };
}
