// How a card repeats (Repeating tasks extension): the usual choices worked out
// from the card's own date, and a dialog for everything else. The days that
// follow are always shown before anything happens.
import "@/lib/i18n-extra";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import { DateField } from "@/components/DateField";
import type { CardDates } from "@/lib/api";
import { addDays, addMonths, dayDate, dayOf, startDay } from "@/lib/calendar";
import { formatLocale, userZone } from "@/lib/dates";
import { dayOfMonth, isLastSuch, nextDays, nthOf, sameRule, weekdayOf, type RepeatRule, type RepeatUnit } from "@/lib/repeat";
import { cn } from "@/lib/utils";
import { nthDay, ruleText, weekdayName } from "./repeatText";
import { useText } from "./text";

/** Names the day a plain monthly or yearly rule means. */
const spelled = (rule: RepeatRule, from: string): RepeatRule => {
  if (rule.unit === "week" && !rule.weekdays?.length) return { ...rule, weekdays: [weekdayOf(from)] };
  if ((rule.unit === "month" || rule.unit === "year") && !rule.nth && !rule.month_day) return { ...rule, month_day: dayOfMonth(from) };
  return rule;
};

function presets(from: string): [string, RepeatRule][] {
  const weekday = weekdayOf(from);
  const nth = nthOf(from);
  const all: [string, RepeatRule][] = [
    ["day", { unit: "day", every: 1 }],
    ["week", { unit: "week", every: 1, weekdays: [weekday] }],
    ["month", { unit: "month", every: 1, month_day: dayOfMonth(from) }],
  ];
  if (nth <= 4) all.push(["month-nth", { unit: "month", every: 1, nth, weekday }]);
  if (isLastSuch(from)) all.push(["month-last", { unit: "month", every: 1, nth: -1, weekday }]);
  all.push(["year", { unit: "year", every: 1, month_day: dayOfMonth(from) }], ["weekdays", { unit: "week", every: 1, weekdays: [1, 2, 3, 4, 5] }]);
  return all;
}

interface Props {
  rule: RepeatRule | null;
  dates: CardDates | undefined;
  editable: boolean;
  sunday: boolean;
  onSave: (rule: RepeatRule | null) => Promise<boolean>;
  /** Takes the section off a card that doesn't repeat. */
  onDismiss: () => void;
}

export function RepeatBlock({ rule, dates, editable, sunday, onSave, onDismiss }: Props) {
  const { t, tt, i18n } = useText();
  const locale = formatLocale(i18n.language)!;
  const [custom, setCustom] = useState(false);
  const own = dates?.due_at ? dayOf(dates.due_at) : dates?.start_at ? startDay(dates.start_at, dates.start_has_time) : null;
  const from = own ?? dayOf();
  const now = rule && spelled(rule, from);
  const all = presets(from);
  const preset = now && all.find(([, r]) => sameRule(r, now))?.[0];

  return (
    <div className="grid gap-2">
      <p className="text-xs text-muted-foreground">{tt("card.repeatHelp", "When this card is completed, a new one is created with its dates moved on.")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <SelectField
          className="w-72 max-w-full"
          aria-label={tt("card.repeat", "Repeat")}
          disabled={!editable}
          value={!now ? "" : (preset ?? "own")}
          onValueChange={async (v) => {
            if (v === "own") return;
            if (v === "custom") return setCustom(true);
            const next = all.find(([id]) => id === v)?.[1];
            if ((await onSave(next ? { ...next, timezone: userZone() } : null)) && !next) onDismiss();
          }}
          options={[
            { value: "", label: tt("card.repeatNever", "Doesn’t repeat") },
            ...(now && !preset ? [{ value: "own", label: ruleText(now, from, tt, locale) }] : []),
            ...all.map(([value, r]) => ({ value, label: ruleText(r, from, tt, locale) })),
            { value: "custom", label: tt("repeat.custom", "Custom…") },
          ]}
          data-testid="card-repeat-unit"
        />
        {editable && !now && (
          <Button variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={onDismiss} data-testid="card-repeat-cancel">
            {t("card.cancel")}
          </Button>
        )}
        {editable && now && !preset && (
          <Button variant="ghost" size="sm" className="text-primary pointer-coarse:h-11" onClick={() => setCustom(true)} data-testid="card-repeat-edit">
            {tt("repeat.edit", "Edit")}
            <span className="sr-only">: {tt("card.repeat", "Repeat")}</span>
          </Button>
        )}
      </div>
      {now && <NextDays rule={now} from={from} />}
      {now && !own && <p className="text-xs text-muted-foreground">{tt("repeat.noDate", "This card has no date, so the days are counted from the day it is completed.")}</p>}
      {custom && <CustomRepeat rule={now ?? { unit: "week", every: 1, weekdays: [weekdayOf(from)] }} from={from} sunday={sunday} onClose={() => setCustom(false)} onSave={(r) => onSave({ ...r, timezone: userZone() })} />}
    </div>
  );
}

function NextDays({ rule, from }: { rule: RepeatRule; from: string }) {
  const { tt, i18n } = useText();
  const locale = formatLocale(i18n.language)!;
  const year = dayDate(from).getFullYear();
  const next = nextDays(rule, from, 3).map((d) => {
    const date = dayDate(d);
    return date.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", ...(date.getFullYear() === year ? {} : { year: "numeric" }) });
  });
  return (
    <p className="text-sm" data-testid="card-repeat-next">
      {next.length ? (
        <>
          <span className="text-muted-foreground">{tt("repeat.next", "Next:")}</span> {next.join(" · ")}
        </>
      ) : (
        <span className="text-muted-foreground">{tt("repeat.noNext", "No further card: this is the last one.")}</span>
      )}
    </p>
  );
}

function CustomRepeat({ rule, from, sunday, onSave, onClose }: { rule: RepeatRule; from: string; sunday: boolean; onSave: (r: RepeatRule) => Promise<boolean>; onClose: () => void }) {
  const { t, tt, i18n } = useText();
  const locale = formatLocale(i18n.language)!;
  const ids = { every: useId(), month: useId(), ends: useId() };
  const [every, setEvery] = useState(String(rule.every));
  const [unit, setUnit] = useState<RepeatUnit>(rule.unit);
  const [days, setDays] = useState<number[]>(rule.weekdays?.length ? rule.weekdays : [weekdayOf(from)]);
  const [ends, setEnds] = useState<"never" | "until" | "count">(rule.until ? "until" : rule.count ? "count" : "never");
  const [until, setUntil] = useState(rule.until ?? addMonths(from, 3));
  const [count, setCount] = useState(String(rule.count ?? 10));
  const [busy, setBusy] = useState(false);

  // By the day of the month, or by the place of the weekday in it.
  const weekday = weekdayOf(from);
  const monthly: [string, Partial<RepeatRule>][] = [["day", { month_day: rule.unit === "month" && rule.month_day ? rule.month_day : dayOfMonth(from) }]];
  if (nthOf(from) <= 4) monthly.push(["nth", { nth: nthOf(from), weekday }]);
  if (isLastSuch(from)) monthly.push(["last", { nth: -1, weekday }]);
  const saved = rule.nth ? monthly.find(([, m]) => m.nth === rule.nth && m.weekday === rule.weekday)?.[0] : "day";
  if (!saved) monthly.push(["saved", { nth: rule.nth, weekday: rule.weekday }]);
  const [by, setBy] = useState(saved ?? "saved");

  const n = Number(every);
  const cards = Number(count);
  const rightEvery = Number.isInteger(n) && n >= 1 && n <= 365;
  const rightEnd = ends === "never" || (ends === "until" ? until > from : Number.isInteger(cards) && cards >= 1 && cards <= 999);
  const next: RepeatRule = {
    unit,
    every: rightEvery ? n : 1,
    ...(unit === "week" ? { weekdays: [...days].sort((a, b) => a - b) } : {}),
    ...(unit === "month" ? monthly.find(([id]) => id === by)?.[1] : {}),
    ...(unit === "year" ? { month_day: dayOfMonth(from) } : {}),
    ...(ends === "until" ? { until } : ends === "count" && rightEnd ? { count: cards } : {}),
  };
  const right = rightEvery && rightEnd;
  const week = sunday ? [7, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6, 7];
  const many = n !== 1;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md" data-testid="repeat-dialog">
        <form
          className="grid gap-5"
          onSubmit={async (e) => {
            e.preventDefault();
            // Forms of the card around it aren't meant.
            e.stopPropagation();
            if (!right || busy) return;
            setBusy(true);
            if (await onSave(next)) onClose();
            else setBusy(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>{tt("repeat.title", "Custom repeat")}</DialogTitle>
            <DialogDescription>{tt("card.repeatHelp", "When this card is completed, a new one is created with its dates moved on.")}</DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={ids.every}>{tt("repeat.every", "Repeat every")}</label>
            <Input id={ids.every} type="number" min="1" max="365" className="w-18 pointer-coarse:h-11" value={every} aria-invalid={!rightEvery} onChange={(e) => setEvery(e.target.value)} data-testid="repeat-every" />
            <SelectField
              className="w-32"
              aria-label={tt("repeat.unit", "Days, weeks, months or years")}
              value={unit}
              onValueChange={(v) => setUnit(v as RepeatUnit)}
              options={[
                { value: "day", label: many ? tt("repeat.unitDays", "days") : tt("repeat.unitDay", "day") },
                { value: "week", label: many ? tt("repeat.unitWeeks", "weeks") : tt("repeat.unitWeek", "week") },
                { value: "month", label: many ? tt("repeat.unitMonths", "months") : tt("repeat.unitMonth", "month") },
                { value: "year", label: many ? tt("repeat.unitYears", "years") : tt("repeat.unitYear", "year") },
              ]}
              data-testid="repeat-unit"
            />
          </div>

          {unit === "week" && (
            <fieldset className="grid gap-2">
              <legend className="mb-2 font-medium">{tt("repeat.on", "Repeat on")}</legend>
              <div className="flex flex-wrap gap-1.5">
                {week.map((d) => {
                  const on = days.includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={on}
                      aria-label={weekdayName(d, locale)}
                      title={weekdayName(d, locale)}
                      className={cn(
                        "grid size-9 place-items-center rounded-full text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 pointer-coarse:size-11",
                        on ? "bg-primary font-medium text-primary-foreground" : "bg-muted text-foreground hover:bg-muted-foreground/20",
                      )}
                      // One day always stays.
                      onClick={() => setDays(on ? (days.length > 1 ? days.filter((x) => x !== d) : days) : [...days, d])}
                      data-testid={`repeat-day-${d}`}
                    >
                      {weekdayName(d, locale, "narrow")}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}

          {unit === "month" && (
            <div className="grid gap-1.5">
              <label htmlFor={ids.month} className="font-medium">
                {tt("repeat.on", "Repeat on")}
              </label>
              <SelectField
                id={ids.month}
                className="w-64 max-w-full"
                value={by}
                onValueChange={setBy}
                options={monthly.map(([value, m]) => ({ value, label: m.nth ? nthDay(m.nth, m.weekday!, tt, locale) : tt("repeat.dayN", "day {{n}}", { n: m.month_day }) }))}
                data-testid="repeat-month"
              />
              {by === "day" && dayOfMonth(from) > 28 && <p className="text-xs text-muted-foreground">{tt("repeat.short", "In a shorter month, its last day.")}</p>}
            </div>
          )}

          <fieldset className="grid gap-2">
            <legend className="mb-2 font-medium">{tt("repeat.ends", "Ends")}</legend>
            {(["never", "until", "count"] as const).map((k) => (
              <div key={k} className="flex min-h-9 flex-wrap items-center gap-2 pointer-coarse:min-h-11">
                <label className="flex items-center gap-2">
                  <input type="radio" name={ids.ends} className="size-4 accent-primary" checked={ends === k} onChange={() => setEnds(k)} data-testid={`repeat-ends-${k}`} />
                  {k === "never" ? tt("repeat.never", "Never") : k === "until" ? tt("repeat.onDate", "On") : tt("repeat.after", "After")}
                </label>
                {k === "until" && (
                  <DateField
                    label={tt("repeat.lastDay", "Last day")}
                    value={until}
                    sunday={sunday}
                    disabled={ends !== "until"}
                    onSave={(d) => {
                      if (d) setUntil(d);
                    }}
                    data-testid="repeat-until"
                  />
                )}
                {k === "count" && (
                  <label className="flex items-center gap-2">
                    <Input type="number" min="1" max="999" className="w-18 pointer-coarse:h-11" disabled={ends !== "count"} value={count} onChange={(e) => setCount(e.target.value)} data-testid="repeat-count" />
                    {tt("repeat.cards", "cards, this one included")}
                  </label>
                )}
              </div>
            ))}
          </fieldset>

          <div className="grid gap-1 rounded-lg bg-muted/60 p-3" aria-live="polite" data-testid="repeat-summary">
            {right ? (
              <>
                <p className="font-medium">{ruleText(next, from, tt, locale)}</p>
                <NextDays rule={next} from={from} />
              </>
            ) : (
              <p className="text-destructive">
                {!rightEvery
                  ? tt("repeat.wrongEvery", "Enter a whole number from 1 to 365.")
                  : ends === "until"
                    ? tt("repeat.wrongUntil", "Choose a last day after {{date}}.", { date: dayDate(addDays(from, 0)).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" }) })
                    : tt("repeat.wrongCount", "Enter a whole number from 1 to 999.")}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" className="pointer-coarse:h-11" onClick={onClose}>
              {t("card.cancel")}
            </Button>
            <Button type="submit" className="pointer-coarse:h-11" disabled={!right || busy} data-testid="repeat-save">
              {tt("repeat.save", "Save repeat")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
