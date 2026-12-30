// Imports: an exported workspace as a new one, and cards from a CSV file.
import { ApiError, b, request } from "./api";

export interface ImportPerson {
  id: string;
  name: string;
  email: string | null;
  role: string | null;
  /** Cards and checklist items assigned to them. */
  cards: number;
  items: number;
}
export interface ImportWarning {
  code: string;
  name: string | null;
  count: number;
}
export interface Unassigned {
  board_id: string;
  card_id: string;
  card: string;
  item: string | null;
  person: string;
}
export interface ImportSummary {
  head: { workspace_name: string; exported_at: string | null; exported_by: string | null; app_version: string | null; format_version: number };
  description: string;
  logo: boolean;
  created: Record<string, number>;
  in_file: Record<string, number>;
  archived: { boards: number; lists: number; cards: number };
  files: { listed: number; included: number; bytes: number };
  people: ImportPerson[];
  people_total: number;
  unassigned: Unassigned[];
  unassigned_total: number;
  warnings: ImportWarning[];
  unsupported: string[];
}
export interface ImportPreview {
  summary: ImportSummary;
  with_files: boolean;
  me: string | null;
  name: string;
  earlier: { workspace_id: string; name: string; at: string | null } | null;
}
export interface ImportResult {
  workspace_id: string;
  name: string;
  with_files: boolean;
  summary: ImportSummary;
}
export interface Refusal {
  code: string;
  table?: string | null;
  row?: number | null;
  column?: string | null;
}
export interface ImportJob {
  id: string;
  file_name: string;
  bytes: number;
  status: "checking" | "ready" | "refused" | "importing" | "done" | "failed";
  progress: { step: "check" | "files" | "save"; done: number; total: number };
  preview?: ImportPreview;
  refusal?: Refusal;
  result?: ImportResult;
  error?: string;
}
export interface ImportRecord {
  file_name: string;
  created_at: string;
  source: { workspace: string; exported_at: string | null; app_version: string | null };
  result: ImportResult;
}

const base = "workspace-imports";

export const imports = {
  mine: () => request<{ imports: ImportJob[]; max_bytes: number }>("GET", base),
  send: (file: File) => request<{ id: string }>("POST", `${base}?name=${encodeURIComponent(file.name)}`, undefined, { data: file, type: "application/octet-stream" }),
  start: (id: string, name: string, me: string | null) => request<{ id: string }>("POST", `${base}/${id}/start`, { name, me }),
  /** Cancels it, or forgets a checked file. */
  remove: (id: string) => request<void>("DELETE", `${base}/${id}`),
  record: (ws: string) => request<{ import: ImportRecord | null }>("GET", `workspaces/${ws}/import`).then((r) => r.import),
};

// ------------------------------------------------------------ cards from CSV

/** An existing one by its id, or a new one by its place in the list of names. */
export type Place = string | number;

export interface CardRowInput {
  row: number;
  title: string;
  description: string;
  list: Place;
  labels: Place[];
  priority: number;
  assignees: string[];
  start_at: string | null;
  start_has_time: boolean;
  due_at: string | null;
  done: boolean;
  fields: Record<string, string | number | boolean>;
}
export interface CardImport {
  id: string;
  file_name: string;
  new_lists: string[];
  new_labels: string[];
  cards: CardRowInput[];
}
export interface CardImportCheck {
  cards: number;
  lists: number;
  labels: number;
  errors: { row: number; column: string; code: string }[];
  errors_total: number;
}
export interface CardsAdded {
  cards: number;
  lists: number;
  labels: number;
}

export const cardImports = {
  // `handoff`: prepared by an AI client, which hears how it went.
  check: (ws: string, board: string, body: CardImport, handoff?: string) =>
    request<{ check?: CardImportCheck; result?: CardsAdded }>("POST", `${b(ws, board)}/card-imports/check${handoff ? `?handoff=${handoff}` : ""}`, body),
  add: (ws: string, board: string, body: CardImport, handoff?: string) =>
    request<{ result: CardsAdded; before: boolean }>("POST", `${b(ws, board)}/card-imports${handoff ? `?handoff=${handoff}` : ""}`, body),
};

export const isCode = (err: unknown, code: string) => err instanceof ApiError && err.code === code;
