import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';

import { useSession } from '../../context/SessionContext';
import { toAppError } from '../../models/errors';
import { buildSymptomBackup } from '../../models/symptomBackup';
import { driveBackupRepository } from '../../repositories/driveBackupRepository';
import { driveSignInRepository, getDriveSetupMessage } from '../../repositories/driveSignInRepository';
import { profileRepository } from '../../repositories/profileRepository';
import { symptomRepository } from '../../repositories/symptomRepository';
import { useSymptomList } from './useSymptomList';

export function useDriveBackupViewModel(profileId: string) {
  const list = useSymptomList(profileId);
  const { account } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('Google Drive is not signed in for this backup.');
  const operation = useRef<AbortController | null>(null);
  const focused = useRef(false);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => { focused.current = false; operation.current?.abort(); };
  }, []));

  async function backup() {
    if (operation.current) return;
    if (!account) { setError('Sign into MediFamily before backing up a diary.'); return; }
    const setup = getDriveSetupMessage();
    if (setup) { setError(setup); return; }
    const abort = new AbortController();
    operation.current = abort;
    setBusy(true); setError(''); setMessage('Signing into Google Drive…');
    try {
      const token = await driveSignInRepository.signIn();
      if (abort.signal.aborted || !focused.current) return;
      if (!token) { setMessage('Google sign-in cancelled. Nothing was uploaded.'); return; }
      setMessage('Preparing diary backup…');
      // Re-read after consent so current access and the latest diary are checked before export.
      const [profile, symptoms] = await Promise.all([profileRepository.getProfile(profileId), symptomRepository.list(profileId)]);
      if (abort.signal.aborted || !focused.current) return;
      const file = buildSymptomBackup(profile, symptoms);
      setMessage('Uploading diary…');
      await driveBackupRepository.upload(token, file, abort.signal);
      if (!abort.signal.aborted && focused.current) setMessage(`Backup saved to Google Drive: ${file.name}`);
    } catch (e) {
      if (!abort.signal.aborted && focused.current) { setError(toAppError(e).message); setMessage('Backup was not confirmed. Check Drive before retrying.'); }
    } finally {
      operation.current = null;
      setBusy(false);
    }
  }
  return { ...list, busy, error, message, setupMessage: getDriveSetupMessage(), backup };
}
