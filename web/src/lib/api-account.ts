// "My account", password recovery, the administrator's pages and data
// retention. Loaded with the screens that use it.
import { request, type User } from "./api";

export interface ProfileData {
  user: User;
  created_at: string;
  password_changed_at: string | null;
}

export interface ProfileChange {
  display_name: string;
  avatar_color: string | null;
  avatar_initials: string | null;
  format_locale: string | null;
  time_zone: string | null;
}

export interface SignedInDevice {
  id: string;
  /** What the browser says it is; null when it doesn't say. */
  browser: string | null;
  system: string | null;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  current: boolean;
}

export type EventGroup = "sign_in" | "password" | "sessions" | "account" | "workspaces" | "integrations" | "installation";

export interface SecurityEvent {
  id: string;
  at: string;
  kind: string;
  outcome: "success" | "failure";
  user_id: string | null;
  user_name: string | null;
  user_email: string | null;
  actor_id: string | null;
  actor_name: string | null;
  workspace_id: string | null;
  workspace_name: string | null;
  device: string | null;
  data: Record<string, unknown>;
}

export interface EventPage {
  events: SecurityEvent[];
  next: string | null;
  kept_days: number;
}

export interface EventQuery {
  group?: EventGroup | "";
  from?: string | null;
  to?: string | null;
  before?: string | null;
}

export interface AssessedWorkspace {
  id: string;
  name: string;
  role: string;
  archived: boolean;
  members: number;
  sole_owner: boolean;
  boards: number;
}

export interface Assessment {
  workspaces: AssessedWorkspace[];
  last_admin: boolean;
  sessions: number;
  tokens: number;
  connections: number;
  automations: number;
  personal_templates: number;
  cards_created: number;
  comments: number;
  files: number;
  assignments: number;
}

export interface Installation {
  security_log_days: number;
  security_log_range: [number, number];
  /** Whether people may use a ChatGPT plan of their own, and why nobody can. */
  personal_ai: { allowed: boolean; impossible: string | null };
  recovery: { method: "email" | "administrator"; from: string | null; site: string };
}

export type ResetState = "valid" | "expired" | "used" | "superseded" | "unknown";

export interface RetentionPolicy {
  archived_days: number | null;
  activity_days: number | null;
  updated_at: string | null;
  updated_by_name: string | null;
  next_run_at: string | null;
  last_success_at: string | null;
}

export interface RetentionRun {
  id: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  boards: number;
  lists: number;
  cards: number;
  files: number;
  activities: number;
  error: string | null;
}

export interface RetentionPreview {
  boards: number;
  lists: number;
  cards: number;
  active_cards: number;
  files: number;
  file_bytes: number;
  activities: number;
}

export interface Retention {
  policy: RetentionPolicy;
  runs: RetentionRun[];
  paused: boolean;
  limits: { archived_days: [number, number]; activity_days: [number, number] };
}

export interface RetentionChoice {
  archived_days: number | null;
  activity_days: number | null;
}

const search = (q: EventQuery) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v) p.set(k, v as string);
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const account = {
  profile: () => request<ProfileData>("GET", "me/profile"),
  saveProfile: (body: ProfileChange) => request<{ user: User }>("PUT", "me/profile", body).then((r) => r.user),
  changePassword: (body: { current_password: string; new_password: string; revoke_integrations: boolean }) => request<void>("POST", "me/password", body),
  sessions: () => request<{ sessions: SignedInDevice[] }>("GET", "me/sessions").then((r) => r.sessions),
  endSession: (id: string) => request<void>("DELETE", `me/sessions/${id}`),
  endSessions: (everywhere: boolean) => request<{ ended: number }>("POST", "me/sessions/end", { everywhere }).then((r) => r.ended),
  events: (q: EventQuery) => request<EventPage>("GET", `me/security-events${search(q)}`),
  assess: () => request<Assessment>("GET", "me/deletion"),
  remove: (body: { password: string; acknowledged: boolean; delete_workspaces: string[] }) => request<void>("POST", "me/deletion", body),
  askReset: (email: string) => request<unknown>("POST", "auth/password-reset", { email }),
  checkReset: (token: string) => request<{ state: ResetState }>("POST", "auth/password-reset/check", { token }).then((r) => r.state),
  completeReset: (body: { token: string; new_password: string; revoke_integrations: boolean }) => request<void>("POST", "auth/password-reset/complete", body),
};

export const installation = {
  show: () => request<Installation>("GET", "admin/installation"),
  save: (security_log_days: number) => request<Installation>("PUT", "admin/installation", { security_log_days }),
  events: (q: EventQuery) => request<EventPage>("GET", `admin/security-events${search(q)}`),
};

export const retention = {
  show: (ws: string) => request<Retention>("GET", `workspaces/${ws}/retention`),
  preview: (ws: string, choice: RetentionChoice) => request<{ preview: RetentionPreview }>("POST", `workspaces/${ws}/retention/preview`, choice).then((r) => r.preview),
  save: (ws: string, choice: RetentionChoice, confirmed: boolean) =>
    request<{ policy: RetentionPolicy }>("PUT", `workspaces/${ws}/retention`, { ...choice, confirmed }).then((r) => r.policy),
};
