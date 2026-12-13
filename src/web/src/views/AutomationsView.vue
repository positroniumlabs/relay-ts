<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type {
  AutomationNode,
  AutomationNodeType,
  AutomationWorkflow,
  OverlayScene,
  WorkflowExecutionLog,
} from '@/src/api/types';
import AutomationCanvas from '@/src/components/automations/AutomationCanvas.vue';
import AutomationExecutionsList from '@/src/components/automations/AutomationExecutionsList.vue';
import AutomationNewWorkflowModal from '@/src/components/automations/AutomationNewWorkflowModal.vue';
import AutomationNodeCatalogModal from '@/src/components/automations/AutomationNodeCatalogModal.vue';
import AutomationNodeInspector from '@/src/components/automations/AutomationNodeInspector.vue';
import AutomationSidebar from '@/src/components/automations/AutomationSidebar.vue';
import {
  NODE_CATALOG,
  buildTemplate,
  type NodeTypeDef,
  type WorkflowTemplateId,
} from '@/src/components/automations/node-catalog';
import { useToast } from '@/src/composables/useToast';

const { pushToast } = useToast();

const workflows = ref<AutomationWorkflow[]>([]);
const executions = ref<WorkflowExecutionLog[]>([]);
const scenes = ref<OverlayScene[]>([]);
const activeWorkflow = ref<AutomationWorkflow | null>(null);
const loading = ref(false);
const executing = ref(false);
const activeTab = ref<'editor' | 'executions'>('editor');

const panX = ref(100);
const panY = ref(100);
const zoom = ref(1);
const isPanning = ref(false);
const panStart = { x: 0, y: 0 };

const draggingNodeId = ref<string | null>(null);
const dragOffset = { x: 0, y: 0 };

const connectingFrom = ref<{ nodeId: string; output: string } | null>(null);
const connectMousePos = ref<{ x: number; y: number }>({ x: 0, y: 0 });

const selectedNode = ref<AutomationNode | null>(null);
const showAddMenu = ref(false);
const showSidebar = ref(typeof window !== 'undefined' ? window.innerWidth > 1024 : true);
const showNewWorkflowModal = ref(false);

function getNodeDef(type: AutomationNodeType): NodeTypeDef {
  return (
    NODE_CATALOG.find((n) => n.type === type) ?? {
      type,
      label: type,
      category: 'action',
      categoryLabel: 'Aktion',
      domainBadge: 'Custom',
      icon: '⚙️',
      color: 'var(--text-dim)',
      softColor: 'var(--surface-3)',
      outputs: ['out'],
    }
  );
}

function selectWorkflow(wf: AutomationWorkflow): void {
  activeWorkflow.value = wf;
  selectedNode.value = null;
  if (typeof window !== 'undefined' && window.innerWidth <= 1024) {
    showSidebar.value = false;
  }
}

async function createWorkflowFromModal(payload: {
  name: string;
  description?: string;
  template: WorkflowTemplateId;
}): Promise<void> {
  const tpl = buildTemplate(payload.template);
  try {
    const res = await api.automations.create({
      name: payload.name,
      description: payload.description,
      enabled: true,
      nodes: tpl.nodes,
      connections: tpl.connections,
    });
    workflows.value.push(res.workflow);
    activeWorkflow.value = res.workflow;
    selectedNode.value = null;
    showNewWorkflowModal.value = false;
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

async function createInitialWorkflow(): Promise<void> {
  try {
    const tpl = buildTemplate('failover');
    const res = await api.automations.create({
      name: 'Stream Failover Automation',
      description: 'Schaltet auf Pausenscreen oder Backup wenn Stream offline geht',
      enabled: true,
      nodes: tpl.nodes,
      connections: tpl.connections,
    });
    workflows.value.push(res.workflow);
    activeWorkflow.value = res.workflow;
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  }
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

function startNodeDrag(node: AutomationNode, e: MouseEvent): void {
  e.stopPropagation();
  selectedNode.value = node;
  draggingNodeId.value = node.id;
  dragOffset.x = (e.clientX - panX.value) / zoom.value - node.position.x;
  dragOffset.y = (e.clientY - panY.value) / zoom.value - node.position.y;
}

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
  if (connectingFrom.value.nodeId === targetNode.id) return;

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

onMounted(() => {
  void loadData();
});
</script>

<template>
  <div class="automations-view">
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

    <AutomationNewWorkflowModal
      :open="showNewWorkflowModal"
      @close="showNewWorkflowModal = false"
      @submit="createWorkflowFromModal"
    />

    <AutomationNodeCatalogModal
      :open="showAddMenu"
      @close="showAddMenu = false"
      @select="addNode"
    />

    <div class="automations-body">
      <AutomationSidebar
        v-if="showSidebar"
        :workflows="workflows"
        :active-workflow-id="activeWorkflow?.id ?? null"
        @select="selectWorkflow"
        @create="showNewWorkflowModal = true"
        @toggle="toggleWorkflowEnabled"
        @duplicate="duplicateWorkflow"
        @delete="deleteWorkflow"
      />

      <main v-if="activeTab === 'editor'" class="canvas-wrapper">
        <AutomationCanvas
          :workflow="activeWorkflow"
          :selected-node-id="selectedNode?.id ?? null"
          :connecting-from="connectingFrom"
          :connect-mouse-pos="connectMousePos"
          :pan-x="panX"
          :pan-y="panY"
          :zoom="zoom"
          :get-node-def="getNodeDef"
          @canvas-mouse-down="onCanvasMouseDown"
          @canvas-mouse-move="onCanvasMouseMove"
          @canvas-mouse-up="onCanvasMouseUp"
          @canvas-wheel="onWheel"
          @select-node="selectedNode = $event"
          @start-node-drag="startNodeDrag"
          @start-connection="startConnection"
          @complete-connection="completeConnection"
          @delete-connection="deleteConnection"
          @zoom-in="zoom = Math.min(zoom + 0.15, 2)"
          @zoom-out="zoom = Math.max(zoom - 0.15, 0.4)"
          @reset-view="panX = 100; panY = 100; zoom = 1"
        />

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

      <AutomationExecutionsList v-else :executions="executions" />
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

.canvas-wrapper {
  position: relative;
  flex: 1;
  overflow: hidden;
}
</style>
