// Hours and minutes as two small fields (and AM/PM where people write that).
// Type them, type or paste a whole time such as "16:45" into the hours, or use
// the arrow keys. Works with "HH:MM" on a 24-hour clock; "" means no time.
import "@/lib/i18n-extra";
import { useRef, useState, type KeyboardEvent } from "react";
import { clock, parseTime, uses12h } from "@/lib/calendar";
import { formatLocale } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { useText } from "@/features/v3/text";

interface Props {
  /** What the time is of, for screen readers. */
  label: string;
  value: string;
  onChange: (time: string) => void;
  invalid?: boolean;
  describedBy?: string;
  className?: string;
  "data-testid"?: string;
}

interface Draft {
  part: "hour" | "minute";
  text: string;
}

const wrap = (n: number, size: number) => ((n % size) + size) % size;

export function TimeField({ label, value, onChange, invalid, describedBy, className, "data-testid": testId }: Props) {
  const { tt, i18n } = useText();
  const half = uses12h(formatLocale(i18n.language)!);
  const minuteField = useRef<HTMLInputElement>(null);
  /** What is being typed, until the field is left. */
  const [draft, showDraft] = useState<Draft | null>(null);
  // Read when a field is left, which can happen before the next render.
  const typing = useRef<Draft | null>(null);
  const setDraft = (d: Draft | null) => {
    typing.current = d;
    showDraft(d);
  };
  const [emptyPm, setEmptyPm] = useState(false);
  const set = value !== "";
  const hour = set ? Number(value.slice(0, 2)) : 0;
  const minute = set ? Number(value.slice(3, 5)) : 0;
  const pm = set ? hour >= 12 : emptyPm;
  const hourText = !set ? "" : half ? String(wrap(hour - 1, 12) + 1) : value.slice(0, 2);

  function typeHour(text: string) {
    const trimmed = text.trim();
    const whole = /\D/.test(trimmed) || trimmed.length > 2 ? parseTime(trimmed) : null;
    if (whole) {
      setDraft(null);
      return onChange(whole);
    }
    let digits = trimmed.replace(/\D/g, "").slice(0, 2);
    if (Number(digits) > 23) digits = digits.slice(-1);
    setDraft({ part: "hour", text: digits });
    if (!digits) return;
    const n = Number(digits);
    // On a 12-hour clock 1 to 12 keep AM or PM; 0 and 13 to 23 say it themselves.
    onChange(clock(half && n >= 1 && n <= 12 ? (n % 12) + (pm ? 12 : 0) : n, minute));
    // On to the minutes once no other digit can follow.
    if (digits.length === 2 || n > 2) minuteField.current?.focus();
  }

  function typeMinute(text: string) {
    let digits = text.replace(/\D/g, "").slice(0, 2);
    if (Number(digits) > 59) digits = digits.slice(-1);
    setDraft({ part: "minute", text: digits });
    if (digits) onChange(clock(set ? hour : pm ? 12 : 9, Number(digits)));
  }

  function onKey(e: KeyboardEvent, part: "hour" | "minute") {
    const by = { ArrowUp: 1, ArrowDown: -1, PageUp: part === "hour" ? 3 : 15, PageDown: part === "hour" ? -3 : -15 }[e.key];
    if (!by) return;
    e.preventDefault();
    setDraft(null);
    if (!set) return onChange(pm ? "12:00" : "09:00");
    onChange(part === "hour" ? clock(wrap(hour + by, 24), minute) : clock(hour, wrap(minute + by, 60)));
  }

  /** Emptied and left: no time any more. */
  function leave() {
    if (typing.current?.text === "" && set) onChange("");
    setDraft(null);
  }

  const field = "h-full w-9 bg-transparent text-center text-base tabular-nums outline-none focus:bg-primary/15 md:text-sm pointer-coarse:w-11";
  const common = {
    type: "text",
    inputMode: "numeric",
    autoComplete: "off",
    role: "spinbutton",
    "aria-invalid": invalid || undefined,
    "aria-describedby": describedBy,
  } as const;
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "inline-flex h-9 w-fit items-center overflow-hidden rounded-lg border border-input bg-background transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 pointer-coarse:h-11 dark:bg-input/30",
        invalid && "border-destructive ring-3 ring-destructive/20",
        className,
      )}
      data-value={value}
    >
      <input
        {...common}
        aria-label={tt("time.hour", "Hour")}
        aria-valuemin={half ? 1 : 0}
        aria-valuemax={half ? 12 : 23}
        aria-valuenow={set ? Number(hourText) : undefined}
        aria-valuetext={set ? (half ? `${hourText} ${pm ? "PM" : "AM"}` : hourText) : tt("time.none", "No time")}
        className={field}
        placeholder="––"
        value={draft?.part === "hour" ? draft.text : hourText}
        onFocus={(e) => e.target.select()}
        onChange={(e) => typeHour(e.target.value)}
        onKeyDown={(e) => onKey(e, "hour")}
        onBlur={leave}
        data-testid={testId}
      />
      <span aria-hidden="true">:</span>
      <input
        {...common}
        ref={minuteField}
        aria-label={tt("time.minute", "Minute")}
        aria-valuemin={0}
        aria-valuemax={59}
        aria-valuenow={set ? minute : undefined}
        aria-valuetext={set ? value.slice(3, 5) : tt("time.none", "No time")}
        className={field}
        placeholder="––"
        value={draft?.part === "minute" ? draft.text : set ? value.slice(3, 5) : ""}
        onFocus={(e) => e.target.select()}
        onChange={(e) => typeMinute(e.target.value)}
        onKeyDown={(e) => onKey(e, "minute")}
        onBlur={leave}
        data-testid={testId && `${testId}-minute`}
      />
      {half &&
        ["AM", "PM"].map((name, i) => (
          <button
            key={name}
            type="button"
            aria-pressed={pm === (i === 1)}
            className={cn(
              "h-full border-s px-2 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-w-11",
              pm === (i === 1) ? "bg-primary/15 text-foreground" : "text-muted-foreground hover:bg-muted",
            )}
            onClick={() => (set ? onChange(clock((hour % 12) + 12 * i, minute)) : setEmptyPm(i === 1))}
            data-testid={testId && `${testId}-${name.toLowerCase()}`}
          >
            {name}
          </button>
        ))}
    </div>
  );
}
