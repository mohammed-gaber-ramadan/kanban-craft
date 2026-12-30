// Custom fields of a board (v0.3.0): add, edit, reorder and remove field
// definitions, set defaults and whether they show on cards. Removing a field
// that cards use asks first and says how many cards lose a value.
import { HelpLink } from "@/features/help/HelpLink";
import "@/lib/i18n-extra";
import { useId, useState } from "react";
import { toast } from "@/lib/toast";
import { ArrowDownIcon, ArrowUpIcon, PencilIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import { DateField } from "@/components/DateField";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { BoardDetail, CustomField, FieldKind, FieldOption, FieldValue } from "@/lib/api";
import { v3 } from "@/lib/api-v3";
import { LABEL_COLORS } from "@/lib/labels";
import { errorMessage } from "@/app/errors";
import { inFieldOrder, optionColors } from "./fieldFormat";
import { useText } from "./text";

const KINDS: FieldKind[] = ["text", "long_text", "number", "date", "checkbox", "dropdown", "link"];
const COLORS = LABEL_COLORS.filter((c) => !c.id.endsWith("-light")).map((c) => c.id);

interface Props {
  workspaceId: string;
  board: BoardDetail;
  canEdit: boolean;
  onChanged: () => void;
  onClose: () => void;
}

interface Draft {
  id?: string;
  name: string;
  kind: FieldKind;
  options: FieldOption[];
  default_value: FieldValue | null;
  show_on_card: boolean;
}

const blankDraft = (): Draft => ({ name: "", kind: "text", options: [], default_value: null, show_on_card: true });

export default function FieldsSheet({ workspaceId, board, canEdit, onChanged, onClose }: Props) {
  const { t, tt } = useText();
  const kindId = useId();
  const rtl = document.documentElement.dir === "rtl";
  const fields = inFieldOrder(board.fields);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<CustomField | null>(null);
  /** The option just added: its name takes the focus. */
  const [added, setAdded] = useState("");
  const colorName = (c: string) => {
    const name = t(`labels.color.${c}`);
    return name.charAt(0).toLocaleUpperCase() + name.slice(1);
  };
  const kindName = (k: FieldKind) =>
    tt(`fields.kind.${k}`, { text: "Text", long_text: "Long text", number: "Number", date: "Date", checkbox: "Checkbox", dropdown: "Dropdown", link: "Link" }[k]);

  async function act(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await work();
      toast.success(done);
      onChanged();
      return true;
    } catch (err) {
      toast.error(errorMessage(t, err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!draft) return;
    const body = {
      name: draft.name,
      kind: draft.kind,
      options: draft.kind === "dropdown" ? draft.options : undefined,
      default_value: draft.default_value === "" ? null : draft.default_value,
      show_on_card: draft.show_on_card,
    };
    const ok = await act(
      () => (draft.id ? v3.updateField(workspaceId, board.id, draft.id, { ...body, kind: undefined }) : v3.createField(workspaceId, board.id, body)),
      draft.id ? tt("fields.saved", "Field saved.") : tt("fields.created", "Field added."),
    );
    if (ok) setDraft(null);
  }

  async function move(i: number, by: number) {
    const ids = fields.map((f) => f.id);
    const [x] = ids.splice(i, 1);
    ids.splice(i + by, 0, x!);
    await act(() => v3.reorderFields(workspaceId, board.id, ids), tt("fields.reordered", "Order saved."));
  }

  async function remove(f: CustomField, confirmed: boolean) {
    if (f.value_count > 0 && !confirmed) {
      setConfirm(f);
      return;
    }
    setConfirm(null);
    await act(() => v3.deleteField(workspaceId, board.id, f.id, confirmed), tt("fields.removed", "Field removed."));
  }

  const edit = (f: CustomField) =>
    setDraft({ id: f.id, name: f.name, kind: f.kind, options: f.options, default_value: f.default_value, show_on_card: f.show_on_card });

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side={rtl ? "left" : "right"}
        className="w-full gap-0 overflow-y-auto data-[side=left]:w-full data-[side=right]:w-full sm:max-w-lg data-[side=left]:sm:max-w-lg data-[side=right]:sm:max-w-lg"
        data-testid="fields-sheet"
      >
        <SheetHeader className="border-b">
          <SheetTitle>{tt("fields.title", "Custom fields")}</SheetTitle>
          <SheetDescription>{tt("fields.intro", "Extra details every card on this board can have. They appear in card details, the table, filters and sorting.")}</SheetDescription>
          <HelpLink to="people-labels-fields?at=custom-fields" about={tt("fields.title", "Custom fields")} className="-ms-2.5 w-fit" />
        </SheetHeader>
        <div className="grid gap-4 p-4">
          {fields.length === 0 && !draft && <p className="text-sm text-muted-foreground">{tt("fields.empty", "No custom fields yet.")}</p>}
          <ul className="grid gap-2" data-testid="field-list">
            {fields.map((f, i) => (
              <li key={f.id} className="flex items-center gap-2 rounded-lg border p-2" data-testid="field-row" data-field-name={f.name}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium" dir="auto">
                    {f.name}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {kindName(f.kind)}
                    {f.show_on_card ? ` · ${tt("fields.onCards", "shown on cards")}` : ""}
                    {` · ${tt("fields.used", "{{n}} card(s)", { n: f.value_count })}`}
                  </span>
                </span>
                {canEdit && (
                  <>
                    <Button variant="ghost" size="icon-sm" disabled={busy || i === 0} onClick={() => void move(i, -1)} aria-label={tt("fields.up", "Move {{name}} up", { name: f.name })}>
                      <ArrowUpIcon aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={busy || i === fields.length - 1}
                      onClick={() => void move(i, 1)}
                      aria-label={tt("fields.down", "Move {{name}} down", { name: f.name })}
                    >
                      <ArrowDownIcon aria-hidden="true" />
                    </Button>
                    <Button variant="ghost" size="icon-sm" onClick={() => edit(f)} aria-label={tt("fields.edit", "Edit {{name}}", { name: f.name })} data-testid="field-edit">
                      <PencilIcon aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={busy}
                      onClick={() => void remove(f, false)}
                      aria-label={tt("fields.remove", "Remove {{name}}", { name: f.name })}
                      data-testid="field-remove"
                    >
                      <Trash2Icon aria-hidden="true" />
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
          {confirm && (
            <div role="alertdialog" aria-labelledby="field-confirm" className="grid gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3" data-testid="field-confirm">
              <p id="field-confirm" className="text-sm">
                {tt("fields.confirm", "“{{name}}” has a value on {{n}} card(s). Removing it deletes those values. This can’t be undone.", {
                  name: confirm.name,
                  n: confirm.value_count,
                })}
              </p>
              <div className="flex gap-2">
                <Button variant="destructive" size="sm" onClick={() => void remove(confirm, true)} data-testid="field-confirm-remove">
                  {tt("fields.confirmRemove", "Remove field and values")}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirm(null)}>
                  {tt("common.cancel", "Cancel")}
                </Button>
              </div>
            </div>
          )}
          {canEdit && !draft && (
            <Button variant="outline" onClick={() => setDraft(blankDraft())} data-testid="field-add">
              <PlusIcon aria-hidden="true" />
              {tt("fields.add", "Add a field")}
            </Button>
          )}
          {draft && (
            <form
              className="grid gap-3 rounded-lg border p-3"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
              data-testid="field-form"
            >
              <label className="grid gap-1 text-sm">
                <span className="font-medium">{tt("fields.name", "Name")}</span>
                <Input value={draft.name} maxLength={60} required onChange={(e) => setDraft({ ...draft, name: e.target.value })} data-testid="field-name" autoFocus />
              </label>
              <div className="grid gap-1 text-sm">
                <label htmlFor={kindId} className="font-medium">
                  {tt("fields.kindLabel", "Type")}
                </label>
                <SelectField
                  id={kindId}
                  size="sm"
                  value={draft.kind}
                  disabled={!!draft.id}
                  onValueChange={(v) => setDraft({ ...draft, kind: v as FieldKind, default_value: null })}
                  options={KINDS.map((k) => ({ value: k, label: kindName(k) }))}
                  data-testid="field-kind"
                />
              </div>
              {draft.kind === "dropdown" && (
                <fieldset className="grid gap-2">
                  <legend className="mb-1 text-sm font-medium">{tt("fields.options", "Options")}</legend>
                  {draft.options.map((o, i) => (
                    <div key={o.id} className="flex items-center gap-2">
                      <Input
                        className="min-w-0 flex-1"
                        aria-label={tt("fields.optionLabel", "Option {{n}}", { n: i + 1 })}
                        placeholder={tt("fields.optionName", "Name of option {{n}}", { n: i + 1 })}
                        value={o.label}
                        maxLength={40}
                        dir="auto"
                        autoFocus={o.id === added}
                        onChange={(e) => setDraft({ ...draft, options: draft.options.map((x) => (x.id === o.id ? { ...x, label: e.target.value } : x)) })}
                        data-testid="field-option"
                      />
                      <SelectField
                        size="sm"
                        className="w-32 shrink-0"
                        aria-label={tt("fields.optionColor", "Colour of option {{n}}", { n: i + 1 })}
                        value={o.color}
                        onValueChange={(v) => setDraft({ ...draft, options: draft.options.map((x) => (x.id === o.id ? { ...x, color: v } : x)) })}
                        options={COLORS.map((c) => ({ value: c, label: colorName(c), dot: optionColors(c).background }))}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={tt("fields.optionRemove", "Remove option {{n}}", { n: i + 1 })}
                        onClick={() => setDraft({ ...draft, options: draft.options.filter((x) => x.id !== o.id) })}
                      >
                        <XIcon aria-hidden="true" />
                      </Button>
                    </div>
                  ))}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    // Its text lines up with the names above it.
                    className="-ms-2.5 justify-self-start"
                    onClick={() => {
                      const id = `o${Date.now().toString(36)}`;
                      setAdded(id);
                      setDraft({ ...draft, options: [...draft.options, { id, label: "", color: COLORS[draft.options.length % COLORS.length]! }] });
                    }}
                    data-testid="field-option-add"
                  >
                    <PlusIcon aria-hidden="true" />
                    {tt("fields.optionAdd", "Add an option")}
                  </Button>
                </fieldset>
              )}
              <div className="grid gap-1 text-sm">
                <span className="font-medium">{tt("fields.default", "Default for new cards")}</span>
                <DefaultInput draft={draft} onChange={(v) => setDraft({ ...draft, default_value: v })} />
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={draft.show_on_card} onChange={(e) => setDraft({ ...draft, show_on_card: e.target.checked })} data-testid="field-show" />
                {tt("fields.showOnCard", "Show on cards on the board")}
              </label>
              <div className="flex gap-2">
                <Button type="submit" disabled={busy || !draft.name.trim()} data-testid="field-save">
                  {draft.id ? tt("fields.save", "Save field") : tt("fields.create", "Add field")}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
                  {tt("common.cancel", "Cancel")}
                </Button>
              </div>
            </form>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function DefaultInput({ draft, onChange }: { draft: Draft; onChange: (v: FieldValue | null) => void }) {
  const { tt } = useText();
  const v = draft.default_value;
  const label = tt("fields.default", "Default for new cards");
  switch (draft.kind) {
    case "checkbox":
      return (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={v === true} onChange={(e) => onChange(e.target.checked ? true : null)} />
          {tt("fields.defaultTicked", "Ticked")}
        </label>
      );
    case "dropdown":
      return (
        <SelectField
          size="sm"
          aria-label={label}
          value={typeof v === "string" ? v : ""}
          onValueChange={(x) => onChange(x || null)}
          options={[{ value: "", label: tt("fields.noDefault", "No default") }, ...draft.options.filter((o) => o.label.trim()).map((o) => ({ value: o.id, label: o.label, dot: optionColors(o.color).background }))]}
        />
      );
    case "long_text":
      return <textarea aria-label={label} className="min-h-16 rounded-md border border-input bg-background p-2 text-sm" value={typeof v === "string" ? v : ""} onChange={(e) => onChange(e.target.value || null)} />;
    case "date":
      return <DateField label={label} value={typeof v === "string" ? v : null} onSave={onChange} placeholder={tt("fields.noDefault", "No default")} />;
    default:
      return (
        <Input
          aria-label={label}
          type={draft.kind === "number" ? "number" : draft.kind === "link" ? "url" : "text"}
          value={v === null || v === undefined ? "" : String(v)}
          onChange={(e) => onChange(e.target.value === "" ? null : draft.kind === "number" ? Number(e.target.value) : e.target.value)}
        />
      );
  }
}
