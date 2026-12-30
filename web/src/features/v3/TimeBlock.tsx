// Time on a card (Time tracking extension), in two steps: how long it should
// take, then the time spent, logged part by part. Either can be left out.
import { Imported } from "@/features/import/Imported";
import "@/lib/i18n-extra";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DateField } from "@/components/DateField";
import { v3, type CardMore as More } from "@/lib/api-v3";
import { dayDate, dayOf } from "@/lib/calendar";
import { shortDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { duration, useText } from "./text";

/** The most the server takes at once. */
const MOST = { estimate: 1_000_000, log: 100_000 };

interface FormProps {
  about: string;
  value?: number | null;
  most: number;
  choices: number[];
  submit: string;
  submitId: string;
  /** Test ids of the two fields. */
  fields: [string, string];
  onSubmit: (minutes: number) => Promise<boolean>;
  /** More fields, between the time and the buttons. */
  children?: ReactNode;
  /** More buttons, after the first. */
  buttons: ReactNode;
}

/** Hours and minutes, with the usual amounts one press away. */
function AmountForm({ about, value, most, choices, submit, submitId, fields, onSubmit, children, buttons }: FormProps) {
  const { tt } = useText();
  const [hours, setHours] = useState(value ? String(Math.floor(value / 60) || "") : "");
  const [minutes, setMinutes] = useState(value ? String(value % 60 || "") : "");
  const [busy, setBusy] = useState(false);
  const total = Math.round(Number(hours || 0) * 60 + Number(minutes || 0));
  const right = Number.isFinite(total) && Number(hours || 0) >= 0 && Number(minutes || 0) >= 0 && total > 0 && total <= most;
  return (
    <form
      className="grid gap-3 rounded-lg border p-3"
      aria-label={about}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!right || busy) return;
        setBusy(true);
        if (!(await onSubmit(total))) setBusy(false);
      }}
    >
      <div className="grid gap-1.5" role="group" aria-label={about}>
        <span className="text-sm font-medium" aria-hidden="true">
          {about}
        </span>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <label className="flex items-center gap-1.5 text-sm">
            <Input type="number" min="0" step="any" inputMode="decimal" className="w-16 pointer-coarse:h-11" value={hours} placeholder="0" onChange={(e) => setHours(e.target.value)} data-testid={fields[0]} />
            {tt("time.hours", "hours")}
          </label>
          <label className="flex items-center gap-1.5 text-sm">
            <Input type="number" min="0" step="any" inputMode="numeric" className="w-16 pointer-coarse:h-11" value={minutes} placeholder="0" onChange={(e) => setMinutes(e.target.value)} data-testid={fields[1]} />
            {tt("time.minutes", "minutes")}
          </label>
          <span className="flex flex-wrap gap-1">
            {choices.map((n) => (
              <Button
                key={n}
                type="button"
                variant="outline"
                size="sm"
                className="h-7 rounded-full px-2.5 text-xs font-normal aria-pressed:border-primary aria-pressed:bg-primary/10 pointer-coarse:h-11"
                aria-pressed={right && total === n}
                onClick={() => {
                  setHours(String(Math.floor(n / 60) || ""));
                  setMinutes(String(n % 60 || ""));
                }}
              >
                {duration(n)}
              </Button>
            ))}
          </span>
        </div>
      </div>
      {children}
      <div className="flex flex-wrap items-center gap-1">
        <Button type="submit" size="sm" className="pointer-coarse:h-11" disabled={!right || busy} data-testid={submitId}>
          {submit}
        </Button>
        {buttons}
      </div>
    </form>
  );
}

type Change = (work: () => Promise<unknown>, done?: string) => Promise<boolean>;

interface Props {
  more: More;
  editable: boolean;
  change: Change;
  ids: { ws: string; board: string; card: string };
  sunday: boolean;
  /** Takes the section off a card that doesn't use it. */
  onDismiss: () => void;
}

export function TimeBlock({ more, editable, change, ids, sunday, onDismiss }: Props) {
  const { t, tt } = useText();
  const { estimate_minutes: estimate, spent_minutes: spent, time_entries: entries } = more;
  const empty = !estimate && !spent && !entries.length;
  const [form, setForm] = useState<"estimate" | "log" | null>(null);
  const shown = editable ? (form ?? (empty ? "estimate" : null)) : null;
  const [note, setNote] = useState("");
  const [day, setDay] = useState<string | null>(null);
  const noteId = useId();
  const dayId = useId();
  const logButton = useRef<HTMLButtonElement>(null);
  const saved = useRef(false);
  // What was saved made its form go away: the next step gets the keyboard.
  useEffect(() => {
    if (shown || !saved.current) return;
    saved.current = false;
    logButton.current?.focus({ preventScroll: true });
  }, [shown]);

  const close = () => {
    setNote("");
    setDay(null);
    setForm(null);
    if (empty) onDismiss();
  };
  const left = (estimate ?? 0) - spent;
  const cancel = (
    <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={close} data-testid="card-time-cancel">
      {t("card.cancel")}
    </Button>
  );

  return (
    <div className="grid gap-3">
      {!empty && (
        <div className="grid gap-1.5" data-testid="card-time-box">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
            <p data-testid="card-time-summary">
              <span className="font-medium tabular-nums">
                {estimate ? tt("time.of", "{{spent}} of {{estimate}}", { spent: duration(spent), estimate: duration(estimate) }) : tt("card.timeSpent", "{{spent}} spent", { spent: duration(spent) })}
              </span>
              {estimate ? (
                <span className={left < 0 ? "font-medium text-destructive" : "text-muted-foreground"}>
                  {" · "}
                  {left > 0 ? tt("time.left", "{{time}} left", { time: duration(left) }) : left < 0 ? tt("time.over", "{{time}} over", { time: duration(-left) }) : tt("time.used", "all used")}
                </span>
              ) : null}
            </p>
            {editable && shown !== "estimate" && (
              <Button variant="ghost" size="sm" className="h-7 px-2 text-primary pointer-coarse:h-11" onClick={() => setForm("estimate")} data-testid="card-estimate-edit">
                {estimate ? <PencilIcon aria-hidden="true" /> : <PlusIcon aria-hidden="true" />}
                {estimate ? tt("time.editEstimate", "Edit estimate") : tt("time.addEstimate", "Add estimate")}
              </Button>
            )}
          </div>
          {!!estimate && (
            <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <div className={cn("h-full rounded-full", left < 0 ? "bg-destructive" : "bg-primary")} style={{ width: `${Math.min(100, (spent / estimate) * 100)}%` }} />
            </div>
          )}
        </div>
      )}

      {shown === "estimate" && (
        <>
          {empty && (
            <p className="text-xs text-muted-foreground">{tt("time.intro", "First say how long this card should take. Then log the time you spend on it, part by part, and see how much is left.")}</p>
          )}
          <AmountForm
            key={estimate ?? 0}
            about={tt("time.estimate", "Estimated time")}
            value={estimate}
            most={MOST.estimate}
            choices={[30, 60, 120, 240, 480]}
            submit={tt("time.saveEstimate", "Save estimate")}
            submitId="card-estimate-save"
            fields={["card-estimate", "card-estimate-minutes"]}
            onSubmit={async (n) => {
              const ok = await change(() => v3.setEstimate(ids.ws, ids.board, ids.card, n), tt("card.estimateSaved", "Estimate saved."));
              if (ok) {
                saved.current = true;
                setForm(null);
              }
              return ok;
            }}
            buttons={
              <>
                {empty && (
                  <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={() => setForm("log")} data-testid="card-time-skip">
                    {tt("time.skip", "Skip, just log time")}
                  </Button>
                )}
                {cancel}
                {!!estimate && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="ms-auto text-destructive pointer-coarse:h-11"
                    onClick={async () => {
                      if (!(await change(() => v3.setEstimate(ids.ws, ids.board, ids.card, null), tt("time.estimateRemoved", "Estimate removed.")))) return;
                      setForm(null);
                      if (!entries.length) onDismiss();
                    }}
                    data-testid="card-estimate-remove"
                  >
                    {tt("time.removeEstimate", "Remove estimate")}
                  </Button>
                )}
              </>
            }
          />
        </>
      )}

      {shown === "log" && (
        <AmountForm
          about={tt("time.spent", "Time spent")}
          most={MOST.log}
          choices={[15, 30, 60, 120]}
          submit={tt("time.log", "Log time")}
          submitId="card-time-log"
          fields={["card-time-hours", "card-time-minutes"]}
          onSubmit={async (n) => {
            const ok = await change(() => v3.addTime(ids.ws, ids.board, ids.card, n, note.trim(), day ?? dayOf()), tt("card.timeLogged", "Time logged."));
            if (ok) {
              saved.current = true;
              setNote("");
              setDay(null);
              setForm(null);
            }
            return ok;
          }}
          buttons={cancel}
        >
          <div className="grid gap-3 @[30rem]:grid-cols-[auto_1fr]">
            <div className="grid content-start justify-items-start gap-1 text-xs">
              <label htmlFor={dayId}>{tt("time.day", "Day")}</label>
              <DateField id={dayId} label={tt("time.day", "Day")} value={day ?? dayOf()} sunday={sunday} onSave={(d) => setDay(d)} data-testid="card-time-day" />
            </div>
            <div className="grid min-w-0 content-start gap-1 text-xs">
              <label htmlFor={noteId}>{tt("time.note", "What was done (optional)")}</label>
              <Input id={noteId} value={note} maxLength={200} className="pointer-coarse:h-11" onChange={(e) => setNote(e.target.value)} data-testid="card-time-note" />
            </div>
          </div>
        </AmountForm>
      )}

      {editable && !empty && shown !== "log" && (
        <Button ref={logButton} variant="outline" size="sm" className="justify-self-start pointer-coarse:h-11" onClick={() => setForm("log")} data-testid="card-time-add">
          <PlusIcon aria-hidden="true" />
          {tt("time.log", "Log time")}
        </Button>
      )}

      {entries.length > 0 && (
        <ul className="grid grid-cols-1 divide-y text-sm" aria-label={tt("time.entries", "Logged time")} data-testid="card-time-entries">
          {entries.slice(0, 20).map((e) => (
            <li key={e.id} className="flex min-w-0 items-center gap-3 py-1.5">
              <span className="w-20 shrink-0 font-medium tabular-nums">{duration(e.minutes)}</span>
              <span className="min-w-0 flex-1">
                {e.note && (
                  <span className="block wrap-anywhere" dir="auto">
                    {e.note}
                  </span>
                )}
                <span className="block truncate text-xs text-muted-foreground">
                  {shortDate(dayDate(e.spent_on))} · {e.user_name} <Imported id={e.user_id} name={e.user_name} />
                </span>
              </span>
              {editable && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground pointer-coarse:size-11"
                  aria-label={tt("card.timeRemove", "Remove entry")}
                  title={tt("card.timeRemove", "Remove entry")}
                  onClick={async () => {
                    const last = entries.length === 1 && !estimate;
                    if ((await change(() => v3.deleteTime(ids.ws, ids.board, ids.card, e.id))) && last) onDismiss();
                  }}
                >
                  <Trash2Icon aria-hidden="true" />
                </Button>
              )}
            </li>
          ))}
          {entries.length > 20 && <li className="py-1.5 text-xs text-muted-foreground">{tt("time.older", "{{n}} older entries are counted above.", { n: entries.length - 20 })}</li>}
        </ul>
      )}
    </div>
  );
}
