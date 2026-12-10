<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type {
  AutomationConnection,
  AutomationNode,
  AutomationNodeType,
  AutomationWorkflow,
  OverlayScene,
  WorkflowExecutionLog,
} from '@/src/api/types';
import { useToast } from '@/src/composables/useToast';
import { useStore } from '@/src/composables/useStore';
import AutomationNodeInspector from '@/src/components/automations/AutomationNodeInspector.vue';
import { NODE_CATALOG, buildTemplate, type NodeTypeDef, type WorkflowTemplateId } from '@/src/components/automations/node-catalog';

const { pushToast } = useToast();
const { store } = useStore();

const workflows = ref<AutomationWorkflow[]>([]);
const executions = ref<WorkflowExecutionLog[]>([]);
const scenes = ref<OverlayScene[]>([]);
const activeWorkflow = ref<AutomationWorkflow | null>(null);
const loading = ref(false);
const executing = ref(false);
const activeTab = ref<'editor' | 'executions'>('editor');

// Canvas Zoom & Pan
const panX = ref(100);
const panY = ref(100);
const zoom = ref(1);
const isPanning = ref(false);
const panStart = { x: 0, y: 0 };

// Dragging Node
const draggingNodeId = ref<string | null>(null);
const dragOffset = { x: 0, y: 0 };

// Connecting Nodes
const connectingFrom = ref<{ nodeId: string; output: string } | null>(null);
const connectMousePos = ref<{ x: number; y: number }>({ x: 0, y: 0 });

// Selected Node for Drawer
const selectedNode = ref<AutomationNode | null>(null);

// Node Catalog Definitions (for Add Node menu)
const showAddMenu = ref(false);
const showSidebar = ref(typeof window !== 'undefined' ? window.innerWidth > 1024 : true);
const workflowSearch = ref('');
const showNewWorkflowModal = ref(false);
const newWorkflowName = ref('');
const newWorkflowDesc = ref('');
const newWorkflowTemplate = ref<WorkflowTemplateId>('failover');

const filteredWorkflows = computed(() => {
  const q = workflowSearch.value.trim().toLowerCase();
  if (!q) return workflows.value;
  return workflows.value.filter(
    (w) => w.name.toLowerCase().includes(q) || (w.description ?? '').toLowerCase().includes(q),
  );
});

function selectWorkflow(wf: AutomationWorkflow): void {
  activeWorkflow.value = wf;
  selectedNode.value = null;
  if (typeof window !== 'undefined' && window.innerWidth <= 1024) {
    showSidebar.value = false;
  }
}

async function createWorkflowFromModal(): Promise<void> {
  const name = newWorkflowName.value.trim();
  if (!name) {
    pushToast('Bitte einen Workflow-Namen eingeben', 'error');
    return;
  }
  const tpl = buildTemplate(newWorkflowTemplate.value);
  try {
    const res = await api.automations.create({
      name,
      description: newWorkflowDesc.value.trim() || undefined,
      enabled: true,
      nodes: tpl.nodes,
      connections: tpl.connections,
    });
    workflows.value.push(res.workflow);
    activeWorkflow.value = res.workflow;
    selectedNode.value = null;
    showNewWorkflowModal.value = false;
    newWorkflowName.value = '';
    newWorkflowDesc.value = '';
    pushToast(`Workflow „${res.workflow.name}“ erstellt`, 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  }
}

async function toggleWorkflowEnabled(wf: AutomationWorkflow): Promise<void> {
  try {
    const res = await api.automations.update(wf.id, { enabled: !wf.enabled });
    const idx = workflows.value.findIndex((w) => w.id === wf.id);
    if (idx !== -1) workflows.value[idx] = res.workflow;
    if (activeWorkflow.value?.id === wf.id) activeWorkflow.value = res.workflow;
    pushToast(res.workflow.enabled ? 'Workflow aktiviert' : 'Workflow pausiert', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  }
}

async function duplicateWorkflow(wf: AutomationWorkflow): Promise<void> {
  try {
    const res = await api.automations.duplicate(wf.id);
    workflows.value.push(res.workflow);
    activeWorkflow.value = res.workflow;
    selectedNode.value = null;
    pushToast(`Kopie „${res.workflow.name}“ erstellt`, 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  }
}

async function deleteWorkflow(wf: AutomationWorkflow): Promise<void> {
  try {
    await api.automations.remove(wf.id);
    workflows.value = workflows.value.filter((w) => w.id !== wf.id);
    if (activeWorkflow.value?.id === wf.id) {
      activeWorkflow.value = workflows.value[0] ?? null;
      selectedNode.value = null;
    }
    pushToast(`Workflow „${wf.name}“ gelöscht`, 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  }
}

function getNodeDef(type: AutomationNodeType): NodeTypeDef {
  return (
    NODE_CATALOG.find((n) => n.type === type) ?? {
      type,
      label: type,
      category: 'action',
      icon: '⚙️',
      color: 'var(--text-dim)',
      outputs: ['out'],
    }
  );
}

async function loadData(): Promise<void> {
  loading.value = true;
  try {
    const [res, scenesRes] = await Promise.all([
      api.automations.list(),
      api.scenes.list().catch(() => ({ scenes: [] as OverlayScene[], active_scene_id: null })),
    ]);
    workflows.value = res.workflows;
    executions.value = res.executions;
    scenes.value = scenesRes.scenes;
    if (workflows.value.length > 0 && !activeWorkflow.value) {
      activeWorkflow.value = workflows.value[0]!;
    } else if (workflows.value.length === 0) {
      await createInitialWorkflow();
    }
  } catch (err) {
    pushToast(`Fehler beim Laden: ${errorMessage(err)}`, 'error');
  } finally {
    loading.value = false;
  }
}

async function createInitialWorkflow(): Promise<void> {
  try {
    const res = await api.automations.create({
      name: 'Stream Failover Automation',
      description: 'Schaltet auf Pausenscreen oder Backup wenn Stream offline geht',
      enabled: true,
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
          position: { x: 590, y: 150 },
          parameters: { screen: 'pause', action: 'start' },
        },
      ],
      connections: [
        {
          id: 'c1',
          fromNode: 'n_trigger_state',
          fromOutput: 'out',
          toNode: 'n_cooldown',
          toInput: 'in',
        },
        {
          id: 'c2',
          fromNode: 'n_cooldown',
          fromOutput: 'out',
          toNode: 'n_action_screen',
          toInput: 'in',
        },
      ],
    });
    workflows.value.push(res.workflow);
    activeWorkflow.value = res.workflow;
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  }
}

async function saveCurrentWorkflow(): Promise<void> {
  if (!activeWorkflow.value) return;
  try {
    const res = await api.automations.update(activeWorkflow.value.id, {
      name: activeWorkflow.value.name,
      description: activeWorkflow.value.description,
      enabled: activeWorkflow.value.enabled,
      nodes: activeWorkflow.value.nodes,
      connections: activeWorkflow.value.connections,
    });
    activeWorkflow.value = res.workflow;
    const idx = workflows.value.findIndex((w) => w.id === res.workflow.id);
    if (idx !== -1) workflows.value[idx] = res.workflow;
    pushToast('Workflow gespeichert', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  }
}

async function executeCurrentWorkflow(): Promise<void> {
  if (!activeWorkflow.value || executing.value) return;
  executing.value = true;
  try {
    const res = await api.automations.execute(activeWorkflow.value.id);
    if (res.ok) {
      pushToast('Workflow erfolgreich ausgeführt!', 'success');
    } else {
      pushToast(`Workflow-Fehler: ${res.execution.error}`, 'error');
    }
    executions.value.unshift(res.execution);
    if (activeWorkflow.value) {
      activeWorkflow.value.lastExecutedAt = res.execution.finishedAt;
      activeWorkflow.value.executionCount += 1;
      activeWorkflow.value.lastExecutionStatus = res.execution.status;
    }
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    executing.value = false;
  }
}

// Canvas Drag & Pan
function onCanvasMouseDown(e: MouseEvent): void {
  if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('canvas-grid')) {
    isPanning.value = true;
    panStart.x = e.clientX - panX.value;
    panStart.y = e.clientY - panY.value;
    selectedNode.value = null;
  }
}

function onCanvasMouseMove(e: MouseEvent): void {
  if (isPanning.value) {
    panX.value = e.clientX - panStart.x;
    panY.value = e.clientY - panStart.y;
  } else if (draggingNodeId.value && activeWorkflow.value) {
    const node = activeWorkflow.value.nodes.find((n) => n.id === draggingNodeId.value);
    if (node) {
      node.position.x = Math.round((e.clientX - panX.value) / zoom.value - dragOffset.x);
      node.position.y = Math.round((e.clientY - panY.value) / zoom.value - dragOffset.y);
    }
  } else if (connectingFrom.value) {
    connectMousePos.value = {
      x: (e.clientX - panX.value) / zoom.value,
      y: (e.clientY - panY.value) / zoom.value,
    };
  }
}

function onCanvasMouseUp(): void {
  isPanning.value = false;
  if (draggingNodeId.value) {
    draggingNodeId.value = null;
    void saveCurrentWorkflow();
  }
  connectingFrom.value = null;
}

function onWheel(e: WheelEvent): void {
  e.preventDefault();
  const delta = e.deltaY < 0 ? 0.1 : -0.1;
  zoom.value = Math.min(Math.max(zoom.value + delta, 0.4), 2);
}

// Node Dragging
function startNodeDrag(node: AutomationNode, e: MouseEvent): void {
  e.stopPropagation();
  selectedNode.value = node;
  draggingNodeId.value = node.id;
  dragOffset.x = (e.clientX - panX.value) / zoom.value - node.position.x;
  dragOffset.y = (e.clientY - panY.value) / zoom.value - node.position.y;
}

// Connecting Ports
function startConnection(node: AutomationNode, output: string, e: MouseEvent): void {
  e.stopPropagation();
  connectingFrom.value = { nodeId: node.id, output };
  connectMousePos.value = {
    x: (e.clientX - panX.value) / zoom.value,
    y: (e.clientY - panY.value) / zoom.value,
  };
}

function completeConnection(targetNode: AutomationNode, e: MouseEvent): void {
  e.stopPropagation();
  if (!connectingFrom.value || !activeWorkflow.value) return;
  if (connectingFrom.value.nodeId === targetNode.id) return; // No self-loops

  // Check if connection already exists
  const exists = activeWorkflow.value.connections.some(
    (c) =>
      c.fromNode === connectingFrom.value?.nodeId &&
      c.fromOutput === connectingFrom.value?.output &&
      c.toNode === targetNode.id,
  );

  if (!exists) {
    activeWorkflow.value.connections.push({
      id: `c_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      fromNode: connectingFrom.value.nodeId,
      fromOutput: connectingFrom.value.output,
      toNode: targetNode.id,
      toInput: 'in',
    });
    void saveCurrentWorkflow();
  }
  connectingFrom.value = null;
}

function deleteConnection(connId: string): void {
  if (!activeWorkflow.value) return;
  activeWorkflow.value.connections = activeWorkflow.value.connections.filter((c) => c.id !== connId);
  void saveCurrentWorkflow();
}

function deleteNode(nodeId: string): void {
  if (!activeWorkflow.value) return;
  activeWorkflow.value.nodes = activeWorkflow.value.nodes.filter((n) => n.id !== nodeId);
  activeWorkflow.value.connections = activeWorkflow.value.connections.filter(
    (c) => c.fromNode !== nodeId && c.toNode !== nodeId,
  );
  if (selectedNode.value?.id === nodeId) selectedNode.value = null;
  void saveCurrentWorkflow();
}

function addNode(typeDef: NodeTypeDef): void {
  if (!activeWorkflow.value) return;
  const id = `node_${Date.now().toString(36)}`;
  // Spawn in center of canvas view
  const spawnX = Math.round((-panX.value + 400) / zoom.value);
  const spawnY = Math.round((-panY.value + 300) / zoom.value);

  const newNode: AutomationNode = {
    id,
    type: typeDef.type,
    name: typeDef.label,
    position: { x: spawnX, y: spawnY },
    parameters: {},
  };
  activeWorkflow.value.nodes.push(newNode);
  selectedNode.value = newNode;
  showAddMenu.value = false;
  void saveCurrentWorkflow();
}

// Bezier Curves Calculation
function getPortPosition(node: AutomationNode, port: string, isOutput: boolean): { x: number; y: number } {
  const nodeWidth = 200;
  const nodeHeight = 76;
  if (!isOutput) {
    return { x: node.position.x, y: node.position.y + nodeHeight / 2 };
  }
  // Output port
  if (port === 'true') {
    return { x: node.position.x + nodeWidth, y: node.position.y + 24 };
  }
  if (port === 'false') {
    return { x: node.position.x + nodeWidth, y: node.position.y + 52 };
  }
  return { x: node.position.x + nodeWidth, y: node.position.y + nodeHeight / 2 };
}

function calculatePath(start: { x: number; y: number }, end: { x: number; y: number }): string {
  const dx = Math.abs(end.x - start.x) * 0.5;
  const control1X = start.x + Math.max(dx, 40);
  const control1Y = start.y;
  const control2X = end.x - Math.max(dx, 40);
  const control2Y = end.y;
  return `M ${start.x} ${start.y} C ${control1X} ${control1Y}, ${control2X} ${control2Y}, ${end.x} ${end.y}`;
}

onMounted(() => {
  void loadData();
});
</script>

<template>
  <div class="automations-view">
    <!-- Top Bar: Workflow Title, View Toggles & Actions -->
    <header class="n8n-header">
      <div class="header-left">
        <button
          type="button"
          class="btn btn-secondary btn-sm"
          :class="{ 'is-open-btn': showSidebar }"
          @click="showSidebar = !showSidebar"
        >
          ☰ Workflows ({{ workflows.length }})
        </button>

        <div v-if="activeWorkflow" class="workflow-selector">
          <input
            v-model="activeWorkflow.name"
            type="text"
            class="workflow-name-input"
            aria-label="Workflow-Name"
            @blur="saveCurrentWorkflow"
          />
          <button
            type="button"
            class="workflow-status-badge"
            :class="{ 'is-active': activeWorkflow.enabled }"
            :title="activeWorkflow.enabled ? 'Klicken zum Pausieren' : 'Klicken zum Aktivieren'"
            @click="toggleWorkflowEnabled(activeWorkflow)"
          >
            {{ activeWorkflow.enabled ? '● Aktiv' : '○ Pausiert' }}
          </button>
        </div>

        <div class="tab-pills">
          <button
            type="button"
            class="tab-pill"
            :class="{ active: activeTab === 'editor' }"
            @click="activeTab = 'editor'"
          >
            Editor
          </button>
          <button
            type="button"
            class="tab-pill"
            :class="{ active: activeTab === 'executions' }"
            @click="activeTab = 'executions'"
          >
            Läufe ({{ executions.length }})
          </button>
        </div>
      </div>

      <div class="header-actions">
        <button
          type="button"
          class="btn btn-secondary btn-sm"
          @click="showNewWorkflowModal = true"
        >
          ✨ Neuer Workflow
        </button>
        <button
          v-if="activeWorkflow"
          type="button"
          class="btn btn-secondary btn-sm"
          @click="showAddMenu = !showAddMenu"
        >
          ➕ Node
        </button>
        <button
          v-if="activeWorkflow"
          type="button"
          class="btn btn-primary btn-sm btn-execute"
          :disabled="executing"
          @click="executeCurrentWorkflow"
        >
          <span v-if="executing" class="spinner-sm"></span>
          <span v-else>⚡ Test-Lauf</span>
        </button>
      </div>
    </header>

    <!-- New Workflow Modal -->
    <div v-if="showNewWorkflowModal" class="node-catalog-modal" @click.self="showNewWorkflowModal = false">
      <div class="catalog-card new-wf-modal">
        <div class="catalog-head">
          <h3>Neuen Workflow erstellen</h3>
          <button type="button" class="btn-close" @click="showNewWorkflowModal = false">✕</button>
        </div>
        <div class="drawer-body">
          <div class="field">
            <label>Name</label>
            <input v-model="newWorkflowName" type="text" placeholder="z. B. Abend-Show Automation" />
          </div>
          <div class="field">
            <label>Beschreibung (optional)</label>
            <input v-model="newWorkflowDesc" type="text" placeholder="Was soll dieser Workflow tun?" />
          </div>
          <div class="field">
            <label>Vorlage</label>
            <select v-model="newWorkflowTemplate">
              <option value="failover">Stream-Failover (Ausfall → Cooldown → Pausenscreen)</option>
              <option value="welcome_chat">Auto-Welcome (Live → Delay → Chat-Nachricht)</option>
              <option value="scene_switch">Szenen-Automatik (Status → Bedingung → Szene)</option>
              <option value="yt_autopilot_live">YouTube Live-Autopilot (KI Titel → Erstellen → Go Live)</option>
              <option value="yt_marathon_rotate">YouTube Marathon-Check (Schedule → Autopilot → Telegram)</option>
              <option value="empty">Leerer Workflow</option>
            </select>
          </div>
          <div class="row-actions" style="justify-content: flex-end; margin-top: 16px;">
            <button type="button" class="btn btn-secondary btn-sm" @click="showNewWorkflowModal = false">
              Abbrechen
            </button>
            <button type="button" class="btn btn-primary btn-sm" @click="createWorkflowFromModal">
              Erstellen
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Node Catalog Flyout Menu -->
    <div v-if="showAddMenu" class="node-catalog-modal" @click.self="showAddMenu = false">
      <div class="catalog-card">
        <div class="catalog-head">
          <h3>Node zum Workflow hinzufügen</h3>
          <button type="button" class="btn-close" @click="showAddMenu = false">✕</button>
        </div>
        <div class="catalog-grid">
          <div
            v-for="item in NODE_CATALOG"
            :key="item.type"
            class="catalog-item"
            :style="{ borderColor: item.color }"
            @click="addNode(item)"
          >
            <div class="item-icon" :style="{ backgroundColor: item.color }">{{ item.icon }}</div>
            <div class="item-details">
              <strong>{{ item.label }}</strong>
              <span class="item-category">{{ item.category }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- WORKSPACE BODY: Workflow Sidebar + Canvas / Executions -->
    <div class="automations-body">
      <aside v-if="showSidebar" class="wf-sidebar" aria-label="Workflows">
        <div class="wf-sidebar-head">
          <input
            v-model="workflowSearch"
            type="search"
            class="wf-search"
            placeholder="Workflows filtern…"
            aria-label="Workflows filtern"
          />
          <button type="button" class="btn btn-primary btn-sm" @click="showNewWorkflowModal = true">
            + Neu
          </button>
        </div>

        <div class="wf-list">
          <div
            v-for="wf in filteredWorkflows"
            :key="wf.id"
            class="wf-item"
            :class="{ 'is-selected': activeWorkflow?.id === wf.id }"
            @click="selectWorkflow(wf)"
          >
            <div class="wf-item-top">
              <strong class="wf-item-name">{{ wf.name }}</strong>
              <button
                type="button"
                class="wf-toggle"
                :class="{ 'is-on': wf.enabled }"
                :aria-label="`${wf.name} ${wf.enabled ? 'pausieren' : 'aktivieren'}`"
                @click.stop="toggleWorkflowEnabled(wf)"
              ></button>
            </div>
            <div class="wf-item-meta">
              <span>{{ wf.nodes.length }} Nodes · {{ wf.executionCount }}×</span>
              <div class="wf-item-actions" @click.stop>
                <button type="button" class="wf-mini-btn" title="Duplizieren" @click="duplicateWorkflow(wf)">⧉</button>
                <button
                  type="button"
                  class="wf-mini-btn is-danger"
                  title="Löschen"
                  @click="deleteWorkflow(wf)"
                >
                  🗑
                </button>
              </div>
            </div>
          </div>
          <p v-if="filteredWorkflows.length === 0" class="wf-empty">Keine Workflows gefunden.</p>
        </div>
      </aside>

      <!-- MAIN TAB: Canvas Flow Editor -->
      <main v-if="activeTab === 'editor'" class="canvas-wrapper">
      <div
        class="canvas-area"
        @mousedown="onCanvasMouseDown"
        @mousemove="onCanvasMouseMove"
        @mouseup="onCanvasMouseUp"
        @wheel="onWheel"
      >
        <!-- Canvas Transform Container -->
        <div
          class="canvas-content"
          :style="{
            transform: `translate(${panX}px, ${panY}px) scale(${zoom})`,
            transformOrigin: '0 0',
          }"
        >
          <!-- SVG Connecting Cables -->
          <svg class="connections-layer" aria-hidden="true">
            <template v-if="activeWorkflow">
              <g
                v-for="conn in activeWorkflow.connections"
                :key="conn.id"
                class="cable-group"
                @dblclick="deleteConnection(conn.id)"
              >
                <!-- Invisible wider hit area for click/hover -->
                <path
                  v-if="
                    activeWorkflow.nodes.find((n) => n.id === conn.fromNode) &&
                    activeWorkflow.nodes.find((n) => n.id === conn.toNode)
                  "
                  :d="
                    calculatePath(
                      getPortPosition(
                        activeWorkflow.nodes.find((n) => n.id === conn.fromNode)!,
                        conn.fromOutput,
                        true,
                      ),
                      getPortPosition(
                        activeWorkflow.nodes.find((n) => n.id === conn.toNode)!,
                        conn.toInput,
                        false,
                      ),
                    )
                  "
                  class="cable-hit"
                />
                <!-- Visible Cable -->
                <path
                  v-if="
                    activeWorkflow.nodes.find((n) => n.id === conn.fromNode) &&
                    activeWorkflow.nodes.find((n) => n.id === conn.toNode)
                  "
                  :d="
                    calculatePath(
                      getPortPosition(
                        activeWorkflow.nodes.find((n) => n.id === conn.fromNode)!,
                        conn.fromOutput,
                        true,
                      ),
                      getPortPosition(
                        activeWorkflow.nodes.find((n) => n.id === conn.toNode)!,
                        conn.toInput,
                        false,
                      ),
                    )
                  "
                  class="cable-line"
                />
              </g>
            </template>

            <!-- Dynamic Connecting Wire while Dragging Wire -->
            <path
              v-if="connectingFrom && activeWorkflow && activeWorkflow.nodes.find((n) => n.id === connectingFrom?.nodeId)"
              :d="
                calculatePath(
                  getPortPosition(
                    activeWorkflow.nodes.find((n) => n.id === connectingFrom?.nodeId)!,
                    connectingFrom.output,
                    true,
                  ),
                  connectMousePos,
                )
              "
              class="cable-line dragging"
            />
          </svg>

          <!-- Nodes Elements -->
          <template v-if="activeWorkflow">
            <div
              v-for="node in activeWorkflow.nodes"
              :key="node.id"
              class="n8n-node"
              :class="{
                'is-selected': selectedNode?.id === node.id,
                'is-trigger': node.type.startsWith('trigger_'),
              }"
              :style="{
                left: `${node.position.x}px`,
                top: `${node.position.y}px`,
              }"
              @mousedown="startNodeDrag(node, $event)"
              @click.stop="selectedNode = node"
            >
              <!-- Input Port (Left) -->
              <div
                v-if="!node.type.startsWith('trigger_')"
                class="node-port port-input"
                title="Input verbinden"
                @mouseup="completeConnection(node, $event)"
              ></div>

              <!-- Node Icon -->
              <div
                class="node-icon-box"
                :style="{ backgroundColor: getNodeDef(node.type).color }"
              >
                <span>{{ getNodeDef(node.type).icon }}</span>
              </div>

              <!-- Node Body -->
              <div class="node-body">
                <span class="node-title">{{ node.name }}</span>
                <span class="node-type-label">{{ getNodeDef(node.type).label }}</span>
              </div>

              <!-- Output Ports (Right) -->
              <template v-if="node.type === 'flow_condition'">
                <div
                  class="node-port port-output port-true"
                  title="Wahr / True"
                  @mousedown="startConnection(node, 'true', $event)"
                >
                  <span class="port-label">T</span>
                </div>
                <div
                  class="node-port port-output port-false"
                  title="Falsch / False"
                  @mousedown="startConnection(node, 'false', $event)"
                >
                  <span class="port-label">F</span>
                </div>
              </template>
              <template v-else>
                <div
                  class="node-port port-output"
                  title="Verbindung ziehen"
                  @mousedown="startConnection(node, 'out', $event)"
                ></div>
              </template>
            </div>
          </template>
        </div>

        <!-- Canvas Controls (Zoom In/Out/Reset) -->
        <div class="canvas-controls">
          <button type="button" class="btn-ctrl" title="Vergrößern" @click="zoom = Math.min(zoom + 0.15, 2)">+</button>
          <span class="zoom-level">{{ Math.round(zoom * 100) }}%</span>
          <button type="button" class="btn-ctrl" title="Verkleinern" @click="zoom = Math.max(zoom - 0.15, 0.4)">-</button>
          <button type="button" class="btn-ctrl" title="Zurücksetzen" @click="panX = 100; panY = 100; zoom = 1">⤢</button>
        </div>
      </div>

      <!-- Node Parameters Drawer (Right Side) -->
      <AutomationNodeInspector
        v-if="selectedNode"
        :node="selectedNode"
        :workflow-id="activeWorkflow?.id ?? null"
        :scenes="scenes"
        @close="selectedNode = null"
        @save="saveCurrentWorkflow"
        @delete="deleteNode"
      />
    </main>

    <!-- EXECUTIONS TAB -->
    <section v-else class="executions-area">
      <div v-if="executions.length === 0" class="empty-state">
        <p>Noch keine Workflow-Ausführungen protokolliert.</p>
      </div>
      <div v-else class="executions-list">
        <div
          v-for="exec in executions"
          :key="exec.id"
          class="execution-card"
          :class="`is-${exec.status}`"
        >
          <div class="exec-head">
            <span class="status-indicator"></span>
            <strong>{{ exec.status === 'success' ? 'Erfolgreich' : 'Fehlgeschlagen' }}</strong>
            <span class="exec-time">{{ new Date(exec.startedAt).toLocaleTimeString() }}</span>
          </div>
          <div class="exec-meta">
            <span>Ausgeführte Nodes: {{ exec.executedNodeIds.length }}</span>
            <span v-if="exec.error" class="exec-error">{{ exec.error }}</span>
          </div>
        </div>
      </div>
    </section>
    </div>
  </div>
</template>

<style scoped>
.automations-view {
  display: flex;
  flex-direction: column;
  height: calc(100vh - 120px);
  margin: -14px calc(-1 * var(--space-page, 18px)) -24px;
  background-color: var(--bg);
  color: var(--text);
  overflow: hidden;
}

@media (max-width: 640px) {
  .automations-view {
    margin: 0;
    height: calc(100vh - 150px);
  }
}

.n8n-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 16px;
  background: var(--glass-bg-strong);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border-bottom: 1px solid var(--glass-border);
  z-index: 25;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}

.workflow-selector {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.workflow-name-input {
  font-size: 14px;
  font-weight: 700;
  background: var(--surface-2);
  color: var(--text-strong);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 5px 10px;
  min-width: 160px;
  max-width: 240px;
}
.workflow-name-input:focus {
  outline: none;
  border-color: var(--accent);
}

.workflow-status-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text-muted);
  cursor: pointer;
  white-space: nowrap;
}
.workflow-status-badge.is-active {
  background: var(--success-soft);
  border-color: var(--success-border);
  color: var(--success);
}

.tab-pills {
  display: flex;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  padding: 3px;
}
.tab-pill {
  border: none;
  background: transparent;
  color: var(--text-muted);
  padding: 4px 12px;
  font-size: 12px;
  font-weight: 600;
  border-radius: var(--radius-pill);
  cursor: pointer;
}
.tab-pill.active {
  background: var(--surface-3);
  color: var(--accent-text);
}

.header-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.btn-execute {
  background: var(--accent) !important;
  color: var(--on-accent) !important;
  font-weight: 700 !important;
  border: none !important;
}

.automations-body {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.wf-sidebar {
  width: 270px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  background: var(--glass-bg-strong);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border-right: 1px solid var(--glass-border);
  overflow-y: auto;
  z-index: 22;
}

.wf-sidebar-head {
  display: flex;
  gap: 6px;
}

.wf-search {
  flex: 1;
  min-width: 0;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text);
  padding: 6px 9px;
  font-size: 12px;
}

.wf-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.wf-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border-radius: var(--radius-card);
  border: 1px solid var(--border);
  background: var(--surface-2);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.wf-item:hover {
  border-color: var(--border-strong);
}
.wf-item.is-selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.wf-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.wf-item-name {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wf-toggle {
  position: relative;
  width: 32px;
  height: 18px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border);
  background: var(--surface-3);
  cursor: pointer;
  flex-shrink: 0;
}
.wf-toggle::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--on-accent);
  transition: transform 0.16s ease;
}
.wf-toggle.is-on {
  background: var(--accent);
  border-color: transparent;
}
.wf-toggle.is-on::after {
  transform: translateX(14px);
  background: var(--on-accent);
}

.wf-item-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-family: var(--mono);
  color: var(--text-dim);
}
.wf-item-actions {
  display: flex;
  gap: 4px;
}
.wf-mini-btn {
  border: 1px solid var(--border);
  background: var(--surface-1);
  color: var(--text-muted);
  border-radius: var(--radius-control);
  padding: 2px 6px;
  font-size: 11px;
  cursor: pointer;
}
.wf-mini-btn:hover {
  color: var(--text-strong);
  border-color: var(--border-strong);
}
.wf-mini-btn.is-danger:hover {
  color: var(--danger);
  border-color: var(--danger-border);
}
.wf-empty {
  color: var(--text-dim);
  font-size: 12px;
  text-align: center;
  padding: 16px 8px;
}

@media (max-width: 1024px) {
  .wf-sidebar {
    position: absolute;
    top: 0;
    left: 0;
    bottom: 0;
    width: min(290px, 86vw);
    box-shadow: var(--elev-3);
  }
}

/* Canvas Area */
.canvas-wrapper {
  position: relative;
  flex: 1;
  overflow: hidden;
}

.canvas-area {
  position: absolute;
  inset: 0;
  background-color: var(--bg);
  background-image: radial-gradient(circle, var(--border) 1px, transparent 1px);
  background-size: 24px 24px;
  cursor: grab;
  user-select: none;
}
.canvas-area:active {
  cursor: grabbing;
}

.canvas-content {
  position: absolute;
  top: 0;
  left: 0;
  width: 10000px;
  height: 10000px;
  pointer-events: none;
}

.connections-layer {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: all;
}

.cable-line {
  fill: none;
  stroke: var(--border-strong);
  stroke-width: 3;
  transition: stroke 0.2s;
}
.cable-group:hover .cable-line {
  stroke: var(--accent);
  stroke-width: 4;
}
.cable-hit {
  fill: none;
  stroke: transparent;
  stroke-width: 16;
  cursor: pointer;
}
.cable-line.dragging {
  stroke: var(--warning);
  stroke-dasharray: 6 4;
}

/* Nodes */
.n8n-node {
  position: absolute;
  width: 204px;
  height: 76px;
  background: var(--glass-bg-strong);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border: 1px solid var(--glass-border);
  border-top-color: var(--border-top);
  border-radius: var(--radius-card);
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  pointer-events: all;
  box-shadow: var(--elev-2);
  cursor: move;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.n8n-node:hover {
  border-color: var(--border-strong);
}
.n8n-node.is-selected {
  border-color: var(--accent);
  box-shadow: var(--glow-accent), var(--elev-2);
}

.node-icon-box {
  width: 42px;
  height: 42px;
  border-radius: var(--radius-control);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 20px;
  flex-shrink: 0;
}

.node-body {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.node-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.node-type-label {
  font-size: 11px;
  color: var(--text-muted);
}

/* Ports */
.node-port {
  position: absolute;
  width: 14px;
  height: 14px;
  background: var(--text-strong);
  border: 3px solid var(--surface-3);
  border-radius: 50%;
  cursor: crosshair;
  z-index: 5;
  transition: transform 0.1s, background-color 0.1s;
}
.node-port:hover {
  transform: scale(1.3);
  background: var(--warning);
}

.port-input {
  left: -7px;
  top: 50%;
  transform: translateY(-50%);
}

.port-output {
  right: -7px;
  top: 50%;
  transform: translateY(-50%);
}
.port-true {
  top: 24px;
  background: var(--success);
}
.port-false {
  top: 52px;
  background: var(--danger);
}
.port-label {
  position: absolute;
  right: 18px;
  font-size: 9px;
  font-weight: 800;
  color: var(--text-muted);
}

/* Canvas Controls */
.canvas-controls {
  position: absolute;
  bottom: 24px;
  left: 24px;
  display: flex;
  align-items: center;
  background: var(--surface-3);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  overflow: hidden;
  box-shadow: var(--elev-2);
}
.btn-ctrl {
  background: transparent;
  border: none;
  color: var(--text-strong);
  width: 32px;
  height: 32px;
  font-size: 16px;
  cursor: pointer;
}
.btn-ctrl:hover {
  background: var(--surface-hover);
}
.zoom-level {
  font-size: 11px;
  color: var(--text-muted);
  padding: 0 8px;
  font-family: var(--mono);
}

/* Catalog Modal */
.node-catalog-modal {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
}
.catalog-card {
  width: min(620px, calc(100vw - 24px));
  background: var(--glass-bg-strong);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border: 1px solid var(--glass-border);
  border-top-color: var(--border-top);
  border-radius: var(--radius-card);
  padding: 20px;
  box-shadow: var(--elev-3);
}
.new-wf-modal {
  width: min(460px, calc(100vw - 24px));
}
.catalog-head {
  display: flex;
  justify-content: space-between;
  margin-bottom: 16px;
}
.catalog-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  max-height: 480px;
  overflow-y: auto;
}
@media (max-width: 640px) {
  .catalog-grid {
    grid-template-columns: 1fr;
  }
}
.catalog-item {
  display: flex;
  align-items: center;
  gap: 12px;
  background: var(--surface-3);
  border: 1px solid var(--border-strong);
  border-left-width: 4px;
  padding: 10px 14px;
  border-radius: var(--radius-control);
  cursor: pointer;
  transition: transform 0.1s, background 0.1s;
}
.catalog-item:hover {
  background: var(--surface-hover);
  transform: translateY(-2px);
}
.item-icon {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-control);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
}
.item-details {
  display: flex;
  flex-direction: column;
}
.item-details strong {
  font-size: 13px;
  color: var(--text-strong);
}
.item-category {
  font-size: 10px;
  color: var(--text-muted);
  text-transform: uppercase;
}

/* Executions Area */
.executions-area {
  padding: 24px;
  overflow-y: auto;
}
.execution-card {
  background: var(--surface-3);
  border: 1px solid var(--border-strong);
  border-left-width: 4px;
  border-radius: var(--radius-control);
  padding: 14px 18px;
  margin-bottom: 12px;
}
.execution-card.is-success {
  border-left-color: var(--success);
}
.execution-card.is-failed {
  border-left-color: var(--danger);
}
.exec-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 6px;
}
.exec-time {
  font-size: 12px;
  color: var(--text-muted);
  margin-left: auto;
}
.exec-meta {
  font-size: 12px;
  color: var(--text-muted);
}
.exec-error {
  display: block;
  color: var(--tally-red);
  margin-top: 4px;
}
</style>
