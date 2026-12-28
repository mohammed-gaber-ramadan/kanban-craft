// "Convert to card": a checklist item that grew. The item stays in its
// checklist as a link to the new card, so nothing is done twice and the
// checklist's progress stays right.
import "@/lib/i18n-extra";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import type { ChecklistItem, List } from "@/lib/api";
import { formatDateTime } from "@/lib/i18n";
import { useText } from "@/features/v3/text";

export interface NewCard {
  title: string;
  list_id: string;
  keep_assignee: boolean;
  keep_due: boolean;
  keep_done: boolean;
}

export function ItemToCard({ item, lists, listId, onConvert, onCancel }: { item: ChecklistItem; lists: List[]; listId: string; onConvert: (c: NewCard) => Promise<boolean>; onCancel: () => void }) {
  const { t, tt } = useText();
  const [title, setTitle] = useState(item.text);
  const [list, setList] = useState(lists.some((l) => l.id === listId) ? listId : (lists[0]?.id ?? ""));
  const [person, setPerson] = useState(true);
  const [due, setDue] = useState(true);
  const [done, setDone] = useState(item.done);
  const [busy, setBusy] = useState(false);
  const ids = { title: useId(), list: useId() };
  const keep = (checked: boolean, set: (v: boolean) => void, label: string, testId: string) => (
    <label className="flex min-h-7 items-start gap-2 text-sm pointer-coarse:min-h-11 pointer-coarse:items-center">
      <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary pointer-coarse:mt-0" checked={checked} onChange={(e) => set(e.target.checked)} data-testid={testId} />
      <span className="min-w-0 wrap-anywhere">{label}</span>
    </label>
  );
  return (
    <form
      className="grid gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || !title.trim()) return;
        setBusy(true);
        // The form stays busy once it worked: the item is a link by then.
        if (!(await onConvert({ title: title.trim(), list_id: list, keep_assignee: person, keep_due: due, keep_done: done }))) setBusy(false);
      }}
      data-testid="convert-form"
    >
      <div className="grid gap-1.5">
        <label htmlFor={ids.title} className="text-xs font-medium">
          {tt("convert.title", "Card title")}
        </label>
        <Input id={ids.title} autoFocus value={title} maxLength={512} dir="auto" className="pointer-coarse:h-11" onChange={(e) => setTitle(e.target.value)} data-testid="convert-title" />
      </div>
      <div className="grid gap-1.5">
        <label htmlFor={ids.list} className="text-xs font-medium">
          {tt("convert.list", "List")}
        </label>
        <SelectField id={ids.list} className="pointer-coarse:data-[size=default]:h-11" value={list} onValueChange={setList} options={lists.map((l) => ({ value: l.id, label: l.title }))} data-testid="convert-list" />
      </div>
      {(item.assignee_id || item.due_at || item.done) && (
        <div className="grid">
          {item.assignee_id && keep(person, setPerson, tt("convert.person", "Assign {{name}} to the card", { name: item.assignee_name }), "convert-person")}
          {item.due_at &&
            keep(
              due,
              setDue,
              item.reminder_minutes == null
                ? tt("convert.due", "Keep the deadline ({{date}})", { date: formatDateTime(item.due_at) })
                : tt("convert.dueReminder", "Keep the deadline ({{date}}) and its reminder", { date: formatDateTime(item.due_at) }),
              "convert-due",
            )}
          {item.done && keep(done, setDone, tt("convert.done", "The card is already complete"), "convert-done")}
        </div>
      )}
      <p className="text-xs text-muted-foreground">{tt("convert.explain", "The item stays in this checklist as a link to the card. It is ticked when the card is complete.")}</p>
      <div className="flex gap-2">
        <Button type="submit" size="sm" className="pointer-coarse:h-11" disabled={busy || !title.trim() || !list} data-testid="convert-save">
          {tt("convert.create", "Create card")}
        </Button>
        <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={onCancel}>
          {t("card.cancel")}
        </Button>
      </div>
    </form>
  );
}
