<script setup lang="ts">
import type { AutomationNode, AutomationNodeType, AutomationWorkflow } from '@/src/api/types';
import type { NodeTypeDef } from './node-catalog';

const props = defineProps<{
  workflow: AutomationWorkflow | null;
  selectedNodeId: string | null;
  connectingFrom: { nodeId: string; output: string } | null;
  connectMousePos: { x: number; y: number };
  panX: number;
  panY: number;
  zoom: number;
  getNodeDef: (type: AutomationNodeType) => NodeTypeDef;
}>();

const emit = defineEmits<{
  (e: 'canvasMouseDown', event: MouseEvent): void;
  (e: 'canvasMouseMove', event: MouseEvent): void;
  (e: 'canvasMouseUp'): void;
  (e: 'canvasWheel', event: WheelEvent): void;
  (e: 'selectNode', node: AutomationNode): void;
  (e: 'startNodeDrag', node: AutomationNode, event: MouseEvent): void;
  (e: 'startConnection', node: AutomationNode, output: string, event: MouseEvent): void;
  (e: 'completeConnection', node: AutomationNode, event: MouseEvent): void;
  (e: 'deleteConnection', connId: string): void;
  (e: 'zoomIn'): void;
  (e: 'zoomOut'): void;
  (e: 'resetView'): void;
}>();

const NODE_WIDTH = 224;
const NODE_HEIGHT = 82;

function getPortPosition(node: AutomationNode, port: string, isOutput: boolean): { x: number; y: number } {
  if (!isOutput) {
    return { x: node.position.x, y: node.position.y + NODE_HEIGHT / 2 };
  }
  if (port === 'true') {
    return { x: node.position.x + NODE_WIDTH, y: node.position.y + 26 };
  }
  if (port === 'false') {
    return { x: node.position.x + NODE_WIDTH, y: node.position.y + 56 };
  }
  return { x: node.position.x + NODE_WIDTH, y: node.position.y + NODE_HEIGHT / 2 };
}

function calculatePath(start: { x: number; y: number }, end: { x: number; y: number }): string {
  const dx = Math.abs(end.x - start.x) * 0.5;
  const control1X = start.x + Math.max(dx, 40);
  const control2X = end.x - Math.max(dx, 40);
  return `M ${start.x} ${start.y} C ${control1X} ${start.y}, ${control2X} ${end.y}, ${end.x} ${end.y}`;
}

function resolveConnectionPath(fromId: string, fromOutput: string, toId: string, toInput: string): string | null {
  if (!props.workflow) return null;
  const fromNode = props.workflow.nodes.find((n) => n.id === fromId);
  const toNode = props.workflow.nodes.find((n) => n.id === toId);
  if (!fromNode || !toNode) return null;
  return calculatePath(
    getPortPosition(fromNode, fromOutput, true),
    getPortPosition(toNode, toInput, false),
  );
}

function resolveDraggingPath(): string | null {
  if (!props.connectingFrom || !props.workflow) return null;
  const fromNode = props.workflow.nodes.find((n) => n.id === props.connectingFrom?.nodeId);
  if (!fromNode) return null;
  return calculatePath(
    getPortPosition(fromNode, props.connectingFrom.output, true),
    props.connectMousePos,
  );
}
</script>

<template>
  <div
    class="canvas-area"
    @mousedown="emit('canvasMouseDown', $event)"
    @mousemove="emit('canvasMouseMove', $event)"
    @mouseup="emit('canvasMouseUp')"
    @wheel="emit('canvasWheel', $event)"
  >
    <div
      class="canvas-content"
      :style="{
        transform: `translate(${panX}px, ${panY}px) scale(${zoom})`,
        transformOrigin: '0 0',
      }"
    >
      <svg class="connections-layer" aria-hidden="true">
        <template v-if="workflow">
          <g
            v-for="conn in workflow.connections"
            :key="conn.id"
            class="cable-group"
            @dblclick="emit('deleteConnection', conn.id)"
          >
            <path
              v-if="resolveConnectionPath(conn.fromNode, conn.fromOutput, conn.toNode, conn.toInput)"
              :d="resolveConnectionPath(conn.fromNode, conn.fromOutput, conn.toNode, conn.toInput)!"
              class="cable-hit"
            />
            <path
              v-if="resolveConnectionPath(conn.fromNode, conn.fromOutput, conn.toNode, conn.toInput)"
              :d="resolveConnectionPath(conn.fromNode, conn.fromOutput, conn.toNode, conn.toInput)!"
              class="cable-line"
            />
          </g>
        </template>

        <path
          v-if="resolveDraggingPath()"
          :d="resolveDraggingPath()!"
          class="cable-line dragging"
        />
      </svg>

      <template v-if="workflow">
        <div
          v-for="node in workflow.nodes"
          :key="node.id"
          class="n8n-node"
          :class="[
            `is-${getNodeDef(node.type).category}`,
            { 'is-selected': selectedNodeId === node.id },
          ]"
          :style="{
            left: `${node.position.x}px`,
            top: `${node.position.y}px`,
            '--node-color': getNodeDef(node.type).color,
            '--node-soft': getNodeDef(node.type).softColor,
          }"
          @mousedown="emit('startNodeDrag', node, $event)"
          @click.stop="emit('selectNode', node)"
        >
          <div
            v-if="getNodeDef(node.type).category !== 'trigger'"
            class="node-port port-input"
            title="Input verbinden"
            @mouseup="emit('completeConnection', node, $event)"
          ></div>

          <div class="node-icon-box">
            <span>{{ getNodeDef(node.type).icon }}</span>
          </div>

          <div class="node-body">
            <div class="node-meta-row">
              <span class="node-domain-chip">{{ getNodeDef(node.type).domainBadge }}</span>
              <span class="node-cat-tag">{{ getNodeDef(node.type).categoryLabel }}</span>
            </div>
            <span class="node-title">{{ node.name }}</span>
            <span class="node-type-label">{{ getNodeDef(node.type).label }}</span>
          </div>

          <template v-if="node.type === 'flow_condition'">
            <div
              class="node-port port-output port-true"
              title="Wahr / True"
              @mousedown="emit('startConnection', node, 'true', $event)"
            >
              <span class="port-label">T</span>
            </div>
            <div
              class="node-port port-output port-false"
              title="Falsch / False"
              @mousedown="emit('startConnection', node, 'false', $event)"
            >
              <span class="port-label">F</span>
            </div>
          </template>
          <template v-else>
            <div
              class="node-port port-output"
              title="Verbindung ziehen"
              @mousedown="emit('startConnection', node, 'out', $event)"
            ></div>
          </template>
        </div>
      </template>
    </div>

    <div class="canvas-controls">
      <button type="button" class="btn-ctrl" title="Vergrößern" @click="emit('zoomIn')">+</button>
      <span class="zoom-level">{{ Math.round(zoom * 100) }}%</span>
      <button type="button" class="btn-ctrl" title="Verkleinern" @click="emit('zoomOut')">-</button>
      <button type="button" class="btn-ctrl" title="Zurücksetzen" @click="emit('resetView')">⤢</button>
    </div>
  </div>
</template>

<style scoped>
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

.n8n-node {
  position: absolute;
  width: 224px;
  height: 82px;
  background: var(--glass-bg-strong);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border: 1px solid var(--glass-border);
  border-top-color: var(--border-top);
  border-left: 4px solid var(--node-color);
  border-radius: var(--radius-card);
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  pointer-events: all;
  box-shadow: var(--elev-2);
  cursor: move;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.n8n-node.is-trigger {
  border-top-left-radius: 14px;
  border-bottom-left-radius: 14px;
}
.n8n-node.is-flow {
  border-style: dashed;
  border-left-style: solid;
}
.n8n-node:hover {
  border-color: var(--node-color);
}
.n8n-node.is-selected {
  border-color: var(--node-color);
  box-shadow: 0 0 0 1px var(--node-color), var(--elev-2);
}

.node-icon-box {
  width: 42px;
  height: 42px;
  border-radius: var(--radius-control);
  background: var(--node-soft);
  border: 1.5px solid var(--node-color);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 19px;
  flex-shrink: 0;
}
.n8n-node.is-trigger .node-icon-box {
  border-radius: 999px;
}
.n8n-node.is-flow .node-icon-box {
  border-radius: 8px;
}

.node-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  overflow: hidden;
}
.node-meta-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.node-domain-chip {
  font-size: 9.5px;
  font-weight: 800;
  font-family: var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--node-color);
  white-space: nowrap;
}
.node-cat-tag {
  font-size: 9px;
  font-weight: 600;
  color: var(--text-dim);
  background: var(--surface-3);
  border-radius: var(--radius-pill);
  padding: 0 5px;
  line-height: 15px;
}
.node-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.node-type-label {
  font-size: 10.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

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
  top: 26px;
  background: var(--success);
}
.port-false {
  top: 56px;
  background: var(--danger);
}
.port-label {
  position: absolute;
  right: 18px;
  font-size: 9px;
  font-weight: 800;
  color: var(--text-muted);
}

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
</style>
