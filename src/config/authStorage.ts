// Where Supabase keeps the login session on the web: the browser's own localStorage.
// Phones use authStorage.native.ts instead (Metro picks it automatically).
export const authStorage: Storage | undefined = typeof localStorage === 'undefined' ? undefined : localStorage;
