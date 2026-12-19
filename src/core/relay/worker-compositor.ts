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
  lastDataAt: Date | null = null;

  constructor({ logger, ...options }: CompositorOptions) {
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
            this.underlayBusy = false;
            if (this.dimensions) this.send(this.dimensions);
            if (this.underlay) this.setUnderlayFrame(this.underlay);
            if (this.sinks) this.send({ type: 'attach', session: ++this.session });
            this.logger.info(
              { videoPort: this.videoPort, audioPort: this.audioPort },
              'Compositor-Worker gestartet',
            );
            resolve();
            break;
          case 'stats':
            this.rect = event.rect;
            this.lastDataAt = event.lastDataAt;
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
