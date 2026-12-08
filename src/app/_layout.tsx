import { Stack, ThemeProvider } from 'expo-router';

import AppointmentReminderCoordinator from '../components/AppointmentReminderCoordinator';
import MedicationReminderCoordinator from '../components/MedicationReminderCoordinator';
import SplashScreenController from '../components/SplashScreenController';
import { SelectedProfileProvider } from '../context/SelectedProfileContext';
import { SessionProvider, useSession } from '../context/SessionContext';
import { useNavigationTheme } from '../theme';
import { useReturnAfterLogin } from '../viewmodels/auth/useReturnAfterLogin';

// Root layout: the providers wrap every page so they all share the same session and selected profile.
export default function RootLayout() {
  return (
    <ThemeProvider value={useNavigationTheme()}>
      <SessionProvider>
        <SplashScreenController />
        <AppointmentReminderCoordinator />
        <MedicationReminderCoordinator />
        <SelectedProfileProvider>
          <RootNavigator />
        </SelectedProfileProvider>
      </SessionProvider>
    </ThemeProvider>
  );
}

// Logged in -> the (app) pages. Logged out -> the (auth) pages (Login, Register).
// This only steers navigation; the backend is what really protects the data.
function RootNavigator() {
  const { account, isLoading } = useSession();
  const loggedIn = account !== null;

  // a protected link opened while logged out is opened after logging in (if still allowed)
  useReturnAfterLogin(loggedIn, isLoading);

  // Wait until the saved session has been read. Choosing the routes before that would treat a
  // logged-in user as logged out, and the page they opened (a reload or a link) would be lost.
  // Phones keep the splash screen up meanwhile (SplashScreenController); web shows a blank page.
  if (isLoading) return null;

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={loggedIn}>
        <Stack.Screen name="(app)" />
      </Stack.Protected>
      <Stack.Protected guard={!loggedIn}>
        <Stack.Screen name="(auth)" />
      </Stack.Protected>
    </Stack>
  );
}
