export const MAX_VOICE_SECONDS = 120;
export const MAX_VOICE_BYTES = 5 * 1024 * 1024;
export type VoiceNote = { uri: string };
export type VoicePhase = 'ready' | 'starting' | 'recording' | 'saving';

export function validateVoice(seconds: number, bytes: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_VOICE_SECONDS) return 'Record between 1 and 120 seconds.';
  if (!Number.isFinite(bytes) || bytes <= 0 || bytes > MAX_VOICE_BYTES) return 'The recording is empty or larger than 5 MiB.';
  return null;
}
