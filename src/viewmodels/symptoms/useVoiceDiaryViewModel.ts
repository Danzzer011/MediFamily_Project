import { RecordingPresets, useAudioPlayer, useAudioPlayerStatus, useAudioRecorder, useAudioRecorderState } from 'expo-audio';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { AppState } from 'react-native';

import { toAppError } from '../../models/errors';
import type { VoiceNote } from '../../models/voiceDiary';
import { voiceDiaryRepository as repository } from '../../repositories/voiceDiaryRepository';
import { createVoiceDiaryController } from './voiceAudioAdapter';

export function useVoiceDiaryViewModel(profileId: string, symptomId: string) {
  const [note, setNote] = useState<VoiceNote | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recording = useAudioRecorderState(recorder);
  const player = useAudioPlayer(null);
  const playback = useAudioPlayerStatus(player);
  const controller = useMemo(() => createVoiceDiaryController(recorder, player, profileId, symptomId, redraw, setNote), [player, recorder, profileId, symptomId]);

  useEffect(() => {
    const subscription = recorder.addListener('recordingStatusUpdate', (status) => {
      if (controller.phase !== 'recording') return;
      if (status.hasError || status.mediaServicesDidReset) void controller.interrupt();
      else if (status.isFinished) void controller.finish();
    });
    return () => subscription.remove();
  }, [controller, recorder]);

  useFocusEffect(useCallback(() => {
    let active = true;
    setLoading(true);
    repository.get(profileId, symptomId).then((value) => { if (active) { setNote(value); setError(''); } })
      .catch((e) => active && setError(toAppError(e).message)).finally(() => active && setLoading(false));
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') { player.pause(); void controller.cancel(); }
    });
    return () => { active = false; subscription.remove(); player.pause(); void controller.cancel(); };
  }, [profileId, symptomId, controller, player]));

  async function play() {
    setBusy(true); setError('');
    try {
      if (playback.playing) { player.pause(); return; }
      const fresh = await repository.get(profileId, symptomId);
      if (!fresh) throw new Error();
      player.replace(fresh.uri);
      player.play();
    } catch { setError('The voice note could not be played. Try again.'); }
    finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true); setError(''); player.pause();
    try { await repository.remove(profileId, symptomId); setNote(null); return true; }
    catch (e) { setError(toAppError(e).message); return false; }
    finally { setBusy(false); }
  }
  return { note, loading, busy, error: error || controller.error, phase: controller.phase,
    seconds: Math.floor(recording.durationMillis / 1000), playing: playback.playing,
    start: () => controller.start(), stop: () => controller.finish(), play, remove };
}
