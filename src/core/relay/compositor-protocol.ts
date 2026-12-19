import type { CompositorEngine, CompositorOptions } from './compositor.js';

export type WorkerOptions = Omit<CompositorOptions, 'logger'>;
export type Track = 'video' | 'audio';
export type EngineStats = ReturnType<CompositorEngine['stats']>;
export type VideoRect = ReturnType<CompositorEngine['getActiveVideoRect']>;
export type WorkerCommand =
  | { type: 'attach'; session: number }
  | { type: 'disconnect' | 'reset' }
  | { type: 'ack'; session: number; track: Track; data: ArrayBuffer; failed: boolean }
  | { type: 'format'; width: number; height: number; fps: number }
  | { type: 'delay'; seconds: number; enabled: boolean }
  | { type: 'layers'; layers: NonNullable<WorkerOptions['videoLayers']> }
  | { type: 'gain'; db: number }
  | { type: 'dimensions'; width: number; height: number }
  | { type: 'underlay'; rgba: Uint8Array | null };

export type WorkerEvent =
  | { type: 'ready'; videoPort: number; audioPort: number }
  | { type: 'underlayApplied' }
  | { type: 'frame'; session: number; track: Track; data: ArrayBuffer }
  | { type: 'stats'; stats: EngineStats; rect: VideoRect; lastDataAt: Date | null };
