// The editing panels of card properties (members, labels, start and end date)
// and the small forms that add a checklist or an attachment. Changes are saved
// at once, except dates and new labels, which have a Save button.
import "@/lib/i18n-extra";
import { useId, useMemo, useRef, useState, type FormEvent, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon, Loader2Icon, PencilIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { DateTimePicker } from "@/components/DateTimePicker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label as FieldLabel } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SelectField } from "@/components/ui/select";
import type { CardDates, Label, Person } from "@/lib/api";
import { WORKDAY_END } from "@/lib/calendar";
import { colorblindMode, LABEL_COLORS, labelColor, setColorblindMode } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { useText } from "@/features/v3/text";

interface Shell {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactElement;
}

function Search({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="relative">
      <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input autoFocus aria-label={label} placeholder={label} value={value} onChange={(e) => onChange(e.target.value)} className="h-9 ps-8" />
    </div>
  );
}

// ------------------------------------------------------------------ members

/** Everyone who can see the board, searchable; used for the card and for checklist items. */
export function PeoplePicker({ people, selected, onPick }: { people: Person[]; selected: Set<string>; onPick: (p: Person, on: boolean) => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const shown = people.filter((p) => `${p.display_name} ${p.email}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <Search value={q} onChange={setQ} label={t("cardx.searchMembers")} />
      <p className="text-xs font-medium text-muted-foreground">{t("cardx.boardMembers")}</p>
      <ul className="grid grid-cols-1 gap-0.5">
        {shown.map((p) => {
          const on = selected.has(p.id);
          return (
            <li key={p.id}>
              <button
                type="button"
                aria-pressed={on}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onPick(p, !on)}
                data-testid="member-option"
                data-email={p.email}
              >
                <Avatar name={p.display_name} avatar={p.avatar} className="size-7 text-[10px]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{p.display_name}</span>
                  <span className="block truncate text-xs text-muted-foreground" dir="ltr">
                    {p.email}
                  </span>
                </span>
                {on && <CheckIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />}
              </button>
            </li>
          );
        })}
        {shown.length === 0 && <li className="px-2 py-1 text-sm text-muted-foreground">{t("cardx.noMatches")}</li>}
      </ul>
    </>
  );
}

export function MembersPopover({
  open,
  onOpenChange,
  trigger,
  people,
  assigned,
  onToggle,
}: Shell & { people: Person[]; assigned: Set<string>; onToggle: (p: Person, on: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={trigger} />
      <PopoverContent title={t("cardx.members")} data-testid="members-popover">
        <PeoplePicker people={people} selected={assigned} onPick={onToggle} />
      </PopoverContent>
    </Popover>
  );
}

// ------------------------------------------------------------------- labels

export function LabelChip({ label, className }: { label: Label; className?: string }) {
  const { t } = useTranslation();
  const c = labelColor(label.color);
  const colour = t(`labels.color.${c.id}`);
  return (
    <span
      data-label-color={c.id}
      className={cn("label-chip inline-flex min-h-8 max-w-full min-w-12 items-center rounded-md px-2.5 py-0.5 text-sm font-medium wrap-anywhere", className)}
      style={{ background: c.bg, color: c.fg }}
      title={t("labels.tooltip", { color: colour, name: label.name || "—" })}
    >
      {label.name || <span className="sr-only">{colour}</span>}
    </span>
  );
}

export function LabelsPopover({
  open,
  onOpenChange,
  trigger,
  labels,
  selected,
  onToggle,
  onSave,
  onDelete,
}: Shell & {
  labels: Label[];
  selected: Set<string>;
  onToggle: (l: Label, on: boolean) => void;
  onSave: (id: string | null, name: string, color: string) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<{ id: string | null; name: string; color: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [cb, setCb] = useState(colorblindMode);
  const nameId = useId();
  const shown = labels.filter((l) => {
    const needle = q.trim().toLowerCase();
    return !needle || l.name.toLowerCase().includes(needle) || t(`labels.color.${l.color}`).toLowerCase().includes(needle);
  });

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setBusy(true);
    try {
      if (await onSave(editing.id, editing.name.trim(), editing.color)) setEditing(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (!o) setEditing(null);
        onOpenChange(o);
      }}
    >
      <PopoverTrigger render={trigger} />
      <PopoverContent title={editing ? (editing.id ? t("labels.edit") : t("labels.create")) : t("cardx.labels")} data-testid="labels-popover">
        {editing ? (
          <form className="grid gap-3" onSubmit={save}>
            <div className="grid place-items-center rounded-lg bg-muted/50 p-3">
              <LabelChip label={{ id: "preview", name: editing.name, color: editing.color }} className="w-full justify-center" />
            </div>
            <div className="grid gap-1.5">
              <FieldLabel htmlFor={nameId}>{t("labels.name")}</FieldLabel>
              <Input id={nameId} autoFocus maxLength={60} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} data-testid="label-name" />
            </div>
            <fieldset className="grid gap-1.5">
              <legend className="mb-1 text-sm font-medium">{t("labels.colour")}</legend>
              <div role="radiogroup" aria-label={t("labels.colour")} className="grid grid-cols-5 gap-1.5">
                {LABEL_COLORS.map((c) => {
                  const checked = editing.color === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      aria-label={t(`labels.color.${c.id}`)}
                      title={t(`labels.color.${c.id}`)}
                      data-label-color={c.id}
                      className={cn(
                        "label-chip grid h-8 place-items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                        checked && "ring-2 ring-primary ring-offset-2 ring-offset-popover",
                      )}
                      style={{ background: c.bg, color: c.fg }}
                      onClick={() => setEditing({ ...editing, color: c.id })}
                    >
                      {checked && <CheckIcon className="size-4" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <div className="flex items-center gap-2">
              <Button type="submit" size="sm" disabled={busy} data-testid="label-save">
                {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
                {editing.id ? t("card.save") : t("labels.createButton")}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>
                {t("card.cancel")}
              </Button>
              {editing.id && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="ms-auto text-destructive"
                  onClick={async () => {
                    if (editing.id && (await onDelete(editing.id))) setEditing(null);
                  }}
                >
                  <Trash2Icon aria-hidden="true" />
                  {t("labels.delete")}
                </Button>
              )}
            </div>
          </form>
        ) : (
          <>
            <Search value={q} onChange={setQ} label={t("labels.search")} />
            <ul className="grid gap-1" aria-label={t("cardx.labels")}>
              {shown.map((l) => {
                const on = selected.has(l.id);
                return (
                  <li key={l.id} className="flex items-center gap-2">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        className="size-4 accent-[var(--color-primary)]"
                        checked={on}
                        onChange={() => onToggle(l, !on)}
                        aria-label={l.name ? `${l.name} (${t(`labels.color.${l.color}`)})` : t(`labels.color.${l.color}`)}
                        data-testid="label-option"
                      />
                      <LabelChip label={l} className="w-full" />
                    </label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("labels.editNamed", { name: l.name || t(`labels.color.${l.color}`) })}
                      onClick={() => setEditing({ id: l.id, name: l.name, color: l.color })}
                    >
                      <PencilIcon aria-hidden="true" />
                    </Button>
                  </li>
                );
              })}
              {shown.length === 0 && <li className="text-sm text-muted-foreground">{t("labels.none")}</li>}
            </ul>
            <Button type="button" variant="secondary" size="sm" onClick={() => setEditing({ id: null, name: q.trim(), color: "green" })} data-testid="label-create">
              {t("labels.create")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={cb}
              onClick={() => {
                setColorblindMode(!cb);
                setCb(!cb);
              }}
            >
              {cb ? t("labels.colorblindOff") : t("labels.colorblindOn")}
            </Button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

// -------------------------------------------------------------------- dates

const REMINDERS = [null, 0, 5, 15, 60, 120, 1440, 2880, 10080] as const;

/** One of the card's two dates, in the shared calendar. The other date is left as it is. */
export function DatePopover({
  which,
  trigger,
  dates,
  sunday,
  onSave,
}: { which: "start" | "due"; trigger: ReactElement; dates: CardDates; sunday?: boolean; onSave: (d: CardDates) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const { t, tt } = useText();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={trigger} />
      <PopoverContent title={which === "start" ? t("dates.start") : tt("card.endDate", "End date")} data-testid={`${which}-popover`}>
        <DateForm which={which} dates={dates} sunday={sunday} onSave={onSave} onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

interface DateFormProps {
  which: "start" | "due";
  dates: CardDates;
  sunday?: boolean;
  onSave: (d: CardDates) => Promise<boolean>;
  onDone: () => void;
}

function DateForm({ which, dates, sunday, onSave, onDone }: DateFormProps) {
  const { t, tt } = useText();
  const due = which === "due";
  const before = String(dates.reminder_minutes ?? "none");
  const [reminder, setReminder] = useState(before);
  const id = useId();
  const other = due ? dates.start_at : dates.due_at;
  return (
    <DateTimePicker
      value={due ? dates.due_at : dates.start_at}
      wholeDay={!due && !dates.start_has_time}
      defaultTime={due ? WORKDAY_END : "09:00"}
      sunday={sunday}
      clearLabel={tt("card.removeDate", "Remove date")}
      changed={due && reminder !== before}
      check={(iso) => {
        const [start, end] = due ? [other, iso] : [iso, other];
        return start && end && Date.parse(start) > Date.parse(end) ? t("errors.start_after_due") : null;
      }}
      onSave={(iso, hasTime) =>
        onSave(
          due
            ? { ...dates, due_at: iso, due_complete: iso ? dates.due_complete : false, reminder_minutes: iso && reminder !== "none" ? Number(reminder) : null }
            : { ...dates, start_at: iso, start_has_time: hasTime },
        )
      }
      onDone={onDone}
    >
      {due && (
        <div className="grid gap-1.5">
          <FieldLabel htmlFor={id}>{t("dates.reminder")}</FieldLabel>
          <SelectField
            id={id}
            className="pointer-coarse:data-[size=default]:h-11"
            value={reminder}
            onValueChange={setReminder}
            options={REMINDERS.map((m) => ({ value: m === null ? "none" : String(m), label: t(`dates.reminders.${m === null ? "none" : m}`) }))}
          />
          <p className="text-xs text-muted-foreground">{t("dates.reminderHint")}</p>
        </div>
      )}
    </DateTimePicker>
  );
}

// ---------------------------------------------------------------- checklist

export function ChecklistForm({ onAdd, onDone }: { onAdd: (title: string) => Promise<boolean>; onDone: () => void }) {
  const { t } = useTranslation();
  const [title, setTitle] = useState(t("checklist.defaultTitle"));
  const [busy, setBusy] = useState(false);
  const id = useId();
  return (
    <form
      className="grid gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          if (await onAdd(title.trim())) onDone();
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="grid gap-1.5">
        <FieldLabel htmlFor={id}>{t("checklist.title")}</FieldLabel>
        <Input id={id} autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} data-testid="checklist-title" />
      </div>
      <Button type="submit" size="sm" className="justify-self-start pointer-coarse:h-11" disabled={busy || !title.trim()} data-testid="checklist-add">
        {t("checklist.add")}
      </Button>
    </form>
  );
}

// --------------------------------------------------------------- attachment

export function AttachmentForm({
  onUpload,
  onLink,
  onDone,
  maxMb,
}: { onUpload: (f: File) => Promise<boolean>; onLink: (url: string, name: string) => Promise<boolean>; onDone: () => void; maxMb: number }) {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const ids = { url: useId(), name: useId() };
  const validUrl = useMemo(() => /^https?:\/\/\S+$/i.test(url.trim()), [url]);
  return (
    <>
      <div className="grid gap-2">
        <p className="text-sm font-medium">{t("attachments.fromComputer")}</p>
        <input
          ref={fileRef}
          type="file"
          className="sr-only"
          tabIndex={-1}
          data-testid="attachment-file"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            setBusy(true);
            try {
              if (await onUpload(f)) onDone();
            } finally {
              setBusy(false);
            }
          }}
        />
        <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
          {t("attachments.choose")}
        </Button>
        <p className="text-xs text-muted-foreground">{t("attachments.limit", { mb: maxMb })}</p>
      </div>
      <form
        className="grid gap-2 border-t pt-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            if (await onLink(url.trim(), name.trim())) {
              onDone();
            }
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="grid gap-1.5">
          <FieldLabel htmlFor={ids.url}>{t("attachments.link")}</FieldLabel>
          <Input id={ids.url} type="url" dir="ltr" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} data-testid="attachment-url" />
        </div>
        <div className="grid gap-1.5">
          <FieldLabel htmlFor={ids.name}>{t("attachments.linkName")}</FieldLabel>
          <Input id={ids.name} maxLength={255} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button type="submit" size="sm" className="justify-self-start pointer-coarse:h-11" disabled={busy || !validUrl} data-testid="attachment-link-add">
          {t("attachments.addLink")}
        </Button>
      </form>
    </>
  );
}
