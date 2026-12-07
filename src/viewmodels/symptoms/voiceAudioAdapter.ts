import { AudioModule, setAudioModeAsync, type AudioPlayer, type AudioRecorder } from 'expo-audio';
import { File } from 'expo-file-system';
import { MAX_VOICE_SECONDS, type VoiceNote } from '../../models/voiceDiary';
import { voiceDiaryRepository as repository } from '../../repositories/voiceDiaryRepository';
import { VoiceDiaryController } from './voiceDiaryController';

// Microphone calls are deferred until the controller handles a user action.
export function createVoiceDiaryController(recorder: AudioRecorder, player: AudioPlayer, profileId: string, symptomId: string, changed: () => void, saved: (note: VoiceNote) => void) {
  let startedAt = 0;
  return new VoiceDiaryController({
    permission: async () => (await AudioModule.requestRecordingPermissionsAsync()).granted,
    start: async () => {
      player.pause();
      try {
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        await recorder.prepareToRecordAsync();
        startedAt = Date.now();
        recorder.record({ forDuration: MAX_VOICE_SECONDS });
      } catch {
        try { await recorder.stop(); } catch { /* Preparation may have failed. */ }
        await setAudioModeAsync({ allowsRecording: false });
        throw new Error('The microphone could not start. Please try again.');
      }
    },
    stop: async () => {
      // Native auto-stop can reset duration; elapsed time is a fallback only.
      const seconds = Math.min(MAX_VOICE_SECONDS, recorder.getStatus().durationMillis / 1000 || (Date.now() - startedAt) / 1000);
      try { await recorder.stop(); }
      finally { await setAudioModeAsync({ allowsRecording: false }); }
      return { uri: recorder.uri ?? '', seconds };
    },
    discard: (uri) => { try { if (uri && new File(uri).exists) new File(uri).delete(); } catch { /* Cache can already be gone. */ } },
    save: (uri, seconds) => repository.save(profileId, symptomId, uri, seconds),
  }, changed, saved);
}
