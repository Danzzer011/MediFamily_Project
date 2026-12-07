import Constants from 'expo-constants';
import * as Linking from 'expo-linking';
import { router, type Href } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { resolveDestination, toSafeDestination, urlToAppPath } from '../../models/redirectDestination';
import { profileRepository } from '../../repositories/profileRepository';

const configScheme = Constants.expoConfig?.scheme;
const APP_SCHEME = (Array.isArray(configScheme) ? configScheme[0] : configScheme) ?? 'myfirstapp';

// On web the "initial URL" is simply the current address, which the router changes to /login as
// soon as the logged-out pages are shown. So it is read on the very first render, while the root
// layout still waits for the session and no page has been shown yet.
function readWebAddressNow(): string | null {
  return Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.href : null;
}

// When a logged-out user opens a protected link (e.g. a profile's health page), the root layout
// shows Log in instead. This remembers that page and opens it after logging in, on top of the
// profiles list, but only if it is one of this app's pages and the user can still open that profile.
export function useReturnAfterLogin(loggedIn: boolean, isLoading: boolean) {
  const pending = useRef<string | null>(null);
  const initialLinkRead = useRef(false);
  const [webLaunchUrl] = useState(readWebAddressNow);

  // 1. logged out: remember a protected link that opened the app, or that arrives now (phones)
  useEffect(() => {
    if (isLoading) return;
    // the link that started the app counts only once: if the user was already logged in it was
    // opened normally, and it must not come back after a later log out and log in
    const firstTime = !initialLinkRead.current;
    initialLinkRead.current = true;
    if (loggedIn) return;

    let active = true;
    function remember(url: string | null) {
      if (!active) return;
      const destination = toSafeDestination(urlToAppPath(url, APP_SCHEME));
      if (destination) pending.current = destination;
    }
    if (Platform.OS === 'web') {
      if (firstTime) remember(webLaunchUrl);
      return () => {
        active = false;
      };
    }
    if (firstTime) Linking.getInitialURL().then(remember, () => {});
    const subscription = Linking.addEventListener('url', ({ url }) => remember(url));
    return () => {
      active = false;
      subscription.remove();
    };
  }, [isLoading, loggedIn, webLaunchUrl]);

  // 2. logged in: open the remembered page if the user still has access to that profile
  useEffect(() => {
    if (!loggedIn || !pending.current) return;
    let active = true;
    resolveDestination(pending.current, (profileId) => profileRepository.getProfile(profileId)).then((destination) => {
      if (!active) return;
      pending.current = null;
      // checked by resolveDestination: one of this app's protected pages
      if (destination) router.push(destination as Href);
    });
    return () => {
      active = false;
    };
  }, [loggedIn]);
}
