// v0.3.0 endpoints: custom fields, card extras, templates, extensions,
// workspace branding and automation. Used only by screens that load on demand.
import { b, request, type CustomField, type FieldOption, type FieldValue, type WorkspaceTheme } from "./api";
import type { RepeatRule } from "./repeat";

export interface CardMore {
  fields: Record<string, FieldValue>;
  location: { name: string; lat: number; lng: number } | null;
  estimate_minutes: number | null;
  spent_minutes: number;
  time_entries: { id: string; user_id: string | null; user_name: string | null; minutes: number; note: string; spent_on: string }[];
  blocked_by: CardLink[];
  blocking: CardLink[];
  // v0.6.0
  related: CardLink[];
  duplicate_of: CardLink | null;
  duplicates: CardLink[];
  /** Cards that had this one as a checklist item. */
  item_of: CardLink[];
  votes: number;
  voted: boolean;
  recurrence: RepeatRule | null;
  extensions: Record<string, Record<string, unknown>>;
}

/** Another card, as far as the caller may see it. */
export interface CardLink {
  id: string;
  title: string;
  board_id: string;
  board_title: string;
  list_title: string;
  due_complete: boolean;
  archived: boolean;
  start_at: string | null;
  due_at: string | null;
  priority: number;
  assignees: { id: string; name: string; avatar?: string | null }[];
}

/** How the cards of a board relate; `elsewhere` describes the cards that aren't open cards of it. */
export interface BoardDependencies {
  /** What waits for what: only with the Dependencies extension. */
  edges: { card_id: string; blocker_id: string }[];
  /** `card_id` is related to, a duplicate of, or was a checklist item of `other_id`. */
  links: { kind: "related" | "duplicate" | "item"; card_id: string; other_id: string }[];
  elsewhere: CardLink[];
}

export interface FieldInput {
  name?: string;
  kind?: string;
  options?: FieldOption[];
  default_value?: FieldValue | null;
  show_on_card?: boolean;
}

export interface Template {
  id: string;
  kind: "card" | "board";
  scope: "personal" | "workspace";
  category: string;
  name: string;
  description: string;
  owner_id: string;
  owner_name: string | null;
  payload: TemplatePayload;
  /** Board templates in the gallery: this instead of their content. */
  preview?: BoardPreview;
  can_edit: boolean;
  updated_at: string;
}

export interface Starter {
  id: string;
  kind: "card" | "board";
  category: string;
  name: string;
  description: string;
  payload: TemplatePayload;
  preview?: BoardPreview;
}

/** What the gallery shows of a board template. */
export interface BoardPreview {
  background: string;
  description: string;
  /** `cards` in each list, and the titles of the first few. */
  lists: { title: string; cards: number; titles: string[] }[];
  cards: number;
  checklists: number;
  items: number;
  labels: { name: string; color: string }[];
  fields: { name: string; kind: string }[];
  extensions: string[];
  relations: number;
  assignees: boolean;
  dates: boolean;
  attachments: boolean;
}

/** What of a board goes into a template. */
export interface TemplateContent {
  cards: boolean;
  descriptions: boolean;
  checklists: boolean;
  labels: boolean;
  priorities: boolean;
  fields: boolean;
  field_values: boolean;
  appearance: boolean;
  settings: boolean;
  relations: boolean;
  assignees: boolean;
  dates: boolean;
  attachments: boolean;
}

/** What a new board couldn't take from its template. */
export interface TemplateSkipped {
  members: number;
  files: number;
  relations: number;
  extensions: string[];
}

export interface TemplateCardPayload {
  title: string;
  description?: string;
  priority?: number;
  labels?: { name: string; color: string }[];
  checklists?: { title: string; items: string[] }[];
  fields?: unknown[];
  assignees?: string[];
  due_offset_days?: number | null;
  links?: { name: string; url: string }[];
}

export interface TemplateBoardPayload {
  background?: string;
  description?: string;
  labels?: { name: string; color: string }[];
  fields?: { name: string; kind: string }[];
  lists?: { title: string; cards?: TemplateCardPayload[] }[];
}

export type TemplatePayload = TemplateCardPayload & TemplateBoardPayload;

export interface ApplyOptions {
  assignees?: boolean;
  dates?: boolean;
  attachments?: boolean;
  /** Copied dates keep their local time in this zone. */
  timezone?: string;
}

export interface ExtensionSetting {
  key: string;
  kind: "boolean" | "choice" | "number";
  default: unknown;
  choices?: string[];
}

export interface Extension {
  id: string;
  version: string;
  interface: number;
  name: string;
  description: string;
  category: string;
  permissions: string[];
  surfaces: string[];
  settings: ExtensionSetting[];
  enabled?: boolean;
  allowed?: boolean;
  boards?: number;
  // Board state only.
  values?: Record<string, unknown>;
}

export interface Automation {
  id: string;
  board_id: string;
  name: string;
  kind: AutomationKind;
  enabled: boolean;
  trigger: Record<string, unknown> & { type: string };
  conditions: Conditions;
  actions: (Record<string, unknown> & { type: string })[];
  schedule: Schedule | null;
  next_run_at: string | null;
  last_run_at: string | null;
  created_by: string;
  creator_name: string | null;
  runs_week: number;
  failures_week: number;
  last_status: string | null;
  version: number;
  updated_at: string;
}

export type AutomationKind = "rule" | "scheduled" | "due_date" | "card_button" | "board_button";

export interface Conditions {
  op: "and" | "or";
  items: (Record<string, unknown> & { type: string })[];
}

export interface Schedule {
  freq: "daily" | "weekdays" | "weekly" | "monthly";
  time: string;
  weekdays?: number[];
  day?: number | null;
  tz: string;
}

export interface AutomationInput {
  name: string;
  kind: AutomationKind;
  enabled?: boolean;
  trigger: Record<string, unknown> & { type: string };
  conditions: Conditions;
  actions: (Record<string, unknown> & { type: string })[];
  schedule?: Schedule | null;
}

export interface RunOutcome {
  status: "success" | "skipped" | "test";
  message: string;
  cards: number;
  steps: string[];
  created_cards: string[];
}

export interface AutomationRun {
  id: string;
  automation_id: string;
  automation_name: string | null;
  status: "success" | "failed" | "skipped" | "missed" | "test";
  reason: string;
  card_id: string | null;
  card_title: string | null;
  run_by_name: string | null;
  message: string;
  details: { steps?: string[]; cards?: number };
  started_at: string;
}

export interface Suggestion {
  key: string;
  title: string;
  reason: string;
  draft: AutomationInput;
}

export interface BoardReport {
  board: string;
  open: number;
  overdue: number;
  due_week: number;
  completed_week: number;
  created_week: number;
  lists: { title: string; cards: number }[];
}

const w = (ws: string) => `workspaces/${ws}`;

export const v3 = {
  // Custom fields
  createField: (ws: string, board: string, input: FieldInput) =>
    request<{ field: CustomField }>("POST", `${b(ws, board)}/fields`, input).then((r) => r.field),
  updateField: (ws: string, board: string, id: string, input: FieldInput) =>
    request<{ field: CustomField }>("PATCH", `${b(ws, board)}/fields/${id}`, input).then((r) => r.field),
  deleteField: (ws: string, board: string, id: string, confirm: boolean) =>
    request<{ values_removed: number }>("DELETE", `${b(ws, board)}/fields/${id}${confirm ? "?confirm=true" : ""}`),
  reorderFields: (ws: string, board: string, ids: string[]) => request<{ fields: CustomField[] }>("PUT", `${b(ws, board)}/fields-order`, { ids }),
  setFieldValue: (ws: string, board: string, card: string, field: string, value: FieldValue | null) =>
    request<void>("PUT", `${b(ws, board)}/cards/${card}/fields/${field}`, { value }),
  cardMore: (ws: string, board: string, card: string) => request<CardMore>("GET", `${b(ws, board)}/cards/${card}/more`),
  setLocation: (ws: string, board: string, card: string, loc: { name: string; lat: number; lng: number } | null) =>
    loc
      ? request<void>("PUT", `${b(ws, board)}/cards/${card}/location`, loc)
      : request<void>("DELETE", `${b(ws, board)}/cards/${card}/location`),
  setEstimate: (ws: string, board: string, card: string, minutes: number | null) =>
    request<void>("PUT", `${b(ws, board)}/cards/${card}/estimate`, { minutes }),
  addTime: (ws: string, board: string, card: string, minutes: number, note: string, spent_on?: string) =>
    request<{ id: string }>("POST", `${b(ws, board)}/cards/${card}/time`, { minutes, note, spent_on }),
  deleteTime: (ws: string, board: string, card: string, entry: string) => request<void>("DELETE", `${b(ws, board)}/cards/${card}/time/${entry}`),
  setBlocker: (ws: string, board: string, card: string, blocker: string, on: boolean) =>
    request<void>(on ? "PUT" : "DELETE", `${b(ws, board)}/cards/${card}/blockers/${blocker}`),
  linkCard: (ws: string, board: string, card: string, kind: "related" | "duplicate_of", other: string) =>
    request<void>("POST", `${b(ws, board)}/cards/${card}/links`, { kind, card_id: other }),
  unlinkCard: (ws: string, board: string, card: string, other: string) => request<void>("DELETE", `${b(ws, board)}/cards/${card}/links/${other}`),
  cardPreview: (ws: string, card: string) => request<CardLink & { excerpt: string }>("GET", `${w(ws)}/cards/${card}/preview`),
  /** Open cards of every board the caller can see, latest changed first. */
  findCards: (ws: string, q: string, limit: number) =>
    request<{ cards: { id: string; title: string; board_id: string; board_title: string; list_title: string; due_complete: boolean }[] }>(
      "GET",
      `${w(ws)}/cards?${new URLSearchParams({ ...(q ? { q } : {}), limit: String(limit) })}`,
    ).then((r) => r.cards),
  dependencies: (ws: string, board: string) => request<BoardDependencies>("GET", `${b(ws, board)}/dependencies`),
  /** Makes a card of a checklist item, which stays in its checklist as a link to it. */
  itemToCard: (
    ws: string,
    board: string,
    card: string,
    item: string,
    body: { title: string; list_id: string; keep_assignee: boolean; keep_due: boolean; keep_done: boolean },
  ) => request<{ id: string }>("POST", `${b(ws, board)}/cards/${card}/checklist-items/${item}/card`, body),
  setVote: (ws: string, board: string, card: string, on: boolean) => request<void>(on ? "PUT" : "DELETE", `${b(ws, board)}/cards/${card}/vote`),
  setRecurrence: (ws: string, board: string, card: string, rule: CardMore["recurrence"]) =>
    request<void>("PUT", `${b(ws, board)}/cards/${card}/recurrence`, { rule }),
  setWip: (ws: string, board: string, list: string, limit: number | null) => request<void>("PUT", `${b(ws, board)}/lists/${list}/wip`, { limit }),

  // Templates
  templates: (ws: string, kind?: "card" | "board") =>
    request<{ templates: Template[]; starters: Starter[] }>("GET", `${w(ws)}/templates${kind ? `?kind=${kind}` : ""}`),
  /** Everything the gallery shows; board templates come as previews. */
  gallery: (ws: string) => request<{ templates: Template[]; starters: Starter[] }>("GET", `${w(ws)}/templates?view=preview`),
  saveBoardTemplate: (
    ws: string,
    body: Pick<Template, "name" | "category" | "description" | "scope"> & { from_board: { board_id: string; with_cards: boolean; include?: TemplateContent } },
  ) => request<{ template: Template; cards_left_out: number }>("POST", `${w(ws)}/templates`, body),
  createTemplate: (
    ws: string,
    body: {
      name: string;
      category: string;
      description?: string;
      scope: "personal" | "workspace";
      kind?: "card" | "board";
      payload?: unknown;
      from_card?: { board_id: string; card_id: string };
    },
  ) => request<{ template: Template }>("POST", `${w(ws)}/templates`, body).then((r) => r.template),
  updateTemplate: (ws: string, id: string, body: Partial<Pick<Template, "name" | "category" | "description" | "scope">> & { payload?: unknown }) =>
    request<{ template: Template }>("PATCH", `${w(ws)}/templates/${id}`, body).then((r) => r.template),
  deleteTemplate: (ws: string, id: string) => request<void>("DELETE", `${w(ws)}/templates/${id}`),
  duplicateTemplate: (ws: string, id: string) =>
    request<{ template: Template }>("POST", `${w(ws)}/templates/${encodeURIComponent(id)}/duplicate`, {}).then((r) => r.template),
  useCardTemplate: (ws: string, id: string, body: { board_id: string; list_id: string; title?: string; options: ApplyOptions }) =>
    request<{ card_id: string; board_id: string }>("POST", `${w(ws)}/templates/${encodeURIComponent(id)}/use`, body),
  useBoardTemplate: (ws: string, id: string, body: { title: string; private?: boolean; with_cards: boolean; options?: ApplyOptions }) =>
    request<{ board: { id: string }; skipped: TemplateSkipped }>("POST", `${w(ws)}/templates/${encodeURIComponent(id)}/use`, body),

  // Extensions
  boardExtensions: (ws: string, board: string) =>
    request<{ extensions: (Extension & { settings: ExtensionSetting[] })[] }>("GET", `${b(ws, board)}/extensions`),
  setBoardExtension: (ws: string, board: string, id: string, body: { enabled?: boolean; settings?: Record<string, unknown> }) =>
    request<unknown>("PATCH", `${b(ws, board)}/extensions/${id}`, body),
  workspaceExtensions: (ws: string) => request<{ extensions: Extension[] }>("GET", `${w(ws)}/extensions`).then((r) => r.extensions),
  setWorkspaceExtension: (ws: string, id: string, allowed: boolean) => request<void>("PUT", `${w(ws)}/extensions/${id}`, { allowed }),
  calendarUrl: (ws: string, board: string) => `/api/${b(ws, board)}/calendar.ics`,

  // Branding
  setTheme: (ws: string, theme: WorkspaceTheme) =>
    request<{ theme: WorkspaceTheme }>("PUT", `${w(ws)}/theme`, { theme }).then((r) => r.theme),
  setLogo: (ws: string, file: Blob) => request<void>("PUT", `${w(ws)}/logo`, undefined, { data: file, type: file.type }),
  deleteLogo: (ws: string) => request<void>("DELETE", `${w(ws)}/logo`),

  // Automation
  automations: (ws: string, board: string) => request<{ automations: Automation[]; can_edit: boolean }>("GET", `${b(ws, board)}/automations`),
  createAutomation: (ws: string, board: string, input: AutomationInput) =>
    request<{ automation: Automation }>("POST", `${b(ws, board)}/automations`, input).then((r) => r.automation),
  updateAutomation: (ws: string, board: string, id: string, input: AutomationInput) =>
    request<{ automation: Automation }>("PUT", `${b(ws, board)}/automations/${id}`, input).then((r) => r.automation),
  deleteAutomation: (ws: string, board: string, id: string) => request<void>("DELETE", `${b(ws, board)}/automations/${id}`),
  duplicateAutomation: (ws: string, board: string, id: string) =>
    request<{ automation: Automation }>("POST", `${b(ws, board)}/automations/${id}/duplicate`, {}).then((r) => r.automation),
  setAutomationEnabled: (ws: string, board: string, id: string, enabled: boolean) =>
    request<{ automation: Automation }>("PUT", `${b(ws, board)}/automations/${id}/enabled`, { enabled }).then((r) => r.automation),
  runAutomation: (ws: string, board: string, id: string, card?: string) =>
    request<{ outcome: RunOutcome }>("POST", `${b(ws, board)}/automations/${id}/run`, { card_id: card ?? null }).then((r) => r.outcome),
  testAutomation: (ws: string, board: string, id: string, card?: string) =>
    request<{ outcome: RunOutcome }>("POST", `${b(ws, board)}/automations/${id}/test`, { card_id: card ?? null }).then((r) => r.outcome),
  automationRuns: (ws: string, board: string, automation?: string) =>
    request<{ runs: AutomationRun[] }>("GET", `${b(ws, board)}/automation-runs?limit=100${automation ? `&automation=${automation}` : ""}`).then(
      (r) => r.runs,
    ),
  suggestions: (ws: string, board: string) =>
    request<{ suggestions: Suggestion[]; report: BoardReport }>("GET", `${b(ws, board)}/automation-suggestions`),
};
