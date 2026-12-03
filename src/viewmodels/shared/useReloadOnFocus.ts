import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { AppState } from 'react-native';

/** The data-storage plan's refresh interval while the app is open (§6). */
export const ACTIVE_REFRESH_INTERVAL_MS = 30_000;

type ReloadOptions = {
  /** Also reload when the app comes back to the foreground while this page is shown. */
  onForeground?: boolean;
  /** Also reload every N ms while this page is shown and the app is active (list pages only). */
  pollMs?: number;
};

// Gives a ViewModel a number that goes up every time its page comes back into view
// (and whenever reload() is called). ViewModels load their data in a useEffect that
// depends on reloadKey, so returning to a page always shows the latest saved data.
// The options are opt-in, so pages that do not pass them behave exactly as before.
export function useReloadOnFocus(options: ReloadOptions = {}) {
  const [reloadKey, setReloadKey] = useState(0);
  const { onForeground = false, pollMs } = options;

  useFocusEffect(
    useCallback(() => {
      setReloadKey((key) => key + 1);
      const bump = () => setReloadKey((key) => key + 1);

      const subscription = onForeground
        ? AppState.addEventListener('change', (state) => {
            if (state === 'active') bump();
          })
        : null;
      const timer =
        pollMs && pollMs > 0
          ? setInterval(() => {
              if (AppState.currentState === 'active') bump();
            }, pollMs)
          : null;

      // stops when the page loses focus, so hidden pages never poll
      return () => {
        subscription?.remove();
        if (timer) clearInterval(timer);
      };
    }, [onForeground, pollMs]),
  );

  function reload() {
    setReloadKey((key) => key + 1);
  }

  return { reloadKey, reload };
}
