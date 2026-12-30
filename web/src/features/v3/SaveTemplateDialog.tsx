// "Save as template" for a whole board (v0.6.0): a name, who sees it, and how
// much of the board goes in. People, dates and attachments only go in when they
// are ticked, and only "Customize" shows the ticks.
import { HelpLink } from "@/features/help/HelpLink";
import "@/lib/i18n-extra";
import { useId, useState, type FormEvent, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { errorMessage } from "@/app/errors";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, type BoardDetail } from "@/lib/api";
import { v3, type TemplateContent } from "@/lib/api-v3";
import { toast } from "@/lib/toast";
import { useText } from "./text";

type Amount = "structure" | "cards" | "custom";

const BOARD = ["labels", "fields", "appearance", "settings"] as const;
const CARDS = ["descriptions", "checklists", "priorities", "field_values", "relations"] as const;
const ASKED = ["assignees", "dates", "attachments"] as const;

const START: TemplateContent = {
  cards: true,
  descriptions: true,
  checklists: true,
  labels: true,
  priorities: true,
  fields: true,
  field_values: true,
  appearance: true,
  settings: true,
  relations: true,
  assignees: false,
  dates: false,
  attachments: false,
};

export default function SaveTemplateDialog({ workspaceId, board, finalFocus, onClose }: {
  workspaceId: string;
  board: BoardDetail;
  finalFocus: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const [open, setOpen] = useState(true);
  const { t, tt } = useText();
  const ids = useId();
  const qc = useQueryClient();
  const [name, setName] = useState(board.title.slice(0, 100));
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("General");
  const [shared, setShared] = useState(false);
  const [amount, setAmount] = useState<Amount>("structure");
  const [parts, setParts] = useState(START);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const known = useQuery({ queryKey: ["templates", workspaceId, "preview"], queryFn: () => v3.gallery(workspaceId), staleTime: 30_000 });
  const categories = [...new Set(["General", ...[...(known.data?.templates ?? []), ...(known.data?.starters ?? [])].map((x) => x.category)])].sort();

  const labels: Record<keyof TemplateContent, string> = {
    cards: tt("saveTemplate.cards", "Cards"),
    descriptions: tt("saveTemplate.descriptions", "Descriptions"),
    checklists: tt("saveTemplate.checklists", "Checklists, unticked"),
    labels: tt("saveTemplate.labels", "Labels"),
    priorities: tt("saveTemplate.priorities", "Priorities"),
    fields: tt("saveTemplate.fields", "Custom fields"),
    field_values: tt("saveTemplate.fieldValues", "Custom field values and estimates"),
    appearance: tt("saveTemplate.appearance", "Background and board description"),
    settings: tt("saveTemplate.settings", "Extensions and list limits"),
    relations: tt("saveTemplate.relations", "Links between the cards"),
    assignees: tt("saveTemplate.assignees", "Assigned members"),
    dates: tt("saveTemplate.dates", "Dates and deadlines"),
    attachments: tt("saveTemplate.attachments", "Attachments"),
  };
  const box = (key: keyof TemplateContent, disabled = false) => (
    <label key={key} className="flex items-center gap-2 has-disabled:text-muted-foreground pointer-coarse:min-h-11">
      <input
        type="checkbox"
        checked={parts[key] && !disabled}
        disabled={disabled}
        onChange={(e) => setParts({ ...parts, [key]: e.target.checked })}
        data-testid={`save-template-${key}`}
      />
      {labels[key]}
    </label>
  );

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      const r = await v3.saveBoardTemplate(workspaceId, {
        name,
        description,
        category: category.trim(),
        scope: shared ? "workspace" : "personal",
        from_board: { board_id: board.id, with_cards: amount === "cards", include: amount === "custom" ? parts : undefined },
      });
      void qc.invalidateQueries({ queryKey: ["templates", workspaceId] });
      toast.success(tt("saveTemplate.saved", "Template saved. Find it under Templates on the workspace page."), {
        description:
          r.cards_left_out > 0
            ? tt("saveTemplate.leftOut", "It holds the first 500 cards. {{count}} more didn't fit.", { count: r.cards_left_out })
            : undefined,
      });
      setOpen(false);
    } catch (err) {
      setProblem(
        err instanceof ApiError && err.code === "template_too_large"
          ? tt("saveTemplate.tooLarge", "This board is too big for one template. Leave out the descriptions or the cards.")
          : errorMessage(t, err),
      );
    } finally {
      setBusy(false);
    }
  }

  const amounts: [Amount, string, string][] = [
    ["structure", tt("saveTemplate.structure", "Structure only"), tt("saveTemplate.structureHint", "Lists, labels, custom fields, background and settings")],
    ["cards", tt("saveTemplate.withCards", "Structure and cards"), tt("saveTemplate.withCardsHint", "Also the cards with their descriptions, checklists and priorities")],
    ["custom", tt("saveTemplate.custom", "Customize"), tt("saveTemplate.customHint", "Choose exactly what goes in")],
  ];

  return (
    <Dialog open={open} onOpenChange={setOpen} onOpenChangeComplete={(isOpen) => { if (!isOpen) onClose(); }}>
      <DialogContent finalFocus={finalFocus} className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="save-template-dialog">
        <DialogHeader>
          <DialogTitle>{tt("saveTemplate.title", "Save as template")}</DialogTitle>
          <DialogDescription>{tt("saveTemplate.intro", "Make new boards from this one. Later changes to this board don't change the template.")}</DialogDescription>
          <HelpLink to="templates" about={tt("saveTemplate.title", "Save as template")} className="-ms-2.5 w-fit" />
        </DialogHeader>
        <form className="grid gap-4" onSubmit={save}>
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-name`}>{tt("templates.name", "Name")}</Label>
            <Input id={`${ids}-name`} value={name} maxLength={100} required dir="auto" onChange={(e) => setName(e.target.value)} data-testid="save-template-name" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-description`}>{tt("saveTemplate.description", "Description (optional)")}</Label>
            <Input id={`${ids}-description`} value={description} maxLength={1000} dir="auto" onChange={(e) => setDescription(e.target.value)} data-testid="save-template-description" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-category`}>{tt("templates.category", "Category")}</Label>
            <Input id={`${ids}-category`} list={`${ids}-categories`} value={category} maxLength={40} required dir="auto" onChange={(e) => setCategory(e.target.value)} data-testid="save-template-category" />
            <datalist id={`${ids}-categories`}>
              {categories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
          <fieldset className="grid gap-2 text-sm">
            <legend className="mb-1.5 font-medium">{tt("saveTemplate.what", "What goes in")}</legend>
            {amounts.map(([value, title, hint]) => (
              <label key={value} className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 has-checked:border-primary has-checked:bg-primary/5">
                <input type="radio" name={`${ids}-amount`} className="mt-0.5" checked={amount === value} onChange={() => setAmount(value)} data-testid={`save-template-as-${value}`} />
                <span className="grid">
                  <span className="font-medium">{title}</span>
                  <span className="text-xs text-muted-foreground">{hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {amount === "custom" && (
            <div className="grid gap-3 text-sm sm:grid-cols-2" data-testid="save-template-parts">
              <fieldset className="grid content-start gap-1.5">
                <legend className="mb-1 text-xs font-medium text-muted-foreground">{tt("saveTemplate.ofBoard", "From the board")}</legend>
                {BOARD.map((k) => box(k))}
              </fieldset>
              <fieldset className="grid content-start gap-1.5">
                <legend className="mb-1 text-xs font-medium text-muted-foreground">{tt("saveTemplate.ofCards", "From the cards")}</legend>
                {box("cards")}
                {CARDS.map((k) => box(k, !parts.cards || (k === "field_values" && !parts.fields)))}
              </fieldset>
              <fieldset className="grid gap-1.5 sm:col-span-2">
                <legend className="mb-1 text-xs font-medium text-muted-foreground">{tt("saveTemplate.asked", "Only if you tick them")}</legend>
                {ASKED.map((k) => box(k, !parts.cards))}
                {parts.cards && parts.dates && (
                  <p className="text-xs text-muted-foreground">{tt("saveTemplate.datesHint", "On a new board the first date is the day it is made. The others keep their distance.")}</p>
                )}
                {parts.cards && parts.attachments && (
                  <p className="text-xs text-muted-foreground">{tt("saveTemplate.filesHint", "Files are copied when the template is used, as long as they are still on this board.")}</p>
                )}
              </fieldset>
            </div>
          )}
          <label className="flex items-center gap-2 text-sm pointer-coarse:min-h-11">
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} data-testid="save-template-shared" />
            {tt("templates.shareWorkspace", "Share with the workspace (otherwise only you see it)")}
          </label>
          {shared && board.visibility === "private" && (
            <p className="text-xs text-muted-foreground" data-testid="save-template-private-note">
              {tt("saveTemplate.privateNote", "This board is private. Everyone in the workspace will see what you put in the template.")}
            </p>
          )}
          <p className="text-xs text-muted-foreground">{tt("saveTemplate.never", "Comments, history, archived items and automations never go in.")}</p>
          {problem && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" className="pointer-coarse:h-11" disabled={busy || !name.trim() || !category.trim()} aria-busy={busy} data-testid="save-template-save">
              {tt("templates.create", "Create template")}
            </Button>
            <Button type="button" variant="ghost" className="pointer-coarse:h-11" onClick={() => setOpen(false)}>
              {t("card.cancel")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
