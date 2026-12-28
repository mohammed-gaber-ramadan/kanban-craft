/** A name without an account: it came in with an imported workspace. */
export const isImported = (id: string | null, name: string | null) => id === null && !!name;
