import { Worker } from 'node:worker_threads';
import type { Logger } from 'pino';
import type { CompositorOptions } from './compositor.js';
import type {
  Track,
  VideoRect,
  WorkerCommand,
  WorkerEvent,
  WorkerOptions,
} from './compositor-protocol.js';
import { setCompositorStats } from '../metrics.js';
import type { MultiViewLayout, MultiViewSlotAudio, PipCorner } from '../multiview/schema.js';
import type { MultiViewSlotEndpoint, MultiViewSlotTelemetry } from './multiview-slot.js';

function launch(workerData: WorkerOptions) {
  // Source checkouts run through tsx. Production images contain only compiled JS.
  if (import.meta.url.endsWith('.ts')) {
    const entry = new URL('./compositor-worker.ts', import.meta.url).href;
    return new Worker(
      `import('tsx/esm/api').then(({tsImport}) => tsImport(${JSON.stringify(entry)}, ${JSON.stringify(import.meta.url)}))`,
      {
        eval: true,
        workerData,
        execArgv: [],
      },
    );
  }
  return new Worker(new URL('./compositor-worker.js', import.meta.url), { workerData });
}

export class WorkerCompositor {
  private readonly options: WorkerOptions;
  private readonly logger: Logger;
  private worker?: Worker;
  private retry?: NodeJS.Timeout;
  private session = 0;
  private sinks?: Record<Track, NodeJS.WritableStream | null>;
  private rect: VideoRect;
  private dimensions?: Extract<WorkerCommand, { type: 'dimensions' }>;
  private underlay: Buffer | null = null;
  private underlayBusy = false;
  private underlayDirty = false;
  private cachedSlotEndpoints: MultiViewSlotEndpoint[] = [];
  private cachedSlotStats: MultiViewSlotTelemetry[] = [];
  private mvLayout: MultiViewLayout = 'single';
  private mvPipCorner: PipCorner = 'bottom_right';
  private mvSlotAudio: MultiViewSlotAudio[] = Array.from({ length: 4 }, (_, index) => ({
    muted: false,
    gain: index === 0 ? 100 : 0,
    solo: false,
  }));
  private mvSlotMap: [number, number, number, number] = [0, 1, 2, 3];
  private mvSlotDimensions = new Map<number, { width: number; height: number }>();
  lastDataAt: Date | null = null;

  private readonly onSourceOutput: CompositorOptions['onSourceOutput'];

  constructor({ logger, onSourceOutput, ...options }: CompositorOptions) {
    this.onSourceOutput = onSourceOutput;
    this.options = options;
    this.logger = logger;
    this.rect = { x: 0, y: 0, w: options.width, h: options.height };
  }

  get videoPort() {
    return this.options.videoPort;
  }
  get audioPort() {
    return this.options.audioPort;
  }
  getActiveVideoRect() {
    return { ...this.rect };
  }
  get slotEndpoints(): MultiViewSlotEndpoint[] {
    return this.cachedSlotEndpoints.map((e) => ({ ...e }));
  }
  slotEndpoint(physicalIndex: number): MultiViewSlotEndpoint | null {
    if (physicalIndex === 0) {
      return {
        index: 0,
        host: this.options.host,
        videoPort: this.options.videoPort,
        audioPort: this.options.audioPort,
      };
    }
    const found = this.cachedSlotEndpoints.find((e) => e.index === physicalIndex);
    return found ? { ...found } : null;
  }
  getMultiViewSlotStats(): MultiViewSlotTelemetry[] {
    return this.cachedSlotStats.map((s) => ({ ...s }));
  }

  async start(): Promise<void> {
    const worker = launch(this.options);
    this.worker = worker;
    await new Promise<void>((resolve, reject) => {
      let ready = false;
      let failure: Error | undefined;
      worker.on('error', (err) => {
        failure = err;
      });
      worker.on('exit', (code) => {
        const error = failure ?? new Error(`Compositor worker exited (${code})`);
        if (!ready) reject(error);
        if (worker !== this.worker) return;
        this.worker = undefined;
        setCompositorStats(null);
        if (ready) this.scheduleRestart(error);
      });
      worker.on('message', (event: WorkerEvent) => {
        if (worker !== this.worker) return;
        switch (event.type) {
          case 'ready':
            ready = true;
            this.options.videoPort = event.videoPort;
            this.options.audioPort = event.audioPort;
            this.cachedSlotEndpoints = event.slotEndpoints;
            this.underlayBusy = false;
            if (this.dimensions) this.send(this.dimensions);
            if (this.underlay) this.setUnderlayFrame(this.underlay);
            // Replay MultiView state after worker restart
            for (const [physicalIndex, dims] of this.mvSlotDimensions) {
              this.send({
                type: 'multiviewSlotDimensions',
                physicalIndex,
                width: dims.width,
                height: dims.height,
              });
            }
            if (this.mvLayout !== 'single') {
              this.send({
                type: 'multiviewLayout',
                layout: this.mvLayout,
                pipCorner: this.mvPipCorner,
              });
            }
            for (let i = 0; i < this.mvSlotAudio.length; i += 1) {
              const a = this.mvSlotAudio[i]!;
              const defaultGain = i === 0 ? 100 : 0;
              if (a.muted || a.gain !== defaultGain || a.solo) {
                this.send({ type: 'multiviewSlotAudio', index: i, patch: a });
              }
            }
            if (this.sinks) this.send({ type: 'attach', session: ++this.session });
            this.logger.info(
              { videoPort: this.videoPort, audioPort: this.audioPort },
              'Compositor-Worker gestartet',
            );
            resolve();
            break;
          case 'sourceOutput':
            if (event.session === this.session) this.onSourceOutput?.(event.id);
            break;
          case 'stats':
            this.rect = event.rect;
            this.lastDataAt = event.lastDataAt;
            this.cachedSlotStats = event.slotStats;
            setCompositorStats(event.stats);
            break;
          case 'underlayApplied':
            this.underlayBusy = false;
            if (this.underlayDirty) this.setUnderlayFrame(this.underlay);
            break;
          case 'frame':
            this.write(worker, event);
            break;
        }
      });
    });
  }

  private scheduleRestart(error: unknown) {
    this.logger.error({ err: error }, 'Compositor-Worker wird neu gestartet');
    this.retry = setTimeout(() => {
      void this.start().catch((err) => {
        if (this.retry) this.scheduleRestart(err);
      });
    }, 1000);
    this.retry.unref();
  }

  private send(command: WorkerCommand) {
    this.worker?.postMessage(command, command.type === 'ack' ? [command.data] : []);
  }

  private write(worker: Worker, { track, session, data }: Extract<WorkerEvent, { type: 'frame' }>) {
    if (session !== this.session) return;
    const sink = this.sinks?.[track];
    const ack = (error?: Error | null) => {
      if (this.worker === worker && session === this.session)
        this.send({ type: 'ack', track, session, data, failed: Boolean(error) });
    };
    if (!sink || !sink.writable) return ack(new Error('Sink closed'));
    try {
      sink.write(Buffer.from(data), ack);
    } catch (error) {
      ack(error instanceof Error ? error : new Error(String(error)));
    }
  }

  attachSink(video: NodeJS.WritableStream | null, audio: NodeJS.WritableStream | null) {
    this.sinks = { video, audio };
    for (const stream of [video, audio])
      stream?.once('error', (err) => this.logger.debug({ err }, 'Sink-Pipe geschlossen'));
    this.send({ type: 'attach', session: ++this.session });
  }

  disconnectSink() {
    this.session++;
    this.sinks = undefined;
    this.send({ type: 'disconnect' });
  }

  updateFormat(width: number, height: number, fps: number) {
    Object.assign(this.options, { width, height, fps });
    this.send({ type: 'format', width, height, fps });
  }

  setDelay(seconds: number, enabled: boolean) {
    Object.assign(this.options, { delaySeconds: seconds, enabled });
    this.send({ type: 'delay', seconds, enabled });
  }

  setNextSource(id: string | null): void {
    this.send({ type: 'nextSource', id });
  }

  setSourceDimensions(width: number, height: number) {
    this.dimensions = { type: 'dimensions', width, height };
    this.send(this.dimensions);
  }

  setAudioGainDb(db: number) {
    this.options.audioGainDb = db;
    this.send({ type: 'gain', db });
  }

  setVideoLayers(layers: NonNullable<WorkerOptions['videoLayers']>) {
    this.options.videoLayers = layers;
    this.send({ type: 'layers', layers });
  }

  setUnderlayFrame(rgba: Buffer | null) {
    this.underlay = rgba;
    this.underlayDirty = this.underlayBusy;
    if (this.underlayBusy) return;
    this.underlayBusy = true;
    this.send({ type: 'underlay', rgba });
  }

  setMultiViewLayout(layout: MultiViewLayout, pipCorner?: PipCorner) {
    this.mvLayout = layout;
    if (pipCorner) this.mvPipCorner = pipCorner;
    if (layout === 'single') {
      this.mvSlotMap = [0, 1, 2, 3];
      for (let i = 1; i < this.mvSlotAudio.length; i += 1) {
        this.mvSlotAudio[i] = { muted: false, gain: 0, solo: false };
      }
      this.mvSlotDimensions.clear();
    }
    this.send({ type: 'multiviewLayout', layout, pipCorner });
  }

  setMultiViewSlotAudio(index: number, patch: Partial<MultiViewSlotAudio>) {
    const current = this.mvSlotAudio[index];
    if (!current) return;
    this.mvSlotAudio[index] = {
      muted: patch.muted ?? current.muted,
      gain: patch.gain === undefined ? current.gain : Math.max(0, Math.min(150, patch.gain)),
      solo: patch.solo ?? current.solo,
    };
    this.send({ type: 'multiviewSlotAudio', index, patch: this.mvSlotAudio[index]! });
  }

  swapMultiViewSlots(a: number, b: number) {
    if (a < 0 || a > 3 || b < 0 || b > 3 || a === b) return;
    const tmpPhys = this.mvSlotMap[a]!;
    this.mvSlotMap[a] = this.mvSlotMap[b]!;
    this.mvSlotMap[b] = tmpPhys;
    const tmpAudio = this.mvSlotAudio[a]!;
    this.mvSlotAudio[a] = this.mvSlotAudio[b]!;
    this.mvSlotAudio[b] = tmpAudio;
    this.send({ type: 'multiviewSwap', a, b });
  }

  resetMultiViewSlot(physicalIndex: number) {
    this.mvSlotDimensions.delete(physicalIndex);
    this.send({ type: 'multiviewSlotReset', physicalIndex });
  }

  setMultiViewSlotDimensions(physicalIndex: number, width: number, height: number) {
    this.mvSlotDimensions.set(physicalIndex, { width, height });
    this.send({ type: 'multiviewSlotDimensions', physicalIndex, width, height });
  }

  reset() {
    this.lastDataAt = null;
    this.dimensions = undefined;
    this.send({ type: 'reset' });
  }

  async stop() {
    clearTimeout(this.retry);
    this.retry = undefined;
    const worker = this.worker;
    this.worker = undefined;
    this.sinks = undefined;
    setCompositorStats(null);
    await worker?.terminate();
  }
}
