/** Types for the browser tests that start scripts/claude-standin.mjs themselves. */
export interface Asked {
  what: string;
  /** The last four characters of the key. */
  key: string;
  /** Whether the reader hung up before the answer was complete. */
  closed?: boolean;
  body: { model: string; system: string; messages: { role: string; content: { text: string }[] }[] };
}
export class ClaudeStandin {
  url: string;
  log: Asked[];
  settings: Record<string, string | number>;
  reset(): void;
  listen(port?: number): Promise<this>;
  close(): void;
}
