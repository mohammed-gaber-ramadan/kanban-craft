// Workspace exports: a copy of a workspace's data as a file.
import { request } from "./api";

export type ExportFormat = "json" | "zip";

export interface ExportEntry {
  id: string;
  format: ExportFormat;
  status: "running" | "done" | "failed" | "cancelled";
  error: string | null;
  file_name: string;
  size_bytes: number | null;
  sha256: string | null;
  /** Uploaded files that were missing or had changed on the server's disk. */
  problems: number;
  by: string | null;
  mine: boolean;
  created_at: string;
  finished_at: string | null;
  downloaded: boolean;
  progress: { step: "data" | "files" | "check"; done: number; total: number } | null;
  /** Until when the file can be downloaded; only for one's own. */
  available_until: string | null;
}

const base = (ws: string) => `workspaces/${ws}/exports`;

export const exports = {
  list: (ws: string) => request<{ exports: ExportEntry[]; keep_minutes: number }>("GET", base(ws)),
  start: (ws: string, format: ExportFormat) => request<{ id: string }>("POST", base(ws), { format }),
  /** Cancels one that is being made, or removes a finished file. */
  remove: (ws: string, id: string) => request<void>("DELETE", `${base(ws)}/${id}`),
  file: (ws: string, id: string) => `/api/${base(ws)}/${id}/file`,
};
