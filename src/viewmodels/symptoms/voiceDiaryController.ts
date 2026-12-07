import { MAX_VOICE_SECONDS, type VoiceNote, type VoicePhase } from '../../models/voiceDiary';

// Plain state logic, separate from microphone APIs so failures and leaving can be tested.
export type VoicePorts = {
  permission(): Promise<boolean>;
  start(): Promise<void>;
  stop(): Promise<{ uri: string; seconds: number }>;
  discard(uri: string): void;
  save(uri: string, seconds: number): Promise<VoiceNote>;
};
export class VoiceDiaryController {
  phase: VoicePhase = 'ready';
  error = '';
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private ports: VoicePorts, private changed: () => void, private saved: (note: VoiceNote) => void) {}
  private update(phase: VoicePhase) { this.phase = phase; this.changed(); }
  private isStarting() { return this.phase === 'starting'; }
  async start() {
    if (this.phase !== 'ready') return;
    const generation = ++this.generation;
    this.error = '';
    this.update('starting');
    try {
      const allowed = await this.ports.permission();
      if (generation !== this.generation) return;
      if (!allowed) throw new Error('Microphone permission denied. Enable it in device settings to record.');
      await this.ports.start();
      if (generation !== this.generation) {
        const recording = await this.ports.stop();
        this.ports.discard(recording.uri);
        return;
      }
      this.update('recording');
      this.timer = setTimeout(() => void this.finish(), MAX_VOICE_SECONDS * 1000);
    } catch (error) {
      if (generation === this.generation) this.error = error instanceof Error ? error.message : 'Recording failed. Please try again.';
    } finally {
      if (this.isStarting()) this.update('ready');
    }
  }
  async finish() {
    if (this.phase !== 'recording') return;
    clearTimeout(this.timer);
    const generation = this.generation;
    this.update('saving');
    let uri = '';
    try {
      const recording = await this.ports.stop();
      uri = recording.uri;
      if (generation !== this.generation) return;
      if (!uri || recording.seconds <= 0 || recording.seconds > MAX_VOICE_SECONDS + 1) throw new Error('Recording failed. Please try again.');
      const note = await this.ports.save(uri, Math.min(recording.seconds, MAX_VOICE_SECONDS));
      if (generation === this.generation) this.saved(note);
    } catch {
      if (generation === this.generation) this.error = 'The voice note could not be saved. Your previous note is kept. Try again.';
    } finally {
      if (uri) this.ports.discard(uri);
      this.update('ready');
    }
  }
  async cancel() {
    ++this.generation;
    clearTimeout(this.timer);
    if (this.phase === 'recording') {
      this.update('saving');
      try { const recording = await this.ports.stop(); this.ports.discard(recording.uri); }
      catch { this.error = 'Recording interrupted. Please try again.'; }
      finally { this.update('ready'); }
    }
  }
  async interrupt() {
    await this.cancel();
    this.error = 'Recording interrupted. Please try again.';
    this.changed();
  }
}
