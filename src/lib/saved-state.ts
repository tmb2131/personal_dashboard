/** How the names of the cookies begin in which `usePersistedState` keeps its copy. */
const PREFIXES = ["dashboard-", "personal-dashboard-", "next3days-"];

/** What the browser remembers about how the dashboard was left, by storage key. */
export function savedStateFrom(
  cookies: readonly { name: string; value: string }[],
): Record<string, string> {
  return Object.fromEntries(
    cookies
      .filter(({ name }) => PREFIXES.some((prefix) => name.startsWith(prefix)))
      .map(({ name, value }) => [name, value]),
  );
}
