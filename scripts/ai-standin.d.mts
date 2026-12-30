/** Types for the browser tests that start scripts/ai-standin.mjs themselves. */
export interface Entry {
  what: string;
  account?: string;
  client?: string;
  /** Whether the reader hung up before the answer was complete. */
  closed?: boolean;
  body?: { input: { role: string; content: { text: string }[] }[] };
}
export type Settings = Record<string, string | number>;
export class AiStandin {
  url: string;
  log: Entry[];
  settings: Settings;
  accounts: Record<string, Settings>;
  reset(): void;
  listen(port?: number): Promise<this>;
  close(): void;
}
