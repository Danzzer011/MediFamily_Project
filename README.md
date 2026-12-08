# Welcome to your Expo app 👋

This is an [Expo](https://expo.dev) project created with [`create-expo-app`](https://www.npmjs.com/package/create-expo-app).

## MediFamily: connecting to Supabase

The app runs on built-in demo data by default. To use real accounts and saved data:

1. Ask Daniel to add you to the MediFamily Supabase project.
2. Copy `.env.example` to `.env.local` and fill in the Project URL and publishable key
   (Supabase dashboard → Project Settings → API). Never commit `.env.local`, and never use the secret key.
3. Restart Expo so it reads the new values: `npx expo start -c`.

The database is created from the SQL files in `supabase/migrations/`, run in order in the Supabase SQL Editor.
To give your own table the same access rules as profiles, add `profile_id uuid not null references
public.family_profiles (id) on delete cascade` and use `public.has_profile_access(profile_id)` in its policies.
Then switch your repository the same way as `src/repositories/profileRepository.ts`.

Deleting a profile: by default (with Supabase) it only hides the profile from everyone. Full deletion (its files, then
the profile and all its records) needs migration `20261208000100_profile_deletion_step2.sql` and the `delete-profile`
Edge Function deployed; only then add `EXPO_PUBLIC_PROFILE_DELETION=enabled` to `.env.local`.

The login session is kept by the shared client in `src/config/supabase.ts`. On phones it is saved encrypted
(AES-256 key in `expo-secure-store`, encrypted session in AsyncStorage, see `src/config/encryptedSessionStorage.ts`);
on the web it uses the browser's localStorage.

## Get started

1. Install dependencies

   ```bash
   npm install
   ```

2. Start the app

   ```bash
   npx expo start
   ```

In the output, you'll find options to open the app in a

- [development build](https://docs.expo.dev/develop/development-builds/introduction/)
- [Android emulator](https://docs.expo.dev/workflow/android-studio-emulator/)
- [iOS simulator](https://docs.expo.dev/workflow/ios-simulator/)
- [Expo Go](https://expo.dev/go), a limited sandbox for trying out app development with Expo

You can start developing by editing the files inside the **app** directory. This project uses [file-based routing](https://docs.expo.dev/router/introduction).

## Get a fresh project

When you're ready, run:

```bash
npm run reset-project
```

This command will move the starter code to the **app-example** directory and create a blank **app** directory where you can start developing.

### Other setup steps

- To set up ESLint for linting, run `npx expo lint`, or follow our guide on ["Using ESLint and Prettier"](https://docs.expo.dev/guides/using-eslint/)
- If you'd like to set up unit testing, follow our guide on ["Unit Testing with Jest"](https://docs.expo.dev/develop/unit-testing/)
- Learn more about the TypeScript setup in this template in our guide on ["Using TypeScript"](https://docs.expo.dev/guides/typescript/)

## Learn more

To learn more about developing your project with Expo, look at the following resources:

- [Expo documentation](https://docs.expo.dev/): Learn fundamentals, or go into advanced topics with our [guides](https://docs.expo.dev/guides).
- [Learn Expo tutorial](https://docs.expo.dev/tutorial/introduction/): Follow a step-by-step tutorial where you'll create a project that runs on Android, iOS, and the web.

## Join the community

Join our community of developers creating universal apps.

- [Expo on GitHub](https://github.com/expo/expo): View our open source platform and contribute.
- [Discord community](https://chat.expo.dev): Chat with Expo users and ask questions.
