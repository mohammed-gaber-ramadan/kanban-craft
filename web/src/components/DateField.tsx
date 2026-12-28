// A date in a form or a table cell: a button that shows it and opens the
// calendar. The calendar is only made the first time it is opened, so a long
// table stays quick.
import "@/lib/i18n-extra";
import { useRef, useState } from "react";
import { CalendarIcon } from "lucide-react";
import { DatePicker, DateTimePicker } from "@/components/DateTimePicker";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { showDay } from "@/lib/calendar";
import { formatLocale } from "@/lib/dates";
import { formatDateTime } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useText } from "@/features/v3/text";

interface Props {
  id?: string;
  /** What the date is, also the calendar's title. */
  label: string;
  /** The value as a plain day, or with `withTime` as an exact moment. */
  value: string | null;
  withTime?: boolean;
  defaultTime?: string;
  onSave: (value: string | null) => Promise<boolean> | void;
  sunday?: boolean;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  "data-testid"?: string;
}

export function DateField({ id, label, value, withTime, defaultTime, onSave, sunday, disabled, placeholder, className, "data-testid": testId }: Props) {
  const { tt, i18n } = useText();
  const [open, setOpen] = useState(false);
  const [used, setUsed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const locale = formatLocale(i18n.language)!;
  const shown = value ? (withTime ? formatDateTime(value) : showDay(value, locale)) : (placeholder ?? tt("card.setDate", "Set date"));
  const picker = { sunday, clearLabel: tt("card.removeDate", "Remove date"), onDone: () => setOpen(false) };
  return (
    <>
      <button
        ref={button}
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn(
          // relative: keeps the hidden label inside the button, so a wide table does not widen the page.
          "relative inline-flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-lg border border-input bg-background px-2 text-start text-sm whitespace-nowrap outline-none hover:bg-muted/60 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-60 pointer-coarse:h-11 dark:bg-input/30",
          !value && "text-muted-foreground",
          className,
        )}
        onClick={() => {
          setUsed(true);
          setOpen(!open);
        }}
        data-value={value ?? ""}
        data-testid={testId}
      >
        <CalendarIcon className="size-4 shrink-0" aria-hidden="true" />
        <span className="sr-only">{`${label}: `}</span>
        <span className="truncate">{shown}</span>
      </button>
      {used && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverContent anchor={button} finalFocus={() => button.current} title={label} data-testid={testId ? `${testId}-popover` : "date-popover"}>
            {withTime ? (
              <DateTimePicker value={value} defaultTime={defaultTime} onSave={async (iso) => (await onSave(iso)) !== false} {...picker} />
            ) : (
              <DatePicker value={value} onSave={onSave} {...picker} />
            )}
          </PopoverContent>
        </Popover>
      )}
    </>
  );
}
