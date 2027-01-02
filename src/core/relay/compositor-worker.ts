import { Writable } from 'node:stream';
import { parentPort, workerData } from 'node:worker_threads';
import pino from 'pino';
import { CompositorEngine } from './compositor.js';
import type { Track, WorkerCommand, WorkerEvent, WorkerOptions } from './compositor-protocol.js';

const port = parentPort!;
const options: WorkerOptions = workerData;
const engine = new CompositorEngine({
  ...options,
  logger: pino({ enabled: false }),
  onSourceOutput: (id) => send({ type: 'sourceOutput', session, id }),
});
function send(event: WorkerEvent) {
  port.postMessage(event, event.type === 'frame' ? [event.data] : []);
}

// A Writable serializes each track. Its queue remains visible to the engine's
// backpressure checks. Only transfer a staging buffer, never a held YUV frame.
class SinkTrack extends Writable {
  private pending?: (error?: Error | null) => void;
  private staging?: ArrayBuffer;
  constructor(
    private track: Track,
    private session: number,
  ) {
    super();
  }

  override _write(chunk: Buffer, _: BufferEncoding, done: (error?: Error | null) => void) {
    const data =
      this.staging?.byteLength === chunk.length ? this.staging : new ArrayBuffer(chunk.length);
    this.staging = undefined;
    new Uint8Array(data).set(chunk);
    this.pending = done;
    send({ type: 'frame', track: this.track, session: this.session, data });
  }

  ack(data: ArrayBuffer, failed: boolean) {
    this.staging = data;
    const done = this.pending;
    this.pending = undefined;
    done?.(failed ? new Error('Sink disconnected') : null);
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void) {
    this.pending?.(new Error('Sink disconnected'));
    this.pending = undefined;
    done(error);
  }
}

let session = 0;
let tracks: Record<Track, SinkTrack> | undefined;
function disconnect() {
  engine.disconnectSink();
  tracks?.audio.destroy();
  tracks?.video.destroy();
  tracks = undefined;
}

function report() {
  send({
    type: 'stats',
    stats: engine.stats(),
    rect: engine.getActiveVideoRect(),
    lastDataAt: engine.lastDataAt,
    slotStats: engine.getMultiViewSlotStats(),
  });
}

port.on('message', (msg: WorkerCommand) => {
  switch (msg.type) {
    case 'nextSource':
      engine.setNextSource(msg.id);
      break;
    case 'attach':
      disconnect();
      session = msg.session;
      tracks = { video: new SinkTrack('video', session), audio: new SinkTrack('audio', session) };
      engine.attachSink(tracks.video, tracks.audio);
      break;
    case 'disconnect':
      disconnect();
      break;
    case 'ack':
      if (msg.session === session) tracks?.[msg.track].ack(msg.data, msg.failed);
      break;
    case 'reset':
      engine.reset();
      report();
      break;
    case 'delay':
      engine.setDelay(msg.seconds, msg.enabled);
      break;
    case 'format':
      engine.updateFormat(msg.width, msg.height, msg.fps);
      break;
    case 'gain':
      engine.setAudioGainDb(msg.db);
      break;
    case 'dimensions':
      engine.setSourceDimensions(msg.width, msg.height);
      report();
      break;
    case 'layers':
      engine.setVideoLayers(msg.layers);
      report();
      break;
    case 'underlay':
      engine.setUnderlayFrame(
        msg.rgba ? Buffer.from(msg.rgba.buffer, msg.rgba.byteOffset, msg.rgba.byteLength) : null,
      );
      send({ type: 'underlayApplied' });
      break;
    case 'multiviewLayout':
      engine.setMultiViewLayout(msg.layout, msg.pipCorner);
      report();
      break;
    case 'multiviewSlotAudio':
      engine.setMultiViewSlotAudio(msg.index, msg.patch);
      break;
    case 'multiviewSwap':
      engine.swapMultiViewSlots(msg.a, msg.b);
      report();
      break;
    case 'multiviewSlotReset':
      engine.resetMultiViewSlot(msg.physicalIndex);
      report();
      break;
    case 'multiviewSlotDimensions':
      engine.setMultiViewSlotDimensions(msg.physicalIndex, msg.width, msg.height);
      break;
  }
});

await engine.start();
send({
  type: 'ready',
  videoPort: engine.videoPort,
  audioPort: engine.audioPort,
  slotEndpoints: engine.slotEndpoints,
});
report();
setInterval(report, 250).unref();
