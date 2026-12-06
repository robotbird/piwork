/**
 * The adapter types the platform supports, one channel each (design doc
 * §7.1), in the order the admin page lists them. A leaf with no imports: the
 * database schema types the channel key from it and the admin page reads it,
 * so neither has to load the other.
 */
export const SEARCH_ADAPTER_TYPES = [
  "deepseek",
  "tavily",
  "pi-web-access-mcp",
] as const;

export type SearchAdapterType = (typeof SEARCH_ADAPTER_TYPES)[number];
