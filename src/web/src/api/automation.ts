import type {
  AutomationsListResponse,
  AutomationWorkflow,
  ProgramControllerState,
  ProgramFillerConfig,
  ProgramPlanResponse,
  ProgramSlot,
  ProgramSlotInput,
  StatusPayload,
  WorkflowExecutionLog,
} from './types.js';
import { request } from './http.js';

export const program = {
  get: () => request<ProgramPlanResponse>('/api/program'),
  createSlot: (body: ProgramSlotInput) =>
    request<ProgramSlot>('/api/program/slots', { method: 'POST', body }),
  updateSlot: (id: string, body: Partial<ProgramSlotInput>) =>
    request<ProgramSlot>(`/api/program/slots/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body,
    }),
  deleteSlot: (id: string) =>
    request<void>(`/api/program/slots/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  updateFiller: (body: Partial<ProgramFillerConfig>) =>
    request<ProgramFillerConfig>('/api/program/filler', { method: 'PUT', body }),
  setAutomation: (auto_enabled: boolean) =>
    request<{ auto_enabled: boolean; controller: ProgramControllerState | null }>(
      '/api/program/automation',
      { method: 'PUT', body: { auto_enabled } },
    ),
};

export const automations = {
  list: () => request<AutomationsListResponse>('/api/automations'),
  get: (id: string) =>
    request<{ workflow: AutomationWorkflow }>(`/api/automations/${encodeURIComponent(id)}`),
  create: (body: Partial<AutomationWorkflow>) =>
    request<{ workflow: AutomationWorkflow }>('/api/automations', {
      method: 'POST',
      body,
    }),
  update: (id: string, body: Partial<AutomationWorkflow>) =>
    request<{ workflow: AutomationWorkflow }>(`/api/automations/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body,
    }),
  remove: (id: string) =>
    request<{ ok: true }>(`/api/automations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  duplicate: (id: string) =>
    request<{ workflow: AutomationWorkflow }>(
      `/api/automations/${encodeURIComponent(id)}/duplicate`,
      {
        method: 'POST',
      },
    ),
  execute: (id: string, triggerNodeId?: string, payload?: Record<string, unknown>) =>
    request<{ ok: boolean; execution: WorkflowExecutionLog; status: StatusPayload }>(
      `/api/automations/${encodeURIComponent(id)}/execute`,
      {
        method: 'POST',
        body: { triggerNodeId, payload },
      },
    ),
};
