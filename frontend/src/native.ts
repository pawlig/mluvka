import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { AudioEngine } from "./audio";
import type { Settings } from "./types";

export const isNative = Capacitor.isNativePlatform();
type SocketEvent = { id: string; type: "open" | "text" | "close" | "error"; data?: string; code?: number; reason?: string; message?: string };
interface NativePlugin {
  connect(options: { url: string; id?: string }): Promise<void>;
  send(options: { text: string; id?: string }): Promise<void>;
  close(options?: { id?: string }): Promise<void>;
  audioStart(): Promise<void>;
  audioUpdate(options: Settings): Promise<void>;
  setPtt(options: { active: boolean }): Promise<void>;
  audioStop(): Promise<void>;
  addListener(event: "socket", callback: (event: SocketEvent) => void): Promise<PluginListenerHandle>;
  addListener(event: "audioError", callback: (event: { message: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: "level", callback: (event: { rms: number; talking: boolean }) => void): Promise<PluginListenerHandle>;
}
export const MluvkaNative = registerPlugin<NativePlugin>("MluvkaNative");

/** Textový transport; zvuk nikdy neopustí Swift. ID odděluje stará spojení. */
export class NativeSocket {
  static readonly OPEN = 1;
  readonly OPEN = 1;
  readyState = 0;
  extensions = "";
  binaryType: BinaryType = "arraybuffer";
  bufferedAmount = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private id = crypto.randomUUID();
  private listener?: PluginListenerHandle;
  private operations: Promise<unknown>;
  constructor(url: string) {
    this.operations = this.open(url).catch(() => this.failed());
  }
  private async open(url: string) {
    this.listener = await MluvkaNative.addListener("socket", (event) => {
      if (event.id !== this.id || this.readyState === 3) return;
      if (event.type === "open" && this.readyState === 0) {
        this.readyState = 1;
        this.onopen?.();
      } else if (event.type === "text") this.onmessage?.({ data: event.data ?? "" });
      else if (event.type === "error") this.onerror?.();
      else if (event.type === "close") this.finish();
    });
    if (this.readyState !== 0) { this.finish(); return; }
    await MluvkaNative.connect({ url, id: this.id });
  }
  send(text: string | ArrayBufferLike | Blob | ArrayBufferView) {
    if (this.readyState !== 1) throw new DOMException("Socket není otevřený", "InvalidStateError");
    if (typeof text !== "string") throw new TypeError("Nativní socket přijímá pouze text");
    this.operations = this.operations.then(() => MluvkaNative.send({ text, id: this.id })).catch(() => this.failed());
  }
  close() {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    this.operations = this.operations.then(() => MluvkaNative.close({ id: this.id })).catch(() => {}).finally(() => this.finish());
  }
  private failed() { this.onerror?.(); this.finish(); }
  private finish() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    void this.listener?.remove();
    this.listener = undefined;
    this.onclose?.();
  }
}

const isPermissionDenied = (error: unknown) => {
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : typeof error === "object" && error !== null && "message" in error
          ? String((error as { message: unknown }).message)
          : "";
  return /mikrofon|microphone|permission|denied|povol|nastaven/i.test(message);
};

export class NativeAudioEngine {
  context?: { state: "running" };
  // App při odpojení volitelně flushuje worklet pouze na webové cestě.
  node?: AudioWorkletNode;
  ready = false;
  inputUnavailable = false;
  onBlocked: AudioEngine["onBlocked"] = () => {};
  onInputUnavailable: AudioEngine["onInputUnavailable"] = () => {};
  onOutputBlocked: AudioEngine["onOutputBlocked"] = () => {};
  onPermissionHelp: AudioEngine["onPermissionHelp"] = () => {};
  onCodecFailure: AudioEngine["onCodecFailure"] = () => {};
  private listener?: PluginListenerHandle;
  private audioErrorListener?: PluginListenerHandle;
  private held = false;
  private callActive = false;
  private operations: Promise<unknown> = Promise.resolve();
  constructor(public settings: Settings, public onLevel: AudioEngine["onLevel"], _onFrame: AudioEngine["onFrame"]) {
    window.__mluvkaStats = {
      receivedFrames: 0, sentFrames: 0, rms: 0, micRms: 0, underruns: 0,
      droppedFrames: 0, droppedCaptureFrames: 0, uid: "", sampleRate: 48000,
      bufferMs: 0, targetBufferMs: 60, driftCorrection: 0, maxJump: 0,
      outputRms: 0, upKbps: 0, downKbps: 0, plcFrames: 0, lostFrames: 0,
      codec: "opus", notifySounds: 0, notifyPokes: 0,
    };
  }
  private enqueue(operation: () => Promise<void>): Promise<void> {
    const next = this.operations.then(operation);
    this.operations = next.catch(() => {});
    return next;
  }
  private setInputUnavailable(unavailable: boolean) {
    if (this.inputUnavailable === unavailable) return;
    this.inputUnavailable = unavailable;
    this.onInputUnavailable(unavailable);
  }
  setCallActive(active: boolean) {
    if (active) {
      if (this.callActive) return;
      this.callActive = true;
      if (!this.context) void this.start().catch(() => {});
      return;
    }
    if (!this.callActive && !this.context) return;
    this.callActive = false;
    void this.close().catch(() => {});
  }
  start() {
    return this.enqueue(async () => {
      if (this.context) return;
      if (!this.listener) this.listener = await MluvkaNative.addListener("level", ({ rms, talking }) => {
        window.__mluvkaStats.micRms = rms;
        this.onLevel(rms, talking);
      });
      if (!this.audioErrorListener) this.audioErrorListener = await MluvkaNative.addListener("audioError", (event) => {
        this.context = undefined;
        this.onBlocked(true);
        if (isPermissionDenied(event?.message)) {
          this.setInputUnavailable(true);
          this.onPermissionHelp();
        }
      });
      await MluvkaNative.audioUpdate(this.settings);
      try {
        await MluvkaNative.audioStart();
      } catch (error) {
        this.context = undefined;
        if (isPermissionDenied(error)) {
          this.setInputUnavailable(true);
          this.onPermissionHelp();
        }
        throw error;
      }
      this.context = { state: "running" };
      this.onBlocked(false);
      this.setInputUnavailable(false);
    });
  }
  async resume() {
    if (!this.callActive || this.context) return;
    await this.start().catch(() => this.onBlocked(true));
  }
  async retryMicrophone() {
    try {
      await this.start();
    } catch {
      /* Stav inputUnavailable i onPermissionHelp už aktualizoval start(). */
    }
  }
  close(_releaseMicrophone = false) {
    this.callActive = false;
    this.setInputUnavailable(false);
    return this.enqueue(async () => {
      this.context = undefined;
      this.ready = false;
      await MluvkaNative.audioStop();
      await this.listener?.remove();
      await this.audioErrorListener?.remove();
      this.audioErrorListener = undefined;
      this.listener = undefined;
    });
  }
  update(settings: Settings) {
    this.settings = settings;
    return this.enqueue(() => MluvkaNative.audioUpdate(settings));
  }
  set ptt(active: boolean) {
    this.held = active;
    void this.enqueue(() => MluvkaNative.setPtt({ active })).catch(() => this.onBlocked(true));
  }
  get ptt() { return this.held; }
  transportOffer() { return { codec: "opus", version: 1, quality: this.settings.quality }; }
  async prepareTransport() {}
  negotiate(_codec: string) {} // Vyjednání z hello zpracuje Swift před předáním textu.
  receive(_frame: ArrayBuffer) {}
  test(_active: boolean) {}
  beep(_join: boolean) {}
  async notify(_kind: "zprava" | "poke") {}
  recordSent(_bytes: number) {}
  checkState() {}
  recover(_forceInput = false) {
    if (!this.callActive || this.inputUnavailable) return Promise.resolve();
    return this.start().catch(() => this.onBlocked(true));
  }
}
