import type { Account } from '../models/Account';
import type { AuthRepository } from '../repositories/authRepository';

export type SessionState = {
  account: Account | null;
  isLoading: boolean;
};

// Follows the signed-in account and reports it through onChange.
// - isLoading stays true until the saved session has been read (or an auth event arrived), so the
//   navigator does not decide "logged out" too early and throw away the page the user opened.
// - An auth event (log in, log out, session restored or ended) is newer than the first read,
//   so a slow first read never overwrites it.
// - Nothing is reported after stop() is called.
export function trackSession(
  repository: Pick<AuthRepository, 'getCurrentAccount' | 'onAccountChange'>,
  onChange: (state: SessionState) => void,
): () => void {
  let stopped = false;
  let eventArrived = false;

  const unsubscribe = repository.onAccountChange((account) => {
    if (stopped) return;
    eventArrived = true;
    onChange({ account, isLoading: false });
  });

  repository
    .getCurrentAccount()
    .catch(() => null)
    .then((account) => {
      if (stopped || eventArrived) return;
      onChange({ account, isLoading: false });
    });

  return () => {
    stopped = true;
    unsubscribe();
  };
}
