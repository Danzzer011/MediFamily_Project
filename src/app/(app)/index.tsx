import { useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { useCallback } from 'react';

import ProfilesScreen from '../../views/profiles/ProfilesScreen';

export default function Profiles() {
  // When a profile page is opened directly from a link, expo-router gives the list underneath it the
  // same params (e.g. profileId), so going back showed /?profileId=… in the address. The list uses
  // no params: once it is the page on screen, it removes any it was given (from its own route only).
  const navigation = useNavigation();
  const params = useLocalSearchParams();
  const leftover = Object.keys(params).join('&');

  useFocusEffect(
    useCallback(() => {
      if (!leftover) return;
      const cleared = Object.fromEntries(leftover.split('&').map((name) => [name, undefined]));
      navigation.setParams(cleared as never);
    }, [leftover, navigation]),
  );

  return <ProfilesScreen />;
}
