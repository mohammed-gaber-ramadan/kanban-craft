// The "Add to card" panels: members, labels, dates, checklist and attachment.
// Each is a popover anchored to its button in the card's action bar; the "Add"
// menu opens the same popovers. Changes are saved immediately (except dates and
// new labels, which have a Save button).
import "@/lib/i18n-extra";
import { useId, useMemo, useRef, useState, type FormEvent, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon, Loader2Icon, PencilIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label as FieldLabel } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SelectField } from "@/components/ui/select";
import type { CardDates, Label, Person } from "@/lib/api";
import { fromLocalParts, localParts } from "@/lib/dates";
import { colorblindMode, LABEL_COLORS, labelColor, setColorblindMode } from "@/lib/labels";
import { cn } from "@/lib/utils";

export type PanelKind = "members" | "labels" | "dates" | "checklist" | "attachment";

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

export function MembersPopover({
  open,
  onOpenChange,
  trigger,
  people,
  assigned,
  onToggle,
}: Shell & { people: Person[]; assigned: Set<string>; onToggle: (p: Person, on: boolean) => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const shown = people.filter((p) => `${p.display_name} ${p.email}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={trigger} />
      <PopoverContent title={t("cardx.members")} data-testid="members-popover">
        <Search value={q} onChange={setQ} label={t("cardx.searchMembers")} />
        <p className="text-xs font-medium text-muted-foreground">{t("cardx.boardMembers")}</p>
        <ul className="grid gap-0.5">
          {shown.map((p) => {
            const on = assigned.has(p.id);
            return (
              <li key={p.id}>
                <button
                  type="button"
                  aria-pressed={on}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => onToggle(p, !on)}
                  data-testid="member-option"
                  data-email={p.email}
                >
                  <Avatar name={p.display_name} className="size-7 text-[10px]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{p.display_name}</span>
                    <span className="block truncate text-xs text-muted-foreground" dir="ltr">
                      {p.email}
                    </span>
                  </span>
                  {on && <CheckIcon className="size-4 text-primary" aria-hidden="true" />}
                </button>
              </li>
            );
          })}
          {shown.length === 0 && <li className="px-2 py-1 text-sm text-muted-foreground">{t("cardx.noMatches")}</li>}
        </ul>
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
      className={cn("label-chip inline-flex min-h-8 min-w-12 items-center rounded-md px-2.5 text-sm font-medium", className)}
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

const REMINDERS = [null, 0, 5, 15, 60, 120, 1440, 2880] as const;

export function DatesPopover({
  open,
  onOpenChange,
  trigger,
  dates,
  onSave,
}: Shell & { dates: CardDates; onSave: (d: CardDates) => Promise<boolean> }) {
  const { t } = useTranslation();
  const start0 = localParts(dates.start_at);
  const due0 = localParts(dates.due_at);
  const [hasStart, setHasStart] = useState(!!dates.start_at);
  const [hasDue, setHasDue] = useState(!!dates.due_at);
  const [startDate, setStartDate] = useState(start0.date);
  const [dueDate, setDueDate] = useState(due0.date);
  const [dueTime, setDueTime] = useState(due0.time || "12:00");
  const [reminder, setReminder] = useState(String(dates.reminder_minutes ?? "none"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { start: useId(), due: useId(), time: useId(), reminder: useId() };

  async function submit(e: FormEvent) {
    e.preventDefault();
    const start_at = hasStart ? fromLocalParts(startDate, "00:00") : null;
    const due_at = hasDue ? fromLocalParts(dueDate, dueTime) : null;
    if (start_at && due_at && start_at > due_at) {
      setError(t("errors.start_after_due"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const ok = await onSave({
        start_at,
        due_at,
        due_complete: due_at ? dates.due_complete : false,
        reminder_minutes: due_at && reminder !== "none" ? Number(reminder) : null,
      });
      if (ok) onOpenChange(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={trigger} />
      <PopoverContent title={t("cardx.dates")} data-testid="dates-popover">
        <form className="grid gap-3" onSubmit={submit}>
          <div className="grid gap-1.5">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" className="size-4" checked={hasStart} onChange={(e) => setHasStart(e.target.checked)} />
              {t("dates.start")}
            </label>
            <Input id={ids.start} type="date" aria-label={t("dates.startDate")} value={startDate} disabled={!hasStart} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" className="size-4" checked={hasDue} onChange={(e) => setHasDue(e.target.checked)} data-testid="due-enabled" />
              {t("dates.due")}
            </label>
            <div className="grid grid-cols-[1fr_7rem] gap-2">
              <Input id={ids.due} type="date" aria-label={t("dates.dueDate")} value={dueDate} disabled={!hasDue} onChange={(e) => setDueDate(e.target.value)} data-testid="due-date" />
              <Input id={ids.time} type="time" aria-label={t("dates.dueTime")} value={dueTime} disabled={!hasDue} onChange={(e) => setDueTime(e.target.value)} />
            </div>
          </div>
          <div className="grid gap-1.5">
            <FieldLabel htmlFor={ids.reminder}>{t("dates.reminder")}</FieldLabel>
            <SelectField
              id={ids.reminder}
              value={reminder}
              disabled={!hasDue}
              onValueChange={setReminder}
              options={REMINDERS.map((m) => ({ value: m === null ? "none" : String(m), label: t(`dates.reminders.${m === null ? "none" : m}`) }))}
            />
            <p className="text-xs text-muted-foreground">{t("dates.reminderHint")}</p>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy || (hasDue && !dueDate) || (hasStart && !startDate)} data-testid="dates-save">
              {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {t("card.save")}
            </Button>
            {(dates.due_at || dates.start_at) && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    if (await onSave({ start_at: null, due_at: null, due_complete: false, reminder_minutes: null })) onOpenChange(false);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {t("dates.remove")}
              </Button>
            )}
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------- checklist

export function ChecklistPopover({ open, onOpenChange, trigger, onAdd }: Shell & { onAdd: (title: string) => Promise<boolean> }) {
  const { t } = useTranslation();
  const [title, setTitle] = useState(t("checklist.defaultTitle"));
  const [busy, setBusy] = useState(false);
  const id = useId();
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={trigger} />
      <PopoverContent title={t("cardx.checklist")} data-testid="checklist-popover">
        <form
          className="grid gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              if (await onAdd(title.trim())) {
                setTitle(t("checklist.defaultTitle"));
                onOpenChange(false);
              }
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="grid gap-1.5">
            <FieldLabel htmlFor={id}>{t("checklist.title")}</FieldLabel>
            <Input id={id} autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} data-testid="checklist-title" />
          </div>
          <Button type="submit" size="sm" className="justify-self-start" disabled={busy || !title.trim()} data-testid="checklist-add">
            {t("checklist.add")}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

// --------------------------------------------------------------- attachment

export function AttachmentPopover({
  open,
  onOpenChange,
  trigger,
  onUpload,
  onLink,
  maxMb,
}: Shell & { onUpload: (f: File) => Promise<boolean>; onLink: (url: string, name: string) => Promise<boolean>; maxMb: number }) {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const ids = { url: useId(), name: useId() };
  const validUrl = useMemo(() => /^https?:\/\/\S+$/i.test(url.trim()), [url]);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={trigger} />
      <PopoverContent title={t("cardx.attachment")} data-testid="attachment-popover">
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
                if (await onUpload(f)) onOpenChange(false);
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
                setUrl("");
                setName("");
                onOpenChange(false);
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
          <Button type="submit" size="sm" className="justify-self-start" disabled={busy || !validUrl} data-testid="attachment-link-add">
            {t("attachments.addLink")}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
