// Backups and data retention for administrators of the installation.
import { request, url } from "./api";

export type BackupJob = "backup" | "check" | "restore" | "tidy";
export type BackupStep = "saving" | "verifying" | "checking" | "loading" | "updating" | "exchanging" | "starting";

export interface Backup {
  name: string;
  made_by: "person" | "automatic" | "before_update" | "before_restore";
  created_at: string;
  bytes: number;
  files: number;
  files_missing: boolean;
  /** It was loaded once and compared when it was made. */
  verified: boolean;
  contents: { users?: number; workspaces?: number; boards?: number; cards?: number } | null;
  checked: { at: string; ok: boolean } | null;
}

export interface BackupPlan {
  every: "off" | "day" | "week";
  /** 1 is Monday. */
  weekday: number;
  /** Minutes after midnight in `timezone`. */
  minute: number;
  timezone: string;
  keep: number;
}

export interface BackupResult {
  kind: BackupJob;
  name: string | null;
  problem: string | null;
  detail: string | null;
  automatic: boolean;
  at: string;
}

export interface BackupsHere {
  available: true;
  folder: string;
  backups: Backup[];
  running: { kind: BackupJob; name: string | null; step: BackupStep | null; started_at: string } | null;
  last: BackupResult | null;
  schedule: BackupPlan & { next: string | null };
  /** Copies of the data that earlier restores kept aside. */
  kept: number;
}

export type Backups = BackupsHere | { available: false; reason: "off" | "not_here" };

export interface RetentionOverview {
  security_log_days: number;
  workspaces: {
    id: string;
    /** Null: a workspace the administrator isn't in. */
    name: string | null;
    paused: boolean;
    archived_days: number | null;
    activity_days: number | null;
    next_run_at: string | null;
    last_success_at: string | null;
    boards: number;
    lists: number;
    cards: number;
    files: number;
    activities: number;
  }[];
}

const at = (name: string) => `admin/backups/${encodeURIComponent(name)}`;

export const backups = {
  show: () => request<Backups>("GET", "admin/backups"),
  start: () => request<Backups>("POST", "admin/backups"),
  check: (name: string) => request<Backups>("POST", `${at(name)}/check`),
  restore: (name: string, body: { password: string; acknowledged: boolean; end_integrations: boolean }) => request<Backups>("POST", `${at(name)}/restore`, body),
  remove: (name: string) => request<Backups>("DELETE", at(name)),
  removeKept: () => request<Backups>("POST", "admin/backups/kept/remove"),
  schedule: (plan: BackupPlan) => request<Backups>("PUT", "admin/backups/schedule", plan),
  /** The address the browser then downloads from. */
  download: (name: string, password: string) => request<{ id: string }>("POST", `${at(name)}/download`, { password }).then((r) => url(`admin/backups/downloads/${r.id}`)),
  retention: () => request<RetentionOverview>("GET", "admin/retention"),
};
