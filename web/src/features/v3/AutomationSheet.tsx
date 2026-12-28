// Board automation (v0.3.0): rules, scheduled and due-date automations, card
// and board buttons, suggestions, reports and run history, with a three-step
// builder (trigger → conditions and actions → review and save). Everything is
// chosen from lists; nothing typed here is ever run as code.
import { HelpLink } from "@/features/help/HelpLink";
import "@/lib/i18n-extra";
import { useId, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  CopyIcon,
  FlaskConicalIcon,
  HistoryIcon,
  LightbulbIcon,
  ChartPieIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import { DateField } from "@/components/DateField";
import { TimeField } from "@/components/TimeField";
import type { BoardDetail } from "@/lib/api";
import { v3, type Automation, type AutomationInput, type AutomationKind, type AutomationRun, type Schedule } from "@/lib/api-v3";
import { errorMessage } from "@/app/errors";
import { formatDateTime } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { actionText, conditionText, sentence, triggerText } from "./automationText";
import { inFieldOrder } from "./fieldFormat";
import { useText, type TT } from "./text";
import { userZone } from "@/lib/dates";

type Obj = Record<string, unknown> & { type: string };
type Tab = AutomationKind | "suggestions" | "reports" | "activity";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  /** A prepared automation to open in the builder (list and card shortcuts), or `{ tab }` to start at one of the lists. */
  draft?: unknown;
  onChanged: () => void;
  onClose: () => void;
}

const KINDS: AutomationKind[] = ["rule", "scheduled", "due_date", "card_button", "board_button"];

function blank(kind: AutomationKind): AutomationInput {
  const trigger: Obj =
    kind === "rule"
      ? { type: "card_moved" }
      : kind === "scheduled"
        ? { type: "schedule" }
        : kind === "due_date"
          ? { type: "due_date", offset_minutes: -1440 }
          : { type: "button" };
  return {
    name: "",
    kind,
    enabled: true,
    trigger,
    conditions: { op: "and", items: [] },
    actions: [],
    schedule: kind === "scheduled" ? { freq: "weekly", time: "09:00", weekdays: [1], tz: userZone() } : null,
  };
}

const asInput = (a: Automation): AutomationInput => ({
  name: a.name,
  kind: a.kind,
  enabled: a.enabled,
  trigger: a.trigger,
  conditions: a.conditions ?? { op: "and", items: [] },
  actions: a.actions,
  schedule: a.schedule,
});

export default function AutomationSheet({ workspaceId, board, draft, onChanged, onClose }: Props) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const start = (draft ?? null) as AutomationInput | { tab: Tab } | null;
  const initial = start && "kind" in start ? start : null;
  const [tab, setTab] = useState<Tab>(initial?.kind ?? (start && "tab" in start ? start.tab : "rule"));
  const [editing, setEditing] = useState<{ id?: string; input: AutomationInput } | null>(
    initial ? { input: { ...blank(initial.kind), ...initial } } : null,
  );
  const key = ["automations", workspaceId, board.id];
  const query = useQuery({ queryKey: key, queryFn: () => v3.automations(workspaceId, board.id) });
  const canEdit = query.data?.can_edit ?? false;
  const all = query.data?.automations ?? [];
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ["automation-runs", workspaceId, board.id] });
    onChanged();
  };

  async function act(work: () => Promise<unknown>, done?: string) {
    try {
      const r = await work();
      if (done) toast.success(done);
      refresh();
      return r;
    } catch (err) {
      toast.error(errorMessage(t, err));
      return undefined;
    }
  }

  const tabName = (k: Tab) =>
    ({
      rule: tt("auto.tab.rules", "Rules"),
      scheduled: tt("auto.tab.scheduled", "Scheduled"),
      due_date: tt("auto.tab.due", "Due date"),
      card_button: tt("auto.tab.cardButtons", "Card buttons"),
      board_button: tt("auto.tab.boardButtons", "Board buttons"),
      suggestions: tt("auto.tab.suggestions", "Suggestions"),
      reports: tt("auto.tab.reports", "Reports"),
      activity: tt("auto.tab.activity", "Activity"),
    })[k];

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex h-[92dvh] max-h-[92dvh] w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-6xl" data-testid="automation-sheet">
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <ZapIcon className="size-5" aria-hidden="true" />
          <DialogTitle className="text-lg">{tt("auto.title", "Automation")}</DialogTitle>
          <DialogDescription className="sr-only">{tt("auto.intro", "Rules, schedules and buttons that do routine card work for you.")}</DialogDescription>
          <HelpLink to="automation" about={tt("auto.title", "Automation")} className="ms-auto me-9" />
        </div>
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <nav className="flex shrink-0 gap-1 overflow-x-auto border-b p-2 md:w-52 md:flex-col md:border-e md:border-b-0" aria-label={tt("auto.sections", "Automation sections")}>
            {(["rule", "scheduled", "due_date", "card_button", "board_button", "suggestions", "reports", "activity"] as Tab[]).map((k) => (
              <button
                key={k}
                type="button"
                aria-current={tab === k ? "page" : undefined}
                onClick={() => {
                  setTab(k);
                  setEditing(null);
                }}
                className={cn(
                  "shrink-0 rounded-md px-3 py-1.5 text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  tab === k ? "bg-primary/10 font-medium text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
                data-testid={`auto-tab-${k}`}
              >
                {tabName(k)}
                {KINDS.includes(k as AutomationKind) && <span className="ms-1 text-xs text-muted-foreground">({all.filter((a) => a.kind === k).length})</span>}
              </button>
            ))}
          </nav>
          <main className="min-h-0 flex-1 overflow-y-auto p-4">
            {editing ? (
              <Builder
                board={board}
                workspaceId={workspaceId}
                start={editing.input}
                onCancel={() => setEditing(null)}
                onSave={async (input) => {
                  const saved = await act(
                    () => (editing.id ? v3.updateAutomation(workspaceId, board.id, editing.id, input) : v3.createAutomation(workspaceId, board.id, input)),
                    tt("auto.saved", "Automation saved."),
                  );
                  if (saved) {
                    setEditing(null);
                    setTab(input.kind);
                  }
                }}
              />
            ) : KINDS.includes(tab as AutomationKind) ? (
              <KindList
                kind={tab as AutomationKind}
                title={tabName(tab)}
                items={all.filter((a) => a.kind === tab)}
                board={board}
                workspaceId={workspaceId}
                canEdit={canEdit}
                loading={query.isPending}
                onCreate={() => setEditing({ input: blank(tab as AutomationKind) })}
                onEdit={(a) => setEditing({ id: a.id, input: asInput(a) })}
                act={act}
              />
            ) : tab === "suggestions" ? (
              <Suggestions workspaceId={workspaceId} board={board} canEdit={canEdit} onUse={(input) => setEditing({ input })} />
            ) : tab === "reports" ? (
              <Reports workspaceId={workspaceId} board={board} canEdit={canEdit} onCreate={(input) => setEditing({ input })} />
            ) : (
              <RunList workspaceId={workspaceId} boardId={board.id} />
            )}
          </main>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function KindList({
  kind,
  title,
  items,
  board,
  workspaceId,
  canEdit,
  loading,
  onCreate,
  onEdit,
  act,
}: {
  kind: AutomationKind;
  title: string;
  items: Automation[];
  board: BoardDetail;
  workspaceId: string;
  canEdit: boolean;
  loading: boolean;
  onCreate: () => void;
  onEdit: (a: Automation) => void;
  act: (w: () => Promise<unknown>, done?: string) => Promise<unknown>;
}) {
  const { t, tt } = useText();
  const [testCard, setTestCard] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ id: string; text: string } | null>(null);
  const needsCard = kind === "rule" || kind === "card_button" || kind === "due_date";
  const intro = {
    rule: tt("auto.introRule", "Rules react to changes on the board, like a card moving into a list."),
    scheduled: tt("auto.introScheduled", "Scheduled automations run on a calendar, in the time zone you choose."),
    due_date: tt("auto.introDue", "Due-date automations run a set time before or after a card is due."),
    card_button: tt("auto.introCardButton", "Card buttons appear in card details and run on that card."),
    board_button: tt("auto.introBoardButton", "Board buttons appear in the board toolbar and run on every matching card."),
  }[kind];
  return (
    <div className="grid gap-4" data-testid={`auto-list-${kind}`}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold">{title}</h2>
          <p className="text-sm text-muted-foreground">{intro}</p>
        </div>
        {canEdit && (
          <Button onClick={onCreate} data-testid="auto-create">
            <PlusIcon aria-hidden="true" />
            {tt("auto.create", "Create")}
          </Button>
        )}
      </div>
      {loading && <p className="text-sm text-muted-foreground">{t("app.loading")}</p>}
      {!loading && items.length === 0 && <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{tt("auto.none", "Nothing here yet.")}</p>}
      <ul className="grid gap-3">
        {items.map((a) => (
          <li key={a.id} className="grid gap-2 rounded-xl border bg-card p-3" data-testid="auto-item" data-name={a.name}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 font-medium" dir="auto">
                {a.name}
              </span>
              <span
                className={cn(
                  "rounded-full px-2 py-0.5 text-xs",
                  a.enabled ? "bg-moss/15 text-emerald-900 dark:text-emerald-200" : "bg-muted text-muted-foreground",
                )}
              >
                {a.enabled ? tt("auto.on", "On") : tt("auto.off", "Off")}
              </span>
              {a.last_status === "failed" && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-800 dark:bg-red-950 dark:text-red-200">{tt("auto.lastFailed", "Last run failed")}</span>}
            </div>
            <p className="text-sm text-muted-foreground" dir="auto">
              {sentence(asInput(a), tt, board)}
            </p>
            <p className="text-xs text-muted-foreground">
              {tt("auto.stats", "Runs as {{who}} · {{runs}} run(s) this week", { who: a.creator_name ?? "?", runs: a.runs_week })}
              {a.next_run_at ? ` · ${tt("auto.next", "next {{when}}", { when: formatDateTime(a.next_run_at) })}` : ""}
            </p>
            {canEdit && (
              <div className="flex flex-wrap items-center gap-1">
                <label className="me-2 flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    checked={a.enabled}
                    onChange={(e) => void act(() => v3.setAutomationEnabled(workspaceId, board.id, a.id, e.target.checked))}
                    data-testid="auto-enabled"
                  />
                  {tt("auto.enabled", "Enabled")}
                </label>
                <Button size="sm" variant="ghost" onClick={() => onEdit(a)} data-testid="auto-edit">
                  <PencilIcon aria-hidden="true" />
                  {tt("auto.edit", "Edit")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void act(() => v3.duplicateAutomation(workspaceId, board.id, a.id), tt("auto.duplicated", "Copy created (turned off)."))}>
                  <CopyIcon aria-hidden="true" />
                  {tt("auto.duplicate", "Duplicate")}
                </Button>
                {needsCard && (
                  <SelectField
                    size="sm"
                    className="w-44"
                    aria-label={tt("auto.testCard", "Card to try it on")}
                    value={testCard[a.id] ?? ""}
                    onValueChange={(v) => setTestCard({ ...testCard, [a.id]: v })}
                    options={[{ value: "", label: tt("auto.testCard", "Card to try it on") }, ...board.cards.map((c) => ({ value: c.id, label: c.title }))]}
                    data-testid="auto-test-card"
                  />
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={needsCard && !testCard[a.id]}
                  onClick={async () => {
                    const out = (await act(() => v3.testAutomation(workspaceId, board.id, a.id, testCard[a.id]))) as { steps: string[]; message: string } | undefined;
                    if (out) setResult({ id: a.id, text: out.steps.length ? out.steps.join(" · ") : out.message });
                  }}
                  data-testid="auto-test"
                >
                  <FlaskConicalIcon aria-hidden="true" />
                  {tt("auto.test", "Test")}
                </Button>
                {(kind !== "rule" || testCard[a.id]) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={(kind === "card_button" || kind === "rule") && !testCard[a.id]}
                    onClick={async () => {
                      const out = (await act(
                        () => v3.runAutomation(workspaceId, board.id, a.id, needsCard ? testCard[a.id] : undefined),
                        tt("auto.ran", "Ran."),
                      )) as { steps: string[]; message: string } | undefined;
                      if (out) setResult({ id: a.id, text: out.steps.length ? out.steps.join(" · ") : out.message });
                    }}
                    data-testid="auto-run"
                  >
                    <PlayIcon aria-hidden="true" />
                    {tt("auto.runNow", "Run now")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm(tt("auto.confirmDelete", "Delete the automation “{{name}}”? Its history is deleted too.", { name: a.name })))
                      void act(() => v3.deleteAutomation(workspaceId, board.id, a.id), tt("auto.deleted", "Automation deleted."));
                  }}
                  data-testid="auto-delete"
                >
                  <Trash2Icon aria-hidden="true" />
                  {tt("auto.delete", "Delete")}
                </Button>
              </div>
            )}
            {result?.id === a.id && (
              <p className="rounded-md bg-muted p-2 text-sm" role="status" data-testid="auto-result">
                {result.text}
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ----------------------------------------------------------------- builder

function Builder({
  board,
  workspaceId,
  start,
  onSave,
  onCancel,
}: {
  board: BoardDetail;
  workspaceId: string;
  start: AutomationInput;
  onSave: (input: AutomationInput) => Promise<void>;
  onCancel: () => void;
}) {
  const { tt } = useText();
  const [step, setStep] = useState(start.actions.length ? (start.name ? 3 : 2) : 1);
  const [a, setA] = useState<AutomationInput>(start);
  const set = (patch: Partial<AutomationInput>) => setA((x) => ({ ...x, ...patch }));
  const steps = [tt("auto.step1", "Choose the trigger"), tt("auto.step2", "Conditions and actions"), tt("auto.step3", "Review and save")];
  const valid = a.actions.length > 0 && (a.kind !== "scheduled" || !!a.schedule);
  return (
    <div className="grid gap-4" data-testid="auto-builder">
      <ol className="flex flex-wrap items-center gap-2 text-sm" aria-label={tt("auto.steps", "Steps")}>
        {steps.map((s, i) => (
          <li key={s} className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setStep(i + 1)}
              disabled={i + 1 > step && !valid && i > 0}
              aria-current={step === i + 1 ? "step" : undefined}
              className={cn(
                "flex items-center gap-2 rounded-full px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring",
                step === i + 1 ? "bg-primary text-primary-foreground" : "text-muted-foreground",
              )}
            >
              <span className="grid size-6 place-items-center rounded-full border border-current text-xs">{i + 1}</span>
              {s}
            </button>
            {i < 2 && <span aria-hidden="true">›</span>}
          </li>
        ))}
      </ol>
      {step === 1 && <TriggerStep a={a} set={set} board={board} />}
      {step === 2 && <ActionStep a={a} set={set} board={board} workspaceId={workspaceId} />}
      {step === 3 && (
        <div className="grid gap-3" data-testid="auto-review">
          <label className="grid gap-1 text-sm">
            <span className="font-medium">{tt("auto.name", "Name")}</span>
            <Input value={a.name} maxLength={100} required onChange={(e) => set({ name: e.target.value })} data-testid="auto-name" autoFocus />
          </label>
          <p className="rounded-lg bg-muted p-3 text-sm" data-testid="auto-sentence">
            {sentence(a, tt, board)}
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={a.enabled !== false} onChange={(e) => set({ enabled: e.target.checked })} />
            {tt("auto.turnOn", "Turn it on when saved")}
          </label>
          <p className="text-xs text-muted-foreground">{tt("auto.runsAsYou", "It runs with your permissions on this board. If you lose them, it turns itself off.")}</p>
        </div>
      )}
      <div className="flex flex-wrap gap-2 border-t pt-3">
        {step > 1 && (
          <Button variant="outline" onClick={() => setStep(step - 1)}>
            {tt("auto.back", "Back")}
          </Button>
        )}
        {step < 3 ? (
          <Button onClick={() => setStep(step + 1)} disabled={step === 2 && !valid} data-testid="auto-next">
            {tt("auto.nextStep", "Next")}
          </Button>
        ) : (
          <Button onClick={() => void onSave({ ...a, name: a.name.trim() })} disabled={!valid || !a.name.trim()} data-testid="auto-save">
            {tt("auto.save", "Save")}
          </Button>
        )}
        <Button variant="ghost" onClick={onCancel}>
          {tt("common.cancel", "Cancel")}
        </Button>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid gap-1 text-sm">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function ListSelect({ board, value, onChange, any, label }: { board: BoardDetail; value: unknown; onChange: (v: string | undefined) => void; any: string; label: string }) {
  const lists = [...board.lists].sort((x, y) => (x.position < y.position ? -1 : 1));
  return (
    <PickSelect
      label={label}
      value={typeof value === "string" ? value : ""}
      onChange={(v) => onChange(v || undefined)}
      options={[["", any], ...lists.map((l) => [l.id, l.title] as [string, string])]}
      testId="auto-list-select"
    />
  );
}

function PickSelect({ label, value, options, onChange, testId }: { label: string; value: unknown; options: [string, string][]; onChange: (v: string) => void; testId?: string }) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <SelectField
        id={id}
        size="sm"
        value={value === undefined || value === null ? "" : String(value)}
        onValueChange={onChange}
        options={options.map(([v, l]) => ({ value: v, label: l }))}
        data-testid={testId}
      />
    </div>
  );
}

function TriggerStep({ a, set, board }: { a: AutomationInput; set: (p: Partial<AutomationInput>) => void; board: BoardDetail }) {
  const { tt } = useText();
  const tr = a.trigger;
  const setT = (patch: Record<string, unknown>) => set({ trigger: { ...tr, ...patch } as AutomationInput["trigger"] });
  const people: [string, string][] = [["", tt("auto.anyone", "anyone")], ...(board.people ?? []).map((p) => [p.id, p.display_name] as [string, string])];
  const labels: [string, string][] = [["", tt("auto.anyLabel", "any label")], ...(board.labels ?? []).map((l) => [l.id, l.name || l.color] as [string, string])];
  const fields: [string, string][] = [["", tt("auto.anyField", "any field")], ...inFieldOrder(board.fields).map((f) => [f.id, f.name] as [string, string])];
  if (a.kind === "scheduled") {
    const s = a.schedule ?? { freq: "weekly", time: "09:00", weekdays: [1], tz: userZone() };
    const setS = (p: Partial<Schedule>) => set({ schedule: { ...s, ...p } });
    const DAYS = [tt("auto.mon", "Mon"), tt("auto.tue", "Tue"), tt("auto.wed", "Wed"), tt("auto.thu", "Thu"), tt("auto.fri", "Fri"), tt("auto.sat", "Sat"), tt("auto.sun", "Sun")];
    return (
      <div className="grid gap-3 sm:grid-cols-2" data-testid="auto-trigger">
        <PickSelect
          label={tt("auto.freq", "How often")}
          value={s.freq}
          onChange={(v) => setS({ freq: v as Schedule["freq"] })}
          options={[
            ["daily", tt("auto.daily", "Every day")],
            ["weekdays", tt("auto.weekdays", "Every weekday")],
            ["weekly", tt("auto.weekly", "On chosen days of the week")],
            ["monthly", tt("auto.monthly", "Once a month")],
          ]}
          testId="auto-freq"
        />
        <Field label={tt("auto.time", "Time")}>
          <TimeField label={tt("auto.time", "Time")} value={s.time} onChange={(time) => time && setS({ time })} data-testid="auto-time" />
        </Field>
        {s.freq === "weekly" && (
          <fieldset className="flex flex-wrap gap-2 sm:col-span-2">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">{tt("auto.daysLegend", "Days")}</legend>
            {DAYS.map((d, i) => (
              <label key={d} className="flex items-center gap-1 text-sm">
                <input
                  type="checkbox"
                  checked={(s.weekdays ?? []).includes(i + 1)}
                  onChange={(e) => setS({ weekdays: e.target.checked ? [...(s.weekdays ?? []), i + 1].sort() : (s.weekdays ?? []).filter((x) => x !== i + 1) })}
                />
                {d}
              </label>
            ))}
          </fieldset>
        )}
        {s.freq === "monthly" && (
          <Field label={tt("auto.dayOfMonth", "Day of the month")}>
            <Input type="number" min="1" max="31" value={s.day ?? 1} onChange={(e) => setS({ day: Number(e.target.value) })} />
          </Field>
        )}
        <Field label={tt("auto.tz", "Time zone")}>
          <Input value={s.tz} onChange={(e) => setS({ tz: e.target.value })} data-testid="auto-tz" />
        </Field>
      </div>
    );
  }
  if (a.kind === "due_date") {
    const m = Number(tr.offset_minutes ?? 0);
    const unit = Math.abs(m) % 1440 === 0 ? 1440 : 60;
    return (
      <div className="grid gap-3 sm:grid-cols-3" data-testid="auto-trigger">
        <Field label={tt("auto.amount", "How long")}>
          <Input type="number" min="0" value={Math.abs(m) / unit} onChange={(e) => setT({ offset_minutes: Math.sign(m || -1) * Number(e.target.value) * unit })} data-testid="auto-offset" />
        </Field>
        <PickSelect
          label={tt("auto.unit", "Unit")}
          value={unit}
          onChange={(v) => setT({ offset_minutes: Math.sign(m || -1) * (Math.abs(m) / unit) * Number(v) })}
          options={[
            ["60", tt("auto.unitHours", "hours")],
            ["1440", tt("auto.unitDays", "days")],
          ]}
        />
        <PickSelect
          label={tt("auto.when", "When")}
          value={m <= 0 ? "before" : "after"}
          onChange={(v) => setT({ offset_minutes: (v === "before" ? -1 : 1) * Math.abs(m) })}
          options={[
            ["before", tt("auto.before", "before the due date")],
            ["after", tt("auto.after", "after the due date")],
          ]}
        />
      </div>
    );
  }
  if (a.kind === "card_button" || a.kind === "board_button")
    return <p className="text-sm text-muted-foreground" data-testid="auto-trigger">{triggerText(a, tt, board)}. {tt("auto.buttonHint", "Give it a name in the last step; it appears where people can press it.")}</p>;
  return (
    <div className="grid gap-3 sm:grid-cols-2" data-testid="auto-trigger">
      <PickSelect
        label={tt("auto.when", "When")}
        value={tr.type}
        onChange={(v) => set({ trigger: { type: v, ...(v === "assignment" || v === "label" ? { change: "added" } : v === "completion" ? { done: true } : {}) } })}
        options={[
          ["card_created", tt("auto.tr.created", "a card is added")],
          ["card_moved", tt("auto.tr.moved", "a card is moved")],
          ["list_created", tt("auto.tr.list", "a list is added")],
          ["assignment", tt("auto.tr.assignment", "members change")],
          ["label", tt("auto.tr.label", "labels change")],
          ["priority_changed", tt("auto.tr.priority", "the priority changes")],
          ["field_changed", tt("auto.tr.field", "a custom field changes")],
          ["checklist_completed", tt("auto.tr.checklist", "a checklist is finished")],
          ["item_assigned", tt("auto.tr.itemAssigned", "a checklist item is assigned")],
          ["item_completed", tt("auto.tr.itemDone", "a checklist item is ticked")],
          ["item_overdue", tt("auto.tr.itemOverdue", "a checklist item becomes overdue")],
          ["due_date_set", tt("auto.tr.due", "a due date is set")],
          ["completion", tt("auto.tr.completion", "a card is completed or reopened")],
          ["comment_added", tt("auto.tr.comment", "a comment is added")],
        ]}
        testId="auto-trigger-type"
      />
      {tr.type === "card_created" && <ListSelect board={board} label={tt("auto.inList", "In list")} any={tt("auto.anyList", "any list")} value={tr.list_id} onChange={(v) => setT({ list_id: v })} />}
      {tr.type === "card_moved" && <ListSelect board={board} label={tt("auto.intoList", "Into list")} any={tt("auto.anyList", "any list")} value={tr.to_list_id} onChange={(v) => setT({ to_list_id: v })} />}
      {(tr.type === "assignment" || tr.type === "label") && (
        <PickSelect label={tt("auto.change", "Change")} value={tr.change} onChange={(v) => setT({ change: v })} options={[["added", tt("auto.added", "added")], ["removed", tt("auto.removed", "removed")]]} />
      )}
      {(tr.type === "assignment" || tr.type === "item_assigned") && <PickSelect label={tt("auto.whoLabel", "Who")} value={tr.user_id ?? ""} onChange={(v) => setT({ user_id: v || undefined })} options={people} />}
      {tr.type === "label" && <PickSelect label={tt("auto.label", "Label")} value={tr.label_id ?? ""} onChange={(v) => setT({ label_id: v || undefined })} options={labels} />}
      {tr.type === "priority_changed" && (
        <PickSelect
          label={tt("auto.to", "To")}
          value={tr.to ?? ""}
          onChange={(v) => setT({ to: v === "" ? undefined : Number(v) })}
          options={[["", tt("auto.anyPriority", "any priority")], ["4", "4"], ["3", "3"], ["2", "2"], ["1", "1"], ["0", "0"]]}
        />
      )}
      {tr.type === "field_changed" && <PickSelect label={tt("auto.field", "Field")} value={tr.field_id ?? ""} onChange={(v) => setT({ field_id: v || undefined })} options={fields} />}
      {tr.type === "completion" && (
        <PickSelect label={tt("auto.state", "State")} value={String(tr.done !== false)} onChange={(v) => setT({ done: v === "true" })} options={[["true", tt("auto.completed", "completed")], ["false", tt("auto.reopened", "reopened")]]} />
      )}
      {tr.type === "comment_added" && (
        <Field label={tt("auto.contains", "Containing (optional)")}>
          <Input value={String(tr.contains ?? "")} maxLength={100} onChange={(e) => setT({ contains: e.target.value || undefined })} />
        </Field>
      )}
    </div>
  );
}

const CONDITION_TYPES = ["in_list", "not_in_list", "has_member", "no_members", "has_label", "not_label", "priority", "due", "completed", "keyword", "field"];
const ACTION_TYPES = [
  "move_card",
  "copy_card",
  "create_card",
  "rename_card",
  "append_description",
  "archive_card",
  "assign",
  "unassign",
  "add_label",
  "remove_label",
  "set_priority",
  "set_field",
  "set_date",
  "add_checklist",
  "check_items",
  "complete",
  "comment",
  "notify",
  "sort_list",
  "report",
];

function defaults(type: string, board: BoardDetail): Obj {
  const list = [...board.lists].sort((x, y) => (x.position < y.position ? -1 : 1))[0]?.id;
  const label = board.labels?.[0]?.id;
  const field = inFieldOrder(board.fields)[0]?.id;
  const d: Record<string, Obj> = {
    in_list: { type, list_ids: list ? [list] : [] },
    not_in_list: { type, list_ids: list ? [list] : [] },
    has_member: { type },
    no_members: { type },
    has_label: { type, label_id: label },
    not_label: { type, label_id: label },
    priority: { type, cmp: "gte", value: 3 },
    due: { type, state: "overdue" },
    completed: { type, value: false },
    keyword: { type, text: "" },
    field: { type, field_id: field, op: "set" },
    move_card: { type, list_id: list, top: false },
    copy_card: { type, list_id: list },
    create_card: { type, list_id: list, title: "" },
    rename_card: { type, title: "{card.title}" },
    append_description: { type, text: "" },
    archive_card: { type },
    assign: { type, who: "me" },
    unassign: { type },
    add_label: { type, label_id: label },
    remove_label: { type },
    set_priority: { type, priority: 3 },
    set_field: { type, field_id: field, value: "" },
    set_date: { type, which: "due", mode: "relative", days: 1, hour: 17 },
    add_checklist: { type, title: "Checklist", items: [] },
    check_items: { type, done: true },
    complete: { type, done: true },
    comment: { type, text: "" },
    notify: { type, to: "assignees", text: "" },
    sort_list: { type, list_id: list, by: "due" },
    report: { type, to: "me" },
  };
  return d[type] ?? { type };
}

function ActionStep({ a, set, board, workspaceId }: { a: AutomationInput; set: (p: Partial<AutomationInput>) => void; board: BoardDetail; workspaceId: string }) {
  const { tt } = useText();
  const templates = useQuery({ queryKey: ["templates", workspaceId, "card"], queryFn: () => v3.templates(workspaceId, "card"), staleTime: 30_000 });
  const cardTemplates: [string, string][] = [
    ["", tt("auto.noTemplate", "No template")],
    ...[...(templates.data?.templates ?? []), ...(templates.data?.starters ?? [])].filter((x) => x.kind === "card").map((x) => [x.id, x.name] as [string, string]),
  ];
  const cardScoped = a.kind !== "scheduled" && a.kind !== "board_button";
  const listTrigger = a.trigger.type === "list_created";
  const allowed = ACTION_TYPES.filter((x) => !listTrigger || ["create_card", "sort_list", "report"].includes(x));
  const conds = a.conditions.items as Obj[];
  const setConds = (items: Obj[], op = a.conditions.op) => set({ conditions: { op, items } });
  const setAction = (i: number, x: Obj) => set({ actions: a.actions.map((y, j) => (j === i ? x : y)) });
  return (
    <div className="grid gap-6">
      <section className="grid gap-2" aria-labelledby="cond-h" data-testid="auto-conditions">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="cond-h" className="text-sm font-semibold">
            {cardScoped ? tt("auto.onlyIf", "Only if the card…") : tt("auto.whichCards", "For each card that…")}
          </h3>
          {conds.length > 1 && (
            <PickSelect label={tt("auto.match", "Match")} value={a.conditions.op} onChange={(v) => setConds(conds, v as "and" | "or")} options={[["and", tt("auto.all", "all of these")], ["or", tt("auto.any", "any of these")]]} />
          )}
        </div>
        {conds.length === 0 && (
          <p className="text-xs text-muted-foreground">{cardScoped ? tt("auto.noConditions", "No conditions: it always runs.") : tt("auto.allCards", "No conditions: card actions apply to every open card (up to the limit per run).")}</p>
        )}
        {conds.map((c, i) => (
          <ConditionRow key={i} c={c} board={board} onChange={(x) => setConds(conds.map((y, j) => (j === i ? x : y)))} onRemove={() => setConds(conds.filter((_, j) => j !== i))} />
        ))}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setConds([...conds, defaults("in_list", board)])} data-testid="auto-add-condition">
            <PlusIcon aria-hidden="true" />
            {tt("auto.addCondition", "Add a condition")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setConds([...conds, { type: "group", op: "or", items: [defaults("has_label", board), defaults("priority", board)] }])}>
            <PlusIcon aria-hidden="true" />
            {tt("auto.addGroup", "Add an either/or group")}
          </Button>
        </div>
      </section>
      <section className="grid gap-2" aria-labelledby="act-h" data-testid="auto-actions">
        <h3 id="act-h" className="text-sm font-semibold">
          {tt("auto.then", "Then")}
        </h3>
        {a.actions.map((x, i) => (
          <div key={i} className="grid gap-2 rounded-lg border p-2 sm:grid-cols-[12rem_1fr_auto] sm:items-end" data-testid="auto-action">
            <PickSelect
              label={tt("auto.action", "Action {{n}}", { n: i + 1 })}
              value={x.type}
              onChange={(v) => setAction(i, defaults(v, board))}
              options={allowed.map((t) => [t, actionText(defaults(t, board), tt, board).split(" ").slice(0, 3).join(" ").replace(/[“”"]/g, "")])}
              testId="auto-action-type"
            />
            <ActionParams x={x} board={board} templates={cardTemplates} onChange={(y) => setAction(i, y)} />
            <Button variant="ghost" size="icon-sm" aria-label={tt("auto.removeAction", "Remove action {{n}}", { n: i + 1 })} onClick={() => set({ actions: a.actions.filter((_, j) => j !== i) })}>
              <XIcon aria-hidden="true" />
            </Button>
          </div>
        ))}
        <Button variant="outline" size="sm" className="justify-self-start" disabled={a.actions.length >= 20} onClick={() => set({ actions: [...a.actions, defaults(allowed[0]!, board)] })} data-testid="auto-add-action">
          <PlusIcon aria-hidden="true" />
          {tt("auto.addAction", "Add an action")}
        </Button>
        <p className="text-xs text-muted-foreground">
          {tt("auto.vars", "Text can use {card.title}, {card.list}, {board.name}, {date}, {member.name} and {trigger.member}; they are filled in when it runs.")}
          {String(a.trigger.type).startsWith("item_") && ` ${tt("auto.varsItem", "Here also {item.title}, {item.member}, {item.due} and {checklist.name}.")}`}
        </p>
      </section>
    </div>
  );
}

function ConditionRow({ c, board, onChange, onRemove }: { c: Obj; board: BoardDetail; onChange: (c: Obj) => void; onRemove: () => void }) {
  const { tt } = useText();
  const set = (p: Record<string, unknown>) => onChange({ ...c, ...p });
  if (c.type === "group") {
    const items = (c.items as Obj[]) ?? [];
    return (
      <div className="grid gap-2 rounded-lg border border-dashed p-2" data-testid="auto-group">
        <div className="flex items-center gap-2">
          <PickSelect label={tt("auto.group", "Group")} value={c.op} onChange={(v) => set({ op: v })} options={[["or", tt("auto.any", "any of these")], ["and", tt("auto.all", "all of these")]]} />
          <Button variant="ghost" size="icon-sm" className="ms-auto" aria-label={tt("auto.removeGroup", "Remove group")} onClick={onRemove}>
            <XIcon aria-hidden="true" />
          </Button>
        </div>
        {items.map((x, i) => (
          <ConditionRow key={i} c={x} board={board} onChange={(y) => set({ items: items.map((z, j) => (j === i ? y : z)) })} onRemove={() => set({ items: items.filter((_, j) => j !== i) })} />
        ))}
        <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => set({ items: [...items, defaults("in_list", board)] })}>
          <PlusIcon aria-hidden="true" />
          {tt("auto.addCondition", "Add a condition")}
        </Button>
      </div>
    );
  }
  const lists: [string, string][] = [...board.lists].sort((x, y) => (x.position < y.position ? -1 : 1)).map((l) => [l.id, l.title]);
  const labels: [string, string][] = (board.labels ?? []).map((l) => [l.id, l.name || l.color]);
  const people: [string, string][] = [["", tt("auto.anyone", "anyone")], ...(board.people ?? []).map((p) => [p.id, p.display_name] as [string, string])];
  const fields: [string, string][] = inFieldOrder(board.fields).map((f) => [f.id, f.name]);
  return (
    <div className="grid gap-2 rounded-lg bg-muted/50 p-2 sm:grid-cols-[12rem_1fr_auto] sm:items-end" data-testid="auto-condition">
      <PickSelect
        label={tt("auto.condition", "Condition")}
        value={c.type}
        onChange={(v) => onChange(defaults(v, board))}
        options={CONDITION_TYPES.map((t) => [t, conditionText(defaults(t, board), tt, board).replace(/[“”"]/g, "")])}
        testId="auto-condition-type"
      />
      <div className="grid gap-2 sm:grid-cols-2">
        {(c.type === "in_list" || c.type === "not_in_list") && (
          <PickSelect label={tt("auto.list", "List")} value={((c.list_ids as string[]) ?? [])[0]} onChange={(v) => set({ list_ids: [v] })} options={lists} />
        )}
        {c.type === "has_member" && <PickSelect label={tt("auto.whoLabel", "Who")} value={c.user_id ?? ""} onChange={(v) => set({ user_id: v || undefined })} options={people} />}
        {(c.type === "has_label" || c.type === "not_label") && <PickSelect label={tt("auto.label", "Label")} value={c.label_id} onChange={(v) => set({ label_id: v })} options={labels} />}
        {c.type === "priority" && (
          <>
            <PickSelect label={tt("auto.cmp", "Is")} value={c.cmp} onChange={(v) => set({ cmp: v })} options={[["gte", "≥"], ["eq", "="], ["lte", "≤"]]} />
            <PickSelect label={tt("auto.level", "Level")} value={c.value} onChange={(v) => set({ value: Number(v) })} options={[["4", "4"], ["3", "3"], ["2", "2"], ["1", "1"], ["0", "0"]]} />
          </>
        )}
        {c.type === "due" && (
          <PickSelect
            label={tt("auto.due", "Due date")}
            value={c.state}
            onChange={(v) => set({ state: v })}
            options={[
              ["overdue", tt("auto.overdue", "overdue")],
              ["due_today", tt("auto.dueToday", "today")],
              ["due_week", tt("auto.dueWeek", "within a week")],
              ["set", tt("auto.dueSetC", "set")],
              ["none", tt("auto.dueNone", "not set")],
            ]}
          />
        )}
        {c.type === "completed" && <PickSelect label={tt("auto.state", "State")} value={String(c.value)} onChange={(v) => set({ value: v === "true" })} options={[["false", tt("auto.notDone", "not complete")], ["true", tt("auto.done", "complete")]]} />}
        {c.type === "keyword" && (
          <Field label={tt("auto.text", "Text")}>
            <Input value={String(c.text ?? "")} maxLength={100} onChange={(e) => set({ text: e.target.value })} />
          </Field>
        )}
        {c.type === "field" && (
          <>
            <PickSelect label={tt("auto.field", "Field")} value={c.field_id} onChange={(v) => set({ field_id: v })} options={fields} />
            <PickSelect
              label={tt("auto.op", "Test")}
              value={c.op}
              onChange={(v) => set({ op: v })}
              options={[
                ["set", tt("auto.opSet", "has a value")],
                ["unset", tt("auto.opUnset", "is empty")],
                ["eq", tt("auto.opEq", "equals")],
                ["neq", tt("auto.opNeq", "does not equal")],
                ["contains", tt("auto.opContains", "contains")],
                ["gt", tt("auto.opGt", "is greater than")],
                ["lt", tt("auto.opLt", "is less than")],
              ]}
            />
            {!["set", "unset"].includes(String(c.op)) && <FieldValueInput board={board} fieldId={c.field_id} value={c.value} onChange={(v) => set({ value: v })} />}
          </>
        )}
      </div>
      <Button variant="ghost" size="icon-sm" aria-label={tt("auto.removeCondition", "Remove condition")} onClick={onRemove}>
        <XIcon aria-hidden="true" />
      </Button>
    </div>
  );
}

function FieldValueInput({ board, fieldId, value, onChange }: { board: BoardDetail; fieldId: unknown; value: unknown; onChange: (v: unknown) => void }) {
  const { tt } = useText();
  const f = (board.fields ?? []).find((x) => x.id === fieldId);
  if (f?.kind === "dropdown")
    return <PickSelect label={tt("auto.value", "Value")} value={value ?? ""} onChange={onChange} options={[["", "—"], ...f.options.map((o) => [o.id, o.label] as [string, string])]} />;
  if (f?.kind === "checkbox") return <PickSelect label={tt("auto.value", "Value")} value={String(value === true)} onChange={(v) => onChange(v === "true")} options={[["true", "✓"], ["false", "—"]]} />;
  if (f?.kind === "date")
    return (
      <Field label={tt("auto.value", "Value")}>
        <DateField label={tt("auto.value", "Value")} value={typeof value === "string" && value ? value : null} onSave={(v) => onChange(v ?? "")} />
      </Field>
    );
  return (
    <Field label={tt("auto.value", "Value")}>
      <Input
        type={f?.kind === "number" ? "number" : "text"}
        value={value === undefined || value === null ? "" : String(value)}
        onChange={(e) => onChange(f?.kind === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value)}
      />
    </Field>
  );
}

function ActionParams({ x, board, templates, onChange }: { x: Obj; board: BoardDetail; templates: [string, string][]; onChange: (x: Obj) => void }) {
  const { tt } = useText();
  const set = (p: Record<string, unknown>) => onChange({ ...x, ...p });
  const lists: [string, string][] = [...board.lists].sort((a, b) => (a.position < b.position ? -1 : 1)).map((l) => [l.id, l.title]);
  const labels: [string, string][] = (board.labels ?? []).map((l) => [l.id, l.name || l.color]);
  const whoOptions: [string, string][] = [
    ["me", tt("auto.who.me", "me (the person it runs as)")],
    ["trigger_member", tt("auto.who.trigger", "the person in the change")],
    ...(board.people ?? []).map((p) => [`user:${p.id}`, p.display_name] as [string, string]),
  ];
  const whoValue = (w: unknown) => (w && typeof w === "object" ? `user:${(w as { user: string }).user}` : String(w ?? ""));
  const whoParse = (v: string) => (v.startsWith("user:") ? { user: v.slice(5) } : v || undefined);
  const text = (key: string, label: string, max = 500) => (
    <Field label={label}>
      <Input value={String(x[key] ?? "")} maxLength={max} onChange={(e) => set({ [key]: e.target.value })} data-testid={`auto-param-${key}`} />
    </Field>
  );
  switch (x.type) {
    case "move_card":
    case "copy_card":
    case "sort_list":
    case "create_card":
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <PickSelect label={tt("auto.list", "List")} value={x.list_id} onChange={(v) => set({ list_id: v })} options={lists} testId="auto-param-list" />
          {x.type === "move_card" && <PickSelect label={tt("auto.position", "Position")} value={String(!!x.top)} onChange={(v) => set({ top: v === "true" })} options={[["false", tt("auto.bottom", "bottom")], ["true", tt("auto.top", "top")]]} />}
          {x.type === "sort_list" && (
            <PickSelect label={tt("auto.by", "By")} value={x.by} onChange={(v) => set({ by: v })} options={[["due", tt("auto.byDue", "due date")], ["title", tt("auto.byTitle", "title")], ["newest", tt("auto.byNewest", "newest first")], ["oldest", tt("auto.byOldest", "oldest first")]]} />
          )}
          {x.type === "create_card" && (
            <>
              {text("title", tt("auto.cardTitle", "Card title"), 512)}
              <PickSelect label={tt("auto.template", "From template")} value={x.template_id ?? ""} onChange={(v) => set({ template_id: v || undefined })} options={templates} />
            </>
          )}
        </div>
      );
    case "rename_card":
      return text("title", tt("auto.newTitle", "New title"), 512);
    case "append_description":
      return text("text", tt("auto.text", "Text"), 2000);
    case "assign":
      return <PickSelect label={tt("auto.whoLabel", "Who")} value={whoValue(x.who)} onChange={(v) => set({ who: whoParse(v) })} options={whoOptions} />;
    case "unassign":
      return <PickSelect label={tt("auto.whoLabel", "Who")} value={whoValue(x.who)} onChange={(v) => set({ who: whoParse(v) })} options={[["", tt("auto.who.everyone", "everyone")], ...whoOptions]} />;
    case "add_label":
      return <PickSelect label={tt("auto.label", "Label")} value={x.label_id} onChange={(v) => set({ label_id: v })} options={labels} />;
    case "remove_label":
      return <PickSelect label={tt("auto.label", "Label")} value={x.label_id ?? ""} onChange={(v) => set({ label_id: v || undefined })} options={[["", tt("auto.everyLabel", "every label")], ...labels]} />;
    case "set_priority":
      return <PickSelect label={tt("auto.level", "Level")} value={x.priority} onChange={(v) => set({ priority: Number(v) })} options={[["4", "4 — urgent"], ["3", "3 — high"], ["2", "2 — medium"], ["1", "1 — low"], ["0", "0 — none"]]} />;
    case "set_field":
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <PickSelect label={tt("auto.field", "Field")} value={x.field_id} onChange={(v) => set({ field_id: v, value: "" })} options={inFieldOrder(board.fields).map((f) => [f.id, f.name])} />
          <FieldValueInput board={board} fieldId={x.field_id} value={x.value} onChange={(v) => set({ value: v })} />
        </div>
      );
    case "set_date":
      return (
        <div className="grid gap-2 sm:grid-cols-4">
          <PickSelect label={tt("auto.which", "Date")} value={x.which} onChange={(v) => set({ which: v })} options={[["due", tt("auto.dueDate", "due")], ["start", tt("auto.startDate", "start")]]} />
          <PickSelect
            label={tt("auto.how", "How")}
            value={x.mode}
            onChange={(v) => set({ mode: v })}
            options={[["relative", tt("auto.relative", "days from today")], ["shift", tt("auto.shift", "move by days")], ["clear", tt("auto.clear", "clear")]]}
          />
          {x.mode !== "clear" && (
            <Field label={tt("auto.daysN", "Days")}>
              <Input type="number" value={Number(x.days ?? 0)} onChange={(e) => set({ days: Number(e.target.value) })} />
            </Field>
          )}
          {x.mode === "relative" && (
            <Field label={tt("auto.hour", "Hour")}>
              <Input type="number" min="0" max="23" value={Number(x.hour ?? 17)} onChange={(e) => set({ hour: Number(e.target.value) })} />
            </Field>
          )}
        </div>
      );
    case "add_checklist":
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          {text("title", tt("auto.checklistTitle", "Checklist title"), 200)}
          <Field label={tt("auto.items", "Items (one per line)")}>
            <textarea
              className="min-h-16 rounded-md border border-input bg-background p-2 text-sm"
              value={((x.items as string[]) ?? []).join("\n")}
              onChange={(e) => set({ items: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 50) })}
            />
          </Field>
        </div>
      );
    case "check_items":
    case "complete":
      return (
        <PickSelect
          label={tt("auto.state", "State")}
          value={String(x.done !== false)}
          onChange={(v) => set({ done: v === "true" })}
          options={[["true", x.type === "complete" ? tt("auto.done", "complete") : tt("auto.ticked", "ticked")], ["false", x.type === "complete" ? tt("auto.notDone", "not complete") : tt("auto.unticked", "unticked")]]}
        />
      );
    case "comment":
      return text("text", tt("auto.comment", "Comment"), 2000);
    case "notify":
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <PickSelect
            label={tt("auto.notifyWho", "Notify")}
            value={x.to}
            onChange={(v) => set({ to: v })}
            options={[["assignees", tt("auto.toAssignees", "the card’s members")], ["watchers", tt("auto.toWatchers", "the card’s watchers")], ["board", tt("auto.toBoard", "everyone on the board")], ["me", tt("auto.toMe", "me")]]}
          />
          {text("text", tt("auto.message", "Message"), 300)}
        </div>
      );
    case "report":
      return <PickSelect label={tt("auto.sendTo", "Send to")} value={x.to} onChange={(v) => set({ to: v })} options={[["me", tt("auto.toMe", "me")], ["board", tt("auto.toBoard", "everyone on the board")]]} />;
  }
  return <span />;
}

// ------------------------------------------------------ other sections

function Suggestions({ workspaceId, board, canEdit, onUse }: { workspaceId: string; board: BoardDetail; canEdit: boolean; onUse: (a: AutomationInput) => void }) {
  const { t, tt } = useText();
  const q = useQuery({ queryKey: ["automation-suggestions", workspaceId, board.id], queryFn: () => v3.suggestions(workspaceId, board.id) });
  return (
    <div className="grid gap-3" data-testid="auto-suggestions">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <LightbulbIcon className="size-4" aria-hidden="true" />
        {tt("auto.tab.suggestions", "Suggestions")}
      </h2>
      <p className="text-sm text-muted-foreground">{tt("auto.suggestIntro", "Ideas based on how this board is used. Nothing is created until you save it.")}</p>
      {q.isPending && <p className="text-sm text-muted-foreground">{t("app.loading")}</p>}
      {q.data?.suggestions.length === 0 && <p className="text-sm text-muted-foreground">{tt("auto.noSuggestions", "No suggestions right now.")}</p>}
      <ul className="grid gap-2">
        {q.data?.suggestions.map((s) => (
          <li key={s.key} className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3" data-testid="auto-suggestion">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{s.title}</p>
              <p className="text-xs text-muted-foreground">{s.reason}</p>
            </div>
            {canEdit && (
              <Button size="sm" onClick={() => onUse({ ...blank(s.draft.kind), ...s.draft, schedule: s.draft.schedule ? { ...s.draft.schedule, tz: userZone() } : null })} data-testid="auto-suggestion-use">
                {tt("auto.useSuggestion", "Set it up")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Reports({ workspaceId, board, canEdit, onCreate }: { workspaceId: string; board: BoardDetail; canEdit: boolean; onCreate: (a: AutomationInput) => void }) {
  const { t, tt } = useText();
  const q = useQuery({ queryKey: ["automation-suggestions", workspaceId, board.id], queryFn: () => v3.suggestions(workspaceId, board.id) });
  const r = q.data?.report;
  return (
    <div className="grid gap-4" data-testid="auto-reports">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <ChartPieIcon className="size-4" aria-hidden="true" />
        {tt("auto.reportTitle", "Board summary")}
      </h2>
      {!r ? (
        <p className="text-sm text-muted-foreground">{t("app.loading")}</p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {(
              [
                [tt("auto.rOpen", "Open"), r.open],
                [tt("auto.rOverdue", "Overdue"), r.overdue],
                [tt("auto.rDueWeek", "Due this week"), r.due_week],
                [tt("auto.rDone", "Finished in 7 days"), r.completed_week],
                [tt("auto.rCreated", "Added in 7 days"), r.created_week],
              ] as [string, number][]
            ).map(([k, v]) => (
              <div key={k} className="rounded-lg border p-3">
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="text-2xl font-semibold tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          <ul className="grid gap-1 text-sm">
            {r.lists.map((l) => (
              <li key={l.title} className="flex justify-between border-b py-1">
                <span>{l.title}</span>
                <span className="tabular-nums">{l.cards}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {canEdit && (
        <Button
          variant="outline"
          className="justify-self-start"
          onClick={() =>
            onCreate({
              ...blank("scheduled"),
              name: tt("auto.weeklyReport", "Weekly board summary"),
              schedule: { freq: "weekly", time: "16:00", weekdays: [5], tz: userZone() },
              actions: [{ type: "report", to: "me" }],
            })
          }
          data-testid="auto-report-schedule"
        >
          {tt("auto.scheduleReport", "Send this summary on a schedule…")}
        </Button>
      )}
    </div>
  );
}

function RunList({ workspaceId, boardId }: { workspaceId: string; boardId: string }) {
  const { t, tt } = useText();
  const q = useQuery({ queryKey: ["automation-runs", workspaceId, boardId], queryFn: () => v3.automationRuns(workspaceId, boardId) });
  const label = (s: AutomationRun["status"]) =>
    ({ success: tt("auto.r.success", "Done"), failed: tt("auto.r.failed", "Failed"), skipped: tt("auto.r.skipped", "Skipped"), missed: tt("auto.r.missed", "Missed"), test: tt("auto.r.test", "Test") })[s];
  return (
    <div className="grid gap-3" data-testid="auto-activity">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <HistoryIcon className="size-4" aria-hidden="true" />
        {tt("auto.tab.activity", "Activity")}
      </h2>
      {q.isPending && <p className="text-sm text-muted-foreground">{t("app.loading")}</p>}
      {q.data?.length === 0 && <p className="text-sm text-muted-foreground">{tt("auto.noRuns", "No automation has run on this board yet.")}</p>}
      <ol className="grid gap-2">
        {q.data?.map((r) => (
          <li key={r.id} className="grid gap-1 rounded-lg border p-2 text-sm" data-testid="auto-run-row" data-status={r.status}>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={cn(
                  "rounded-full px-2 py-0.5 text-xs",
                  r.status === "success" ? "bg-moss/15 text-emerald-900 dark:text-emerald-200" : r.status === "failed" ? "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200" : "bg-muted text-muted-foreground",
                )}
              >
                {label(r.status)}
              </span>
              <span className="font-medium">{r.automation_name}</span>
              {r.card_title && <span className="text-muted-foreground">· {r.card_title}</span>}
              <span className="ms-auto text-xs text-muted-foreground">{formatDateTime(r.started_at)}</span>
            </div>
            {(r.details?.steps?.length ?? 0) > 0 && <p className="text-xs text-muted-foreground">{r.details.steps!.join(" · ")}</p>}
            {r.message && <p className="text-xs">{r.message}</p>}
            {r.run_by_name && <p className="text-xs text-muted-foreground">{tt("auto.runBy", "As {{who}} ({{reason}})", { who: r.run_by_name, reason: r.reason })}</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}

export type { TT };
