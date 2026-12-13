import type {
  AutomationConnection,
  AutomationNode,
  AutomationNodeType,
} from '../../api/types.js';

export type WorkflowTemplateId = 'empty' | 'failover' | 'welcome_chat' | 'scene_switch';

export interface NodeTypeDef {
  type: AutomationNodeType;
  label: string;
  category: 'trigger' | 'flow' | 'action';
  categoryLabel: 'Trigger' | 'Logik' | 'Aktion';
  domainBadge: string;
  icon: string;
  color: string;
  softColor: string;
  outputs: string[];
}

export const AUTOMATION_CATEGORY_LABELS: Record<NodeTypeDef['category'], string> = {
  trigger: 'Trigger (Ereignisse)',
  flow: 'Logik & Flusssteuerung',
  action: 'Aktionen',
};

export const NODE_CATALOG: NodeTypeDef[] = [
  // Triggers
  {
    type: 'trigger_stream_state',
    label: 'Stream-Status',
    category: 'trigger',
    categoryLabel: 'Trigger',
    domainBadge: 'Relay',
    icon: '⚡',
    color: 'var(--module-relay)',
    softColor: 'var(--module-relay-soft)',
    outputs: ['out'],
  },
  {
    type: 'trigger_streamer_status',
    label: 'Streamer Online/Offline',
    category: 'trigger',
    categoryLabel: 'Trigger',
    domainBadge: 'Quelle',
    icon: '📡',
    color: 'var(--module-source)',
    softColor: 'var(--module-source-soft)',
    outputs: ['out'],
  },
  {
    type: 'trigger_vital_threshold',
    label: 'Vital-Schwellwert',
    category: 'trigger',
    categoryLabel: 'Trigger',
    domainBadge: 'Watchdog',
    icon: '📉',
    color: 'var(--module-watchdog)',
    softColor: 'var(--module-watchdog-soft)',
    outputs: ['out'],
  },
  {
    type: 'trigger_chat_event',
    label: 'Chat-Keyword',
    category: 'trigger',
    categoryLabel: 'Trigger',
    domainBadge: 'Chat',
    icon: '💭',
    color: 'var(--module-chat)',
    softColor: 'var(--module-chat-soft)',
    outputs: ['out'],
  },
  {
    type: 'trigger_gift',
    label: 'Gift-Event (TokTracker)',
    category: 'trigger',
    categoryLabel: 'Trigger',
    domainBadge: 'Einnahmen',
    icon: '🎁',
    color: 'var(--module-earnings)',
    softColor: 'var(--module-earnings-soft)',
    outputs: ['out'],
  },
  {
    type: 'trigger_schedule',
    label: 'Zeitplan (Uhrzeit/Intervall)',
    category: 'trigger',
    categoryLabel: 'Trigger',
    domainBadge: 'Zeitplan',
    icon: '⏱️',
    color: 'var(--module-schedule)',
    softColor: 'var(--module-schedule-soft)',
    outputs: ['out'],
  },
  {
    type: 'trigger_webhook',
    label: 'Webhook Trigger',
    category: 'trigger',
    categoryLabel: 'Trigger',
    domainBadge: 'Webhook',
    icon: '🪝',
    color: 'var(--module-webhook)',
    softColor: 'var(--module-webhook-soft)',
    outputs: ['out'],
  },
  // Flow & Logic
  {
    type: 'flow_condition',
    label: 'Bedingung (IF)',
    category: 'flow',
    categoryLabel: 'Logik',
    domainBadge: 'Weiche',
    icon: '🔀',
    color: 'var(--module-flow)',
    softColor: 'var(--module-flow-soft)',
    outputs: ['true', 'false'],
  },
  {
    type: 'flow_cooldown',
    label: 'Cooldown Filter',
    category: 'flow',
    categoryLabel: 'Logik',
    domainBadge: 'Schutz',
    icon: '🛡️',
    color: 'var(--warning)',
    softColor: 'var(--warning-soft)',
    outputs: ['out'],
  },
  {
    type: 'flow_delay',
    label: 'Verzögerung',
    category: 'flow',
    categoryLabel: 'Logik',
    domainBadge: 'Timer',
    icon: '⏳',
    color: 'var(--info)',
    softColor: 'var(--info-soft)',
    outputs: ['out'],
  },
  // Actions
  {
    type: 'action_switch_streamer',
    label: 'Streamer wechseln',
    category: 'action',
    categoryLabel: 'Aktion',
    domainBadge: 'Regie',
    icon: '👤',
    color: 'var(--module-relay)',
    softColor: 'var(--module-relay-soft)',
    outputs: ['out'],
  },
  {
    type: 'action_start_playlist',
    label: 'Playlist abspielen',
    category: 'action',
    categoryLabel: 'Aktion',
    domainBadge: 'Mediathek',
    icon: '📋',
    color: 'var(--module-media)',
    softColor: 'var(--module-media-soft)',
    outputs: ['out'],
  },
  {
    type: 'action_queue_item',
    label: 'In Queue einreihen',
    category: 'action',
    categoryLabel: 'Aktion',
    domainBadge: 'Queue',
    icon: '🎞️',
    color: 'var(--module-source)',
    softColor: 'var(--module-source-soft)',
    outputs: ['out'],
  },
  {
    type: 'action_screen',
    label: 'Pause / Startbild',
    category: 'action',
    categoryLabel: 'Aktion',
    domainBadge: 'Screen',
    icon: '📺',
    color: 'var(--module-screen)',
    softColor: 'var(--module-screen-soft)',
    outputs: ['out'],
  },
  {
    type: 'action_overlay_scene',
    label: 'Overlay-Szene',
    category: 'action',
    categoryLabel: 'Aktion',
    domainBadge: 'Szene',
    icon: '🎨',
    color: 'var(--module-scene)',
    softColor: 'var(--module-scene-soft)',
    outputs: ['out'],
  },
  {
    type: 'action_overlay_layer',
    label: 'Overlay-Ebene',
    category: 'action',
    categoryLabel: 'Aktion',
    domainBadge: 'Ebene',
    icon: '🧩',
    color: 'var(--module-earnings)',
    softColor: 'var(--module-earnings-soft)',
    outputs: ['out'],
  },
  {
    type: 'action_send_chat',
    label: 'Chat-Nachricht',
    category: 'action',
    categoryLabel: 'Aktion',
    domainBadge: 'Chat',
    icon: '💬',
    color: 'var(--module-chat)',
    softColor: 'var(--module-chat-soft)',
    outputs: ['out'],
  },
  {
    type: 'action_restart_sink',
    label: 'Sink neu starten',
    category: 'action',
    categoryLabel: 'Aktion',
    domainBadge: 'Sink',
    icon: '🔄',
    color: 'var(--module-sink)',
    softColor: 'var(--module-sink-soft)',
    outputs: ['out'],
  },
  {
    type: 'action_youtube_create_broadcast',
    label: 'YT-Broadcast erstellen',
    category: 'action',
    categoryLabel: 'Aktion',
    domainBadge: 'YT Studio',
    icon: '🎬',
    color: 'var(--module-youtube)',
    softColor: 'var(--module-youtube-soft)',
    outputs: ['out'],
  },
  {
    type: 'action_youtube_go_live',
    label: 'YT: Live schalten',
    category: 'action',
    categoryLabel: 'Aktion',
    domainBadge: 'YT Live',
    icon: '🔴',
    color: 'var(--tally-red)',
    softColor: 'var(--tally-red-soft)',
    outputs: ['out'],
  },
  {
    type: 'action_telegram',
    label: 'Telegram Alert',
    category: 'action',
    categoryLabel: 'Aktion',
    domainBadge: 'Telegram',
    icon: '✈️',
    color: 'var(--module-telegram)',
    softColor: 'var(--module-telegram-soft)',
    outputs: ['out'],
  },
  {
    type: 'action_webhook',
    label: 'HTTP-Request',
    category: 'action',
    categoryLabel: 'Aktion',
    domainBadge: 'HTTP',
    icon: '🌐',
    color: 'var(--module-webhook)',
    softColor: 'var(--module-webhook-soft)',
    outputs: ['out'],
  },
];

export function buildTemplate(tpl: 'empty' | 'failover' | 'welcome_chat' | 'scene_switch'): {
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
  return { nodes: [], connections: [] };
}
