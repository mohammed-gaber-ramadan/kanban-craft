// The one calendar and time picker of Kanban Craft (ADR-0028). Type the day and
// the time, or choose the day in the month (arrow keys, Home/End, Page Up/Down,
// with Shift for years) and its month and year from the lists above it.
//
// `DateTimePicker` works with exact moments: shown and typed in the time zone of
// the person's profile, or else of this device. It is named, and moments are
// stored as UTC, so nobody sees them shifted.
// `DatePicker` works with plain days ("2030-06-15") that have no time zone.
import "@/lib/i18n-extra";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import { TimeField } from "@/components/TimeField";
import { addDays, addMonths, dayDate, dayOf, localInstant, monthDays, monthNames, parseDay, showDay, startDay, VALID_DAY } from "@/lib/calendar";
import { formatLocale, fromLocalParts, localParts, userZone, zoneChosen } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { useText } from "@/features/v3/text";

interface Common {
  onDone: () => void;
  /** Weeks start on Sunday instead of Monday. */
  sunday?: boolean;
  /** The words on the button that takes the date away. */
  clearLabel: string;
  /** More settings of the same date, such as its reminder. */
  children?: ReactNode;
  /** Those settings were changed: saving matters even with the same date. */
  changed?: boolean;
}

interface MomentProps extends Common {
  value: string | null;
  /** The value stands for a day: it has no time yet, and may stay without one. */
  wholeDay?: boolean;
  defaultTime?: string;
  /** Why this moment can't be chosen, or null. */
  check?: (iso: string) => string | null;
  /** Saves an exact moment, or null to clear. False keeps the choice on screen. */
  onSave: (iso: string | null, hasTime: boolean) => Promise<boolean>;
}

export function DateTimePicker({ value, wholeDay = false, defaultTime = "12:00", check, onSave, ...rest }: MomentProps) {
  const { tt } = useText();
  const start = useMemo(() => {
    const parts = localParts(value);
    return value && wholeDay ? { ...parts, date: startDay(value) } : parts;
  }, [value, wholeDay]);
  const time = value ? (wholeDay ? "" : start.time) : defaultTime;
  return (
    <Picker
      {...rest}
      withTime
      had={!!value}
      startDay={start.date}
      startTime={time}
      timeOptional={!!value && wholeDay}
      onClear={() => onSave(null, false)}
      onChoose={async (day, at) => {
        // Untouched: keep the stored moment to the second, whatever the clocks do.
        const iso = value && day === start.date && at === time ? value : at ? localInstant(day, at) : fromLocalParts(day, "00:00");
        if (!iso) return tt("card.noSuchTime", "The clocks change that day, so this time doesn’t exist. Choose another one.");
        return check?.(iso) ?? onSave(iso, at !== "");
      }}
    />
  );
}

interface DayProps extends Common {
  value: string | null;
  onSave: (day: string | null) => Promise<boolean> | void;
}

export function DatePicker({ value, onSave, ...rest }: DayProps) {
  const save = async (day: string | null) => (await onSave(day)) !== false;
  return <Picker {...rest} had={!!value} startDay={value ?? ""} startTime="" onClear={() => save(null)} onChoose={save} />;
}

interface PickerProps extends Common {
  withTime?: boolean;
  timeOptional?: boolean;
  had: boolean;
  startDay: string;
  startTime: string;
  onClear: () => Promise<boolean>;
  /** Whether it was saved, or what is wrong with the choice. */
  onChoose: (day: string, time: string) => Promise<boolean | string>;
}

function Picker({ withTime = false, timeOptional = false, had, startDay, startTime, onClear, onChoose, onDone, sunday = false, clearLabel, children, changed }: PickerProps) {
  const { t, tt, i18n } = useText();
  const locale = formatLocale(i18n.language)!;
  const today = dayOf();
  const [date, setDate] = useState(startDay);
  const [text, setText] = useState(startDay && showDay(startDay, locale));
  const [time, setTime] = useState(startTime);
  /** The day that has the keyboard; its month is the one shown. */
  const [cursor, setCursor] = useState(VALID_DAY.test(startDay) ? startDay : today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ on: "date" | "time"; text: string } | null>(null);
  const grid = useRef<HTMLTableElement>(null);
  // The day has the keyboard when the picker opens (so a phone's own keys stay down).
  const move = useRef(true);
  const ids = useId();

  useEffect(() => {
    if (!move.current) return;
    move.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-day="${cursor}"]`)?.focus({ preventScroll: true });
  }, [cursor]);

  const days = monthDays(cursor, sunday);
  const month = cursor.slice(0, 7);
  const year = Number(cursor.slice(0, 4));
  const names = useMemo(() => monthNames(locale), [locale]);
  const format = useMemo(() => {
    const f = (o: Intl.DateTimeFormatOptions) => {
      const x = new Intl.DateTimeFormat(locale, o);
      return (day: string) => x.format(dayDate(day));
    };
    return { month: f({ month: "long", year: "numeric" }), weekday: f({ weekday: "short" }), weekdayLong: f({ weekday: "long" }), full: f({ dateStyle: "full" }) };
  }, [locale]);
  const zone = userZone();
  const unreadable = tt("date.unreadable", "This isn’t a date. Type it like {{example}}.", { example: showDay(today, locale) });

  function choose(day: string) {
    setDate(day);
    setText(showDay(day, locale));
    setCursor(day);
    setError(null);
  }

  function type(typed: string) {
    const day = parseDay(typed, locale);
    setText(typed);
    setDate(day ?? "");
    setError(null);
    if (day) setCursor(day);
  }

  function onKey(e: KeyboardEvent) {
    const forward = document.documentElement.dir === "rtl" ? -1 : 1;
    const column = days.indexOf(cursor) % 7;
    const steps: Record<string, () => string> = {
      ArrowLeft: () => addDays(cursor, -forward),
      ArrowRight: () => addDays(cursor, forward),
      ArrowUp: () => addDays(cursor, -7),
      ArrowDown: () => addDays(cursor, 7),
      Home: () => addDays(cursor, -column),
      End: () => addDays(cursor, 6 - column),
      PageUp: () => addMonths(cursor, e.shiftKey ? -12 : -1),
      PageDown: () => addMonths(cursor, e.shiftKey ? 12 : 1),
    };
    const to = steps[e.key]?.();
    if (!to || !VALID_DAY.test(to)) return;
    e.preventDefault();
    move.current = true;
    setCursor(to);
  }

  async function run(work: () => Promise<boolean | string>) {
    setBusy(true);
    setError(null);
    try {
      const result = await work();
      if (result === true) onDone();
      else if (result) setError({ on: withTime ? "time" : "date", text: result });
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    // The picker may be inside another form, on the screen or in the code.
    e.stopPropagation();
    if (!date) return setError({ on: "date", text: text.trim() ? unreadable : tt("date.missing", "Choose a day first.") });
    if (withTime && !time && !timeOptional) return setError({ on: "time", text: tt("date.noTime", "Choose a time too.") });
    if (had && !changed && date === startDay && time === startTime) return onDone();
    void run(() => onChoose(date, time));
  }

  const step = (n: number) => {
    const to = addMonths(cursor, n);
    if (VALID_DAY.test(to)) setCursor(to);
  };
  const firstYear = Math.max(1970, year - 10);
  const years = Array.from({ length: 21 }, (_, i) => String(firstYear + i));
  const describe = error ? `${ids}-error` : withTime ? `${ids}-zone` : undefined;
  const caption = "w-10 shrink-0 text-sm text-muted-foreground";
  const arrow = "pointer-coarse:size-11";

  return (
    <form className="grid grid-cols-1 gap-3" onSubmit={submit} noValidate data-testid="date-picker">
      <div className="grid gap-2">
        <div className="flex items-center gap-2">
          <label htmlFor={`${ids}-date`} className={caption}>
            {tt("card.pickDate", "Date")}
          </label>
          <Input
            id={`${ids}-date`}
            type="text"
            autoComplete="off"
            spellCheck={false}
            className="h-9 min-w-0 flex-1 bg-background pointer-coarse:h-11"
            placeholder={showDay(today, locale)}
            value={text}
            aria-invalid={error?.on === "date" || undefined}
            aria-describedby={describe}
            onChange={(e) => type(e.target.value)}
            onBlur={() => (date ? setText(showDay(date, locale)) : text.trim() && setError({ on: "date", text: unreadable }))}
            data-value={date}
            data-testid="picker-date"
          />
          <Button
            type="button"
            variant="outline"
            className="h-9 pointer-coarse:h-11"
            onClick={() => {
              choose(today);
            }}
            data-testid="picker-today"
          >
            {tt("date.today", "Today")}
          </Button>
        </div>
        {withTime && (
          <div className="flex items-center gap-2">
            <span className={caption} aria-hidden="true">
              {tt("card.pickTime", "Time")}
            </span>
            <TimeField
              label={tt("card.pickTime", "Time")}
              value={time}
              invalid={error?.on === "time"}
              describedBy={describe}
              onChange={(v) => {
                setTime(v);
                setError(null);
              }}
              data-testid="picker-time"
            />
            {timeOptional && !time && <span className="text-xs text-muted-foreground">{tt("date.wholeDay", "No time yet")}</span>}
          </div>
        )}
      </div>
      <div>
        <div className="mb-1 flex items-center gap-1">
          <Button type="button" variant="ghost" size="icon" className={arrow} aria-label={tt("card.prevMonth", "Previous month")} onClick={() => step(-1)}>
            <ChevronLeftIcon className="rtl:rotate-180" aria-hidden="true" />
          </Button>
          <SelectField
            size="sm"
            className="min-w-0 flex-1 pointer-coarse:data-[size=sm]:h-11"
            aria-label={tt("date.month", "Month")}
            value={cursor.slice(5, 7)}
            options={names.map((n, i) => ({ value: String(i + 1).padStart(2, "0"), label: n }))}
            onValueChange={(m) => step(Number(m) - Number(cursor.slice(5, 7)))}
            data-testid="picker-month"
          />
          <SelectField
            size="sm"
            className="w-20 shrink-0 pointer-coarse:data-[size=sm]:h-11"
            aria-label={tt("date.year", "Year")}
            value={String(year)}
            options={years.map((y) => ({ value: y, label: y }))}
            onValueChange={(y) => step((Number(y) - year) * 12)}
            data-testid="picker-year"
          />
          <Button type="button" variant="ghost" size="icon" className={arrow} aria-label={tt("card.nextMonth", "Next month")} onClick={() => step(1)}>
            <ChevronRightIcon className="rtl:rotate-180" aria-hidden="true" />
          </Button>
        </div>
        <span id={`${ids}-month`} className="sr-only" aria-live="polite">
          {format.month(cursor)}
        </span>
        <table ref={grid} role="grid" aria-labelledby={`${ids}-month`} className="w-full table-fixed border-collapse" onKeyDown={onKey}>
          <thead>
            <tr>
              {days.slice(0, 7).map((d) => (
                <th key={d} scope="col" className="relative pb-1 text-xs font-normal text-muted-foreground">
                  <span aria-hidden="true">{format.weekday(d)}</span>
                  <span className="sr-only">{format.weekdayLong(d)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[0, 1, 2, 3, 4, 5].map((w) => (
              <tr key={w}>
                {days.slice(w * 7, w * 7 + 7).map((d) => (
                  <td key={d} aria-selected={d === date} className="p-0 text-center">
                    <button
                      type="button"
                      data-day={d}
                      tabIndex={d === cursor ? 0 : -1}
                      aria-label={format.full(d)}
                      aria-current={d === today ? "date" : undefined}
                      onClick={() => choose(d)}
                      className={cn(
                        "inline-grid h-9 w-full max-w-9 place-items-center rounded-md text-sm tabular-nums outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-10 pointer-coarse:max-w-10",
                        !d.startsWith(month) && "text-muted-foreground",
                        d === today && "font-bold underline underline-offset-4",
                        d === date && "bg-primary text-primary-foreground hover:bg-primary/85",
                      )}
                    >
                      {Number(d.slice(8))}
                    </button>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {children}
      {withTime && (
        <p id={`${ids}-zone`} className="text-xs text-muted-foreground">
          {zoneChosen() ? tt("card.zoneChosen", "Times are in the time zone of your profile: {{zone}}.", { zone }) : tt("card.zone", "Times are in this device’s time zone: {{zone}}.", { zone })}
        </p>
      )}
      {error && (
        <p id={`${ids}-error`} role="alert" className="text-sm text-destructive">
          {error.text}
        </p>
      )}
      {/* Stays in view when a low window makes the panel scroll. */}
      <div className="sticky -bottom-3 z-10 -mt-2 -mb-3 flex flex-wrap gap-2 bg-popover pt-2 pb-3">
        <Button type="submit" size="sm" className="pointer-coarse:h-11" disabled={busy} data-testid="picker-save">
          {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
          {t("card.save")}
        </Button>
        <Button type="button" variant="outline" size="sm" className="pointer-coarse:h-11" onClick={onDone} data-testid="picker-cancel">
          {t("card.cancel")}
        </Button>
        {had && (
          <Button type="button" variant="ghost" size="sm" className="ms-auto text-destructive pointer-coarse:h-11" disabled={busy} onClick={() => void run(onClear)} data-testid="picker-clear">
            {clearLabel}
          </Button>
        )}
      </div>
    </form>
  );
}
