// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require("eslint-config-expo/flat");

module.exports = defineConfig([
  expoConfig,
  {
    // Edge Function entry points run on Deno (npm: imports, Deno global); their logic is in tested .ts files
    ignores: ["dist/*", "example/*", "supabase/functions/**/index.ts"],
  }
]);
