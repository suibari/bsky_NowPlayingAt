// Test stand-in for SvelteKit's `$env/dynamic/private` (see vitest.config.ts).
// Tests may change the values; nothing here is a real credential.
export const env: Record<string, string | undefined> = {
  POSTGREST_URL: 'https://database.invalid',
  CF_CLIENT_ID: 'test',
  CF_CLIENT_SECRET: 'test',
  SESSION_SECRET: 'test-session-secret',
};
