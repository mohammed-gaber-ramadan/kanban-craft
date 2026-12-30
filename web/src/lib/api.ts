// Typed client for the Kanban Craft API.
//
// The session lives in an HttpOnly cookie that scripts cannot read; this client
// never sees or stores a token. Every request carries the CSRF header the server
// requires for state-changing calls.

export interface User {
  id: string;
  email: string;
  display_name: string;
  is_instance_admin: boolean;
  locale: string;
  avatar_color?: string | null;
  avatar_initials?: string | null;
  /** How dates and numbers are written, and by which clock; null follows the device. */
  format_locale?: string | null;
  time_zone?: string | null;
}

export interface InstanceState {
  initialized: boolean;
  open_registration: boolean;
  /** Missing on servers older than the Phase 1B update. */
  api_version?: number;
  version?: string;
  /** Map picture tiles chosen by the administrator (absent: the map stays offline). */
  map_tiles?: string | null;
  /** How a forgotten password is replaced: a link by email, or one from the administrator. */
  password_reset?: "email" | "administrator";
}

/** The server API version this web app needs (see tc-http `API_VERSION`). */
export const REQUIRED_API_VERSION = 13;

/** A random id for this browser tab: live updates caused by this tab are ignored. */
export const CLIENT_ID: string =
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export type Role = "owner" | "admin" | "member" | "viewer";
export type BoardRole = "admin" | "editor" | "viewer";
export type Visibility = "workspace" | "private";

export interface Member {
  user_id: string;
  display_name: string;
  avatar?: string | null;
  email: string;
  role: Role;
  joined_at: string;
}

export type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";

export interface Invitation {
  id: string;
  email: string | null;
  role: Exclude<Role, "owner">;
  status: InvitationStatus;
  invited_by_name: string;
  accepted_by_name: string | null;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
}

export interface InvitationPreview {
  workspace_id: string;
  workspace_name: string;
  role: Exclude<Role, "owner">;
  invited_by_name: string;
  email: string | null;
  status: InvitationStatus | "archived";
  expires_at: string;
}

export interface MembersData {
  workspace: Workspace;
  role: Role;
  me: string;
  permissions: WorkspacePermissions;
  members: Member[];
  invitations: Invitation[];
}

export interface BoardMember {
  user_id: string;
  display_name: string;
  avatar?: string | null;
  email: string;
  role: BoardRole;
  workspace_role: Role;
}

export interface BoardMembersData {
  board: BoardSummary;
  role: Role;
  members: BoardMember[];
  /** Workspace members who can be added (managers only). */
  candidates: Member[];
}

export interface Workspace {
  id: string;
  name: string;
  description: string;
  role: Role;
  archived: boolean;
  version: number;
  created_at: string;
  /** Workspace branding (v0.3.0). */
  theme?: WorkspaceTheme;
  /** Changes when the logo changes; absent without a logo. */
  logo_version?: number | null;
}

/** What the caller may do; the server enforces the same rules on every request. */
export interface WorkspaceTheme {
  brand?: string;
  brand_on?: string;
  accent?: string;
  accent_on?: string;
  nav?: "default" | "tinted" | "brand";
  header?: "default" | "brand";
  icon?: string;
  default_background?: string;
}

export interface WorkspacePermissions {
  edit_workspace: boolean;
  archive_workspace: boolean;
  create_board: boolean;
  edit_content: boolean;
  view_members?: boolean;
  manage_members?: boolean;
  transfer_ownership?: boolean;
  export_workspace?: boolean;
}

/** A background preset id (see `lib/backgrounds.ts`); the server validates it. */
export type BoardBackground = string;

export interface BoardSummary {
  id: string;
  title: string;
  description: string;
  background: BoardBackground;
  favorite: boolean;
  created_by: string;
  /** Missing on servers older than Phase 1C (treated as "workspace"). */
  visibility?: Visibility;
  /** The caller's explicit board role, if any. */
  board_role?: BoardRole | null;
  archived: boolean;
  version: number;
  created_at: string;
  /** Workspace branding (v0.3.0). */
  theme?: WorkspaceTheme;
  /** Changes when the logo changes; absent without a logo. */
  logo_version?: number | null;
  updated_at: string;
  can_manage: boolean;
  /** Lists and cards may be changed (missing on older servers). */
  can_edit?: boolean;
}

export interface List {
  id: string;
  title: string;
  position: string;
  version: number;
  pinned?: boolean;
  /** Work-in-progress limit (extension). */
  wip_limit?: number | null;
  /** The caller watches this list. */
  watching?: boolean;
}

export interface Card {
  id: string;
  list_id: string;
  title: string;
  position: string;
  version: number;
  // Badges (board view only; missing on optimistic placeholders and older servers).
  labels?: string[];
  assignees?: string[];
  start_at?: string | null;
  /** The start is an exact moment, not only a day. */
  start_has_time?: boolean;
  due_at?: string | null;
  due_complete?: boolean;
  has_description?: boolean;
  checklist_total?: number;
  checklist_done?: number;
  comments?: number;
  attachments?: number;
  watching?: boolean;
  /** 0 none (left out), 1 low, 2 medium, 3 high, 4 urgent. */
  priority?: number;
  updated_at?: string;
  reminder_minutes?: number | null;
  // v0.3.0
  fields?: Record<string, FieldValue>;
  location_name?: string;
  location_lat?: number;
  location_lng?: number;
  estimate_minutes?: number;
  spent_minutes?: number;
  votes?: number;
  blockers?: number;
  // v0.6.0: open cards waiting for this one, and cards it is linked to.
  blocking?: number;
  related?: number;
  duplicate?: boolean;
  duplicates?: number;
  repeats?: boolean;
  created_at?: string;
}

/** What a copied card takes along besides its title. */
export interface CopyParts {
  description: boolean;
  labels: boolean;
  priority: boolean;
  checklists: boolean;
  /** Ticked items stay ticked. */
  progress: boolean;
  fields: boolean;
  assignees: boolean;
  dates: boolean;
  attachments: boolean;
  relations: boolean;
}

export interface Person {
  id: string;
  display_name: string;
  avatar?: string | null;
  email: string;
}

export interface Label {
  id: string;
  name: string;
  color: string;
}

export type FieldValue = string | number | boolean;
export type FieldKind = "text" | "long_text" | "number" | "date" | "checkbox" | "dropdown" | "link";

export interface FieldOption {
  id: string;
  label: string;
  color: string;
}

export interface CustomField {
  id: string;
  board_id: string;
  name: string;
  kind: FieldKind;
  options: FieldOption[];
  default_value: FieldValue | null;
  show_on_card: boolean;
  position: string;
  value_count: number;
}

export interface ButtonRef {
  id: string;
  name: string;
  kind: "card_button" | "board_button";
  icon: string | null;
}

export interface BoardDetail extends BoardSummary {
  workspace_id: string;
  lists: List[];
  cards: Card[];
  labels?: Label[];
  people?: Person[];
  // v0.3.0
  fields?: CustomField[];
  /** Turned-on extensions: id → settings. */
  extensions?: Record<string, Record<string, unknown>>;
  buttons?: ButtonRef[];
}

export interface ChecklistItem {
  id: string;
  checklist_id: string;
  text: string;
  position: string;
  done: boolean;
  done_by: string | null;
  done_at: string | null;
  /** The one person responsible for this item (someone who can see the board). */
  assignee_id: string | null;
  assignee_name: string | null;
  assignee_avatar?: string | null;
  /** The item's own deadline, as an exact moment. */
  due_at: string | null;
  /** Minutes before the deadline to remind people; absent for none. */
  reminder_minutes?: number | null;
  /** The item became a card and is done when that card is. */
  is_card?: boolean;
  /** That card; absent when the caller can't see it. */
  linked_card?: { id: string; title: string; board_id: string; list_title: string; archived: boolean };
}

/** Left out: unchanged. `null`: cleared. */
export interface ItemChange {
  text?: string;
  done?: boolean;
  assignee_id?: string | null;
  due_at?: string | null;
  reminder_minutes?: number | null;
}

export interface Checklist {
  id: string;
  title: string;
  position: string;
  items: ChecklistItem[];
}

export interface Attachment {
  id: string;
  kind: "file" | "link";
  name: string;
  url: string | null;
  content_type: string | null;
  size_bytes: number | null;
  uploader_id: string | null;
  uploader_name: string | null;
  /** Its workspace was imported without this file: there is a name, but nothing to open. */
  unavailable?: boolean;
  created_at: string;
}

export interface Comment {
  id: string;
  parent_id: string | null;
  author_id: string | null;
  author_name: string | null;
  author_avatar?: string | null;
  body: string;
  created_at: string;
  edited_at: string | null;
  deleted: boolean;
}

export interface Activity {
  id: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_avatar?: string | null;
  kind: string;
  data: Record<string, unknown>;
  created_at: string;
  /** The automation that made this change (v0.3.0). */
  automation_name?: string;
  /** The AI client the person made this change through. */
  via?: string;
}

export interface CardDates {
  start_at: string | null;
  /** The start is an exact moment (true) or only a day; left out in a change, it stays as it was. */
  start_has_time?: boolean | null;
  due_at: string | null;
  due_complete: boolean;
  reminder_minutes: number | null;
}

export interface CardExtras {
  dates: CardDates;
  assignees: Person[];
  labels: Label[];
  board_labels: Label[];
  people: Person[];
  checklists: Checklist[];
  attachments: Attachment[];
  comments: Comment[];
  activity: Activity[];
  watching: boolean;
  watching_list: boolean;
}

export interface CardData {
  card: CardDetail;
  extras: CardExtras;
  can_edit: boolean;
  can_moderate: boolean;
  me: string;
}

export interface Notification {
  id: string;
  workspace_id: string;
  kind: string;
  board_id: string | null;
  card_id: string | null;
  actor_name: string | null;
  data: Record<string, unknown>;
  created_at: string;
  read: boolean;
}

export type SortBy = "title" | "newest" | "oldest" | "due";

export interface BoardData {
  board: BoardDetail;
  role: Role;
  permissions: WorkspacePermissions;
  workspace_archived: boolean;
}

export interface BoardsData {
  boards: BoardSummary[];
  role: Role;
  workspace: Workspace;
  permissions: WorkspacePermissions;
}

export interface CardDetail {
  id: string;
  board_id: string;
  board_title: string;
  list_id: string;
  list_title: string;
  title: string;
  description: string;
  position: string;
  version: number;
  archived: boolean;
  created_at: string;
  updated_at: string;
  priority?: number;
}

export interface ArchivedItems {
  lists: { id: string; title: string; card_count: number; archived_at: string }[];
  cards: { id: string; title: string; list_id: string; list_title: string; list_archived: boolean; archived_at: string }[];
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field?: string;
  /** Which check failed, where the server says so: a short name, never content. */
  readonly detail?: string;

  constructor(status: number, code: string, field?: string, detail?: string) {
    super(code);
    this.status = status;
    this.code = code;
    this.field = field;
    this.detail = detail;
  }
}

/** The server could not be reached (offline, not started, or a static preview). */
export class NetworkError extends Error {}

export function url(path: string): string {
  // Relative to the page so the app also works when served under a sub-path.
  return new URL(`api/${path}`, document.baseURI).toString();
}

export async function request<T>(method: string, path: string, body?: unknown, raw?: { data: Blob; type: string }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url(path), {
      method,
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "X-TC-Request": "1",
        "X-TC-Client": CLIENT_ID,
        ...(raw ? { "Content-Type": raw.type || "application/octet-stream" } : body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: raw ? raw.data : body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new NetworkError("network");
  }
  if (res.status === 204) return undefined as T;
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) {
    // A static host answers API paths with HTML or 404: no Kanban Craft server here.
    throw new NetworkError(`unexpected response ${res.status}`);
  }
  const data = await res.json();
  if (!res.ok) {
    const err = data?.error ?? {};
    throw new ApiError(res.status, String(err.code ?? "unknown_error"), err.field, err.detail);
  }
  return data as T;
}

export const b = (ws: string, board: string) => `workspaces/${ws}/boards/${board}`;

export const api = {
  instance: () => request<InstanceState>("GET", "instance"),
  me: () => request<{ user: User }>("GET", "me").then((r) => r.user),
  register: (body: { email: string; display_name: string; password: string; invite_token?: string }) =>
    request<{ user: User; workspace?: Workspace }>("POST", "auth/register", body),
  signIn: (body: { email: string; password: string }) =>
    request<{ user: User }>("POST", "auth/sign-in", body).then((r) => r.user),
  signOut: () => request<void>("POST", "auth/sign-out"),
  setOpenRegistration: (open: boolean) =>
    request<InstanceState>("PUT", "admin/registration", { open_registration: open }),

  // Workspaces
  workspaces: () => request<{ workspaces: Workspace[] }>("GET", "workspaces").then((r) => r.workspaces),
  createWorkspace: (name: string) =>
    request<{ workspace: Workspace }>("POST", "workspaces", { name }).then((r) => r.workspace),
  updateWorkspace: (ws: string, body: { name?: string; description?: string; expected_version: number }) =>
    request<{ workspace: Workspace }>("PATCH", `workspaces/${ws}`, body).then((r) => r.workspace),
  archiveWorkspace: (ws: string) => request<{ workspace: Workspace }>("POST", `workspaces/${ws}/archive`),
  restoreWorkspace: (ws: string) => request<{ workspace: Workspace }>("POST", `workspaces/${ws}/restore`),

  // Members, invitations, ownership
  members: (ws: string) => request<MembersData>("GET", `workspaces/${ws}/members`),
  changeRole: (ws: string, user: string, role: Role) =>
    request<{ member: Member }>("PATCH", `workspaces/${ws}/members/${user}`, { role }).then((r) => r.member),
  removeMember: (ws: string, user: string) => request<void>("DELETE", `workspaces/${ws}/members/${user}`),
  transferOwnership: (ws: string, user_id: string, confirm_name: string) =>
    request<{ members: Member[] }>("POST", `workspaces/${ws}/transfer-ownership`, { user_id, confirm_name }),
  invite: (ws: string, body: { role: Exclude<Role, "owner">; email?: string; expires_in_days: number }) =>
    request<{ invitation: Invitation; token: string }>("POST", `workspaces/${ws}/invitations`, body),
  revokeInvitation: (ws: string, id: string) =>
    request<{ invitation: Invitation }>("POST", `workspaces/${ws}/invitations/${id}/revoke`).then((r) => r.invitation),
  invitationPreview: (token: string) =>
    request<{ invitation: InvitationPreview }>("POST", "invitations/preview", { token }).then((r) => r.invitation),
  acceptInvitation: (token: string) =>
    request<{ workspace: Workspace }>("POST", "invitations/accept", { token }).then((r) => r.workspace),

  // Boards
  boards: (ws: string, opts: { archived?: boolean; q?: string } = {}) => {
    const params = new URLSearchParams();
    if (opts.archived) params.set("archived", "true");
    if (opts.q) params.set("q", opts.q);
    const qs = params.toString();
    return request<BoardsData>("GET", `workspaces/${ws}/boards${qs ? `?${qs}` : ""}`);
  },
  createBoard: (ws: string, title: string, visibility: Visibility = "workspace", background?: string) =>
    request<{ board: BoardSummary }>("POST", `workspaces/${ws}/boards`, { title, visibility, ...(background ? { background } : {}) }).then((r) => r.board),
  board: (ws: string, board: string) => request<BoardData>("GET", b(ws, board)),
  updateBoard: (
    ws: string,
    board: string,
    body: { title?: string; description?: string; background?: BoardBackground; visibility?: Visibility; expected_version: number },
  ) => request<{ board: BoardSummary }>("PATCH", b(ws, board), body).then((r) => r.board),
  boardMembers: (ws: string, board: string) => request<BoardMembersData>("GET", `${b(ws, board)}/members`),
  setBoardMember: (ws: string, board: string, user: string, role: BoardRole) =>
    request<{ members: BoardMember[] }>("PUT", `${b(ws, board)}/members/${user}`, { role }).then((r) => r.members),
  removeBoardMember: (ws: string, board: string, user: string) =>
    request<void>("DELETE", `${b(ws, board)}/members/${user}`),
  archiveBoard: (ws: string, board: string) => request<{ board: BoardSummary }>("POST", `${b(ws, board)}/archive`),
  restoreBoard: (ws: string, board: string) => request<{ board: BoardSummary }>("POST", `${b(ws, board)}/restore`),
  deleteBoard: (ws: string, board: string, confirm_title: string) =>
    request<void>("DELETE", b(ws, board), { confirm_title }),
  setFavorite: (ws: string, board: string, favorite: boolean) =>
    request<{ favorite: boolean }>(favorite ? "PUT" : "DELETE", `${b(ws, board)}/favorite`),
  archived: (ws: string, board: string) =>
    request<{ archived: ArchivedItems }>("GET", `${b(ws, board)}/archived`).then((r) => r.archived),

  // Lists
  createList: (ws: string, board: string, title: string) =>
    request<{ list: List }>("POST", `${b(ws, board)}/lists`, { title }).then((r) => r.list),
  renameList: (ws: string, board: string, list: string, title: string, expected_version: number) =>
    request<{ list: List }>("PATCH", `${b(ws, board)}/lists/${list}`, { title, expected_version }).then((r) => r.list),
  moveList: (ws: string, board: string, list: string, target: { prev_list_id: string | null; next_list_id: string | null }) =>
    request<{ list: List }>("POST", `${b(ws, board)}/lists/${list}/move`, target).then((r) => r.list),
  archiveList: (ws: string, board: string, list: string) =>
    request<{ list: List }>("POST", `${b(ws, board)}/lists/${list}/archive`).then((r) => r.list),
  restoreList: (ws: string, board: string, list: string) =>
    request<{ list: List }>("POST", `${b(ws, board)}/lists/${list}/restore`).then((r) => r.list),

  // Cards
  createCard: (ws: string, board: string, list: string, title: string) =>
    request<{ card: Card }>("POST", `${b(ws, board)}/lists/${list}/cards`, { title }).then((r) => r.card),
  card: (ws: string, board: string, card: string) => request<CardData>("GET", `${b(ws, board)}/cards/${card}`),
  locateCard: (ws: string, card: string) =>
    request<{ board_id: string }>("GET", `workspaces/${ws}/cards/${card}/locate`).then((r) => r.board_id),

  // Card essentials
  assign: (ws: string, board: string, card: string, user: string, on: boolean) =>
    request<void>(on ? "PUT" : "DELETE", `${b(ws, board)}/cards/${card}/assignees/${user}`),
  createLabel: (ws: string, board: string, name: string, color: string) =>
    request<{ label: Label }>("POST", `${b(ws, board)}/labels`, { name, color }).then((r) => r.label),
  updateLabel: (ws: string, board: string, label: string, name: string, color: string) =>
    request<{ label: Label }>("PATCH", `${b(ws, board)}/labels/${label}`, { name, color }).then((r) => r.label),
  deleteLabel: (ws: string, board: string, label: string) => request<void>("DELETE", `${b(ws, board)}/labels/${label}`),
  setCardLabel: (ws: string, board: string, card: string, label: string, on: boolean) =>
    request<void>(on ? "PUT" : "DELETE", `${b(ws, board)}/cards/${card}/labels/${label}`),
  setDates: (ws: string, board: string, card: string, dates: CardDates) =>
    request<void>("PUT", `${b(ws, board)}/cards/${card}/dates`, dates),
  addChecklist: (ws: string, board: string, card: string, title: string) =>
    request<{ id: string }>("POST", `${b(ws, board)}/cards/${card}/checklists`, { title }),
  renameChecklist: (ws: string, board: string, card: string, checklist: string, title: string) =>
    request<void>("PATCH", `${b(ws, board)}/cards/${card}/checklists/${checklist}`, { title }),
  deleteChecklist: (ws: string, board: string, card: string, checklist: string) =>
    request<void>("DELETE", `${b(ws, board)}/cards/${card}/checklists/${checklist}`),
  addItem: (ws: string, board: string, card: string, checklist: string, text: string) =>
    request<{ id: string }>("POST", `${b(ws, board)}/cards/${card}/checklists/${checklist}/items`, { text }),
  updateItem: (ws: string, board: string, card: string, item: string, body: ItemChange) =>
    request<void>("PATCH", `${b(ws, board)}/cards/${card}/checklist-items/${item}`, body),
  deleteItem: (ws: string, board: string, card: string, item: string) =>
    request<void>("DELETE", `${b(ws, board)}/cards/${card}/checklist-items/${item}`),
  uploadAttachment: (ws: string, board: string, card: string, file: File) =>
    request<{ id: string }>(
      "POST",
      `${b(ws, board)}/cards/${card}/attachments/upload?name=${encodeURIComponent(file.name)}`,
      undefined,
      { data: file, type: file.type },
    ),
  addLink: (ws: string, board: string, card: string, url: string, name: string) =>
    request<{ id: string }>("POST", `${b(ws, board)}/cards/${card}/attachments`, { url, name }),
  deleteAttachment: (ws: string, board: string, card: string, id: string) =>
    request<void>("DELETE", `${b(ws, board)}/cards/${card}/attachments/${id}`),
  attachmentUrl: (ws: string, board: string, card: string, id: string, download = false) =>
    url(`${b(ws, board)}/cards/${card}/attachments/${id}/file${download ? "?download=1" : ""}`),
  addComment: (ws: string, board: string, card: string, body: string, parent_id?: string) =>
    request<{ id: string }>("POST", `${b(ws, board)}/cards/${card}/comments`, { body, parent_id }),
  editComment: (ws: string, board: string, card: string, id: string, body: string) =>
    request<void>("PATCH", `${b(ws, board)}/cards/${card}/comments/${id}`, { body }),
  deleteComment: (ws: string, board: string, card: string, id: string) =>
    request<void>("DELETE", `${b(ws, board)}/cards/${card}/comments/${id}`),
  watchCard: (ws: string, board: string, card: string, on: boolean) =>
    request<{ watching: boolean }>(on ? "PUT" : "DELETE", `${b(ws, board)}/cards/${card}/watch`),

  // List actions
  watchList: (ws: string, board: string, list: string, on: boolean) =>
    request<{ watching: boolean }>(on ? "PUT" : "DELETE", `${b(ws, board)}/lists/${list}/watch`),
  pinList: (ws: string, board: string, list: string, on: boolean) =>
    request<{ list: List }>(on ? "PUT" : "DELETE", `${b(ws, board)}/lists/${list}/pin`).then((r) => r.list),
  copyList: (ws: string, board: string, list: string, title: string, to_board_id: string) =>
    request<{ list: List; board_id: string }>("POST", `${b(ws, board)}/lists/${list}/copy`, { title, to_board_id }),
  transferList: (ws: string, board: string, list: string, to_board_id: string) =>
    request<{ list: List; board_id: string }>("POST", `${b(ws, board)}/lists/${list}/transfer`, { to_board_id }),
  moveAllCards: (ws: string, board: string, list: string, to_board_id: string, to_list_id: string) =>
    request<{ moved: number }>("POST", `${b(ws, board)}/lists/${list}/move-cards`, { to_board_id, to_list_id }),
  sortList: (ws: string, board: string, list: string, by: SortBy) =>
    request<void>("POST", `${b(ws, board)}/lists/${list}/sort`, { by }),
  archiveAllCards: (ws: string, board: string, list: string) =>
    request<{ archived: number }>("POST", `${b(ws, board)}/lists/${list}/archive-cards`),

  // Notifications
  notifications: () => request<{ notifications: Notification[]; unread: number; preferences?: { checklist: boolean } }>("GET", "notifications"),
  setNotificationPreferences: (p: { checklist: boolean }) => request<unknown>("PUT", "notifications/preferences", p),
  markRead: (ids?: string[]) => request<{ marked: number }>("POST", "notifications/read", ids ? { ids } : {}),
  updateCard: (ws: string, board: string, card: string, body: { title?: string; description?: string; expected_version: number }) =>
    request<{ card: CardDetail }>("PATCH", `${b(ws, board)}/cards/${card}`, body).then((r) => r.card),
  moveCard: (
    ws: string,
    board: string,
    card: string,
    target: { to_list_id: string; prev_card_id?: string | null; next_card_id?: string | null; position?: "top" | "bottom" },
  ) => request<{ card: Card }>("POST", `${b(ws, board)}/cards/${card}/move`, target).then((r) => r.card),
  duplicateCard: (ws: string, board: string, card: string, to_list_id: string, title: string, parts?: Partial<CopyParts>) =>
    request<{ card: Card; left_behind: { members: number; files: number } }>("POST", `${b(ws, board)}/cards/${card}/duplicate`, { to_list_id, title, parts }),
  archiveCard: (ws: string, board: string, card: string) =>
    request<{ card: Card }>("POST", `${b(ws, board)}/cards/${card}/archive`).then((r) => r.card),
  restoreCard: (ws: string, board: string, card: string, to_list_id?: string) =>
    request<{ card: Card }>("POST", `${b(ws, board)}/cards/${card}/restore`, to_list_id ? { to_list_id } : {}).then(
      (r) => r.card,
    ),

  // Productivity and insights (v0.2.0): only what the first board load needs;
  // the rest is in api-productivity.ts.
  boardSearch: (ws: string, board: string, q: string) =>
    request<{ card_ids: string[] }>("GET", `${b(ws, board)}/search?q=${encodeURIComponent(q)}`).then((r) => r.card_ids),
};

export interface SearchCard {
  id: string;
  workspace_id: string;
  workspace_name: string;
  board_id: string;
  board_title: string;
  list_title: string;
  title: string;
  /** Part of the description; matched words are wrapped in U+E000 … U+E001. */
  snippet: string | null;
  priority: number;
  due_at: string | null;
  due_complete: boolean;
}

export interface SearchResults {
  workspaces: { id: string; name: string }[];
  boards: { id: string; workspace_id: string; workspace_name: string; title: string; background: string }[];
  cards: SearchCard[];
  comments: SearchInside[];
  files: SearchInside[];
  items: SearchInside[];
}

/** A comment, an attachment (by its name) or a checklist item found inside a card. */
export interface SearchInside {
  id: string;
  /** With U+E000 … U+E001 around the matched words. */
  text: string;
  /** Further matches of this kind in the same card. */
  more: number;
  workspace_id: string;
  workspace_name: string;
  board_id: string;
  board_title: string;
  list_title: string;
  card_id: string;
  card_title: string;
  card_done: boolean;
  /** Who wrote the comment, or who the item is assigned to. */
  person?: string;
  created_at: string;
  content_type?: string;
  is_link: boolean;
  checklist_title?: string;
  done: boolean;
  due_at?: string;
}

export interface WorkCard {
  id: string;
  workspace_id: string;
  workspace_name: string;
  board_id: string;
  board_title: string;
  list_id: string;
  list_title: string;
  title: string;
  priority: number;
  start_at: string | null;
  start_has_time?: boolean;
  due_at: string | null;
  due_complete: boolean;
  updated_at: string;
  labels: Label[];
}

/** An open checklist item given to me (My work). */
export interface WorkItem {
  id: string;
  text: string;
  due_at: string | null;
  assignee_id: string | null;
  checklist_id: string;
  checklist_title: string;
  card_id: string;
  card_title: string;
  list_title: string;
  board_id: string;
  board_title: string;
  workspace_id: string;
  workspace_name: string;
}

export interface BoardLink {
  id: string;
  workspace_id: string;
  workspace_name: string;
  title: string;
  background: string;
  at: string;
}

export interface FeedEntry {
  id: string;
  workspace_id: string;
  board_id: string;
  board_title: string;
  card_id: string | null;
  card_title: string | null;
  list_id: string | null;
  list_title: string | null;
  actor_id: string | null;
  actor_name: string | null;
  actor_avatar?: string | null;
  kind: string;
  automation_name?: string;
  via?: string;
  data: Record<string, unknown>;
  created_at: string;
}

export interface DashboardData {
  work: WorkCard[];
  recent_boards: BoardLink[];
  favorites: BoardLink[];
  activity: FeedEntry[];
}

export interface SavedFilter {
  id: string;
  board_id: string;
  name: string;
  query: string;
  is_default: boolean;
  updated_at: string;
  /** Everyone who can see the board sees it too. */
  shared: boolean;
  mine: boolean;
  can_change: boolean;
  owner_name: string;
}

export type BulkAction =
  | { type: "move"; list_id: string }
  | { type: "assign"; user_id: string; on: boolean }
  | { type: "label"; label_id: string; on: boolean }
  | { type: "priority"; priority: number }
  | { type: "due"; due_at: string | null }
  | { type: "complete"; done: boolean }
  | { type: "archive" }
  | { type: "restore" };

export interface BulkOp {
  card_ids: string[];
  action: BulkAction;
}
