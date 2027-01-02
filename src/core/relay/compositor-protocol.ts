import type { CompositorEngine, CompositorOptions } from './compositor.js';
import type { MultiViewLayout, MultiViewSlotAudio, PipCorner } from '../multiview/schema.js';
import type { MultiViewSlotEndpoint, MultiViewSlotTelemetry } from './multiview-slot.js';

export type WorkerOptions = Omit<CompositorOptions, 'logger' | 'onSourceOutput'>;
export type Track = 'video' | 'audio';
export type EngineStats = ReturnType<CompositorEngine['stats']>;
export type VideoRect = ReturnType<CompositorEngine['getActiveVideoRect']>;
export type WorkerCommand =
  | { type: 'nextSource'; id: string | null }
  | { type: 'attach'; session: number }
  | { type: 'disconnect' | 'reset' }
  | { type: 'ack'; session: number; track: Track; data: ArrayBuffer; failed: boolean }
  | { type: 'format'; width: number; height: number; fps: number }
  | { type: 'delay'; seconds: number; enabled: boolean }
  | { type: 'layers'; layers: NonNullable<WorkerOptions['videoLayers']> }
  | { type: 'gain'; db: number }
  | { type: 'dimensions'; width: number; height: number }
  | { type: 'underlay'; rgba: Uint8Array | null }
  | { type: 'multiviewLayout'; layout: MultiViewLayout; pipCorner?: PipCorner }
  | { type: 'multiviewSlotAudio'; index: number; patch: Partial<MultiViewSlotAudio> }
  | { type: 'multiviewSwap'; a: number; b: number }
  | { type: 'multiviewSlotReset'; physicalIndex: number }
  | { type: 'multiviewSlotDimensions'; physicalIndex: number; width: number; height: number };

export type WorkerEvent =
  | { type: 'sourceOutput'; session: number; id: string | null }
  | {
      type: 'ready';
      videoPort: number;
      audioPort: number;
      slotEndpoints: MultiViewSlotEndpoint[];
    }
  | { type: 'underlayApplied' }
  | { type: 'frame'; session: number; track: Track; data: ArrayBuffer }
  | {
      type: 'stats';
      stats: EngineStats;
      rect: VideoRect;
      lastDataAt: Date | null;
      slotStats: MultiViewSlotTelemetry[];
    };
