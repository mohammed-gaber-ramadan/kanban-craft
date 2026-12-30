// "Add": the one place to add something to a card, in its header; a menu, or on
// phones a sheet at the bottom. What the properties already offer (members, labels, dates, priority)
// isn't repeated here, nor a section a card has only once and already has.
import "@/lib/i18n-extra";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDownIcon, Link2Icon, ListChecksIcon, MapPinIcon, PaperclipIcon, PlusIcon, RepeatIcon, TimerIcon, ZapIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { unlessMoved } from "@/lib/focus";
import { cn } from "@/lib/utils";
import type { OptionalSection } from "@/features/v3/CardMore";
import { useText } from "@/features/v3/text";
import { AttachmentForm, ChecklistForm } from "./CardPopovers";

interface Props {
  /** The phone header: the choices come up from the bottom of the screen. */
  compact: boolean;
  /** Unused optional sections this board offers. */
  sections: OptionalSection[];
  maxMb: number;
  /** The form behind "Link card". */
  linkForm: (done: () => void) => ReactNode;
  onSection: (s: OptionalSection) => void;
  onCardButton: () => void;
  onChecklist: (title: string) => Promise<boolean>;
  onUpload: (f: File) => Promise<boolean>;
  onLink: (url: string, name: string) => Promise<boolean>;
}

type Form = "checklist" | "attachment" | "link";

export function AddContent({ compact, sections, maxMb, linkForm, onSection, onCardButton, onChecklist, onUpload, onLink }: Props) {
  const { t, tt } = useText();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  // Focus goes to what was added instead of back to the button.
  const moved = useRef(false);
  const change = (o: boolean) => {
    if (o) {
      setForm(null);
      moved.current = false;
    }
    setOpen(o);
  };
  const leave = (work: () => void) => () => {
    moved.current = true;
    setOpen(false);
    work();
  };

  const SECTION: Record<OptionalSection, { icon: ReactNode; title: string; hint: string }> = {
    location: { icon: <MapPinIcon />, title: tt("card.location", "Location"), hint: tt("card.locationAddHint", "A place, from a map link or coordinates") },
    time: { icon: <TimerIcon />, title: tt("card.time", "Time"), hint: tt("card.timeHint", "Estimate it, then log the time spent") },
    repeat: { icon: <RepeatIcon />, title: tt("card.repeat", "Repeat"), hint: tt("card.repeatHint", "Make a new card when this one is done") },
  };
  const items: { id: string; icon: ReactNode; title: string; hint: string; go: () => void }[] = [
    { id: "checklist", icon: <ListChecksIcon />, title: t("cardx.checklist"), hint: tt("card.checklistHint", "Steps, each with a person and a deadline"), go: () => setForm("checklist") },
    { id: "attachment", icon: <PaperclipIcon />, title: t("cardx.attachment"), hint: t("cardx.attachmentHint"), go: () => setForm("attachment") },
    { id: "link", icon: <Link2Icon />, title: tt("rel.add", "Link card"), hint: tt("rel.addHint", "A related, duplicate or blocking card"), go: () => setForm("link") },
    { id: "card-button", icon: <ZapIcon />, title: tt("card.buttonOne", "Card button"), hint: tt("card.buttonHint", "Run several changes with one click"), go: leave(onCardButton) },
    ...sections.map((s) => ({ id: s, ...SECTION[s], go: leave(() => onSection(s)) })),
  ];

  const title = form === "checklist" ? t("checklist.add") : form === "attachment" ? t("cardx.attachment") : form === "link" ? tt("rel.add", "Link card") : tt("card.addTo", "Add to this card");
  const finalFocus = () => !moved.current;

  /** Arrow keys, Home and End go through the choices, like in the Actions menu. */
  function arrows(e: KeyboardEvent<HTMLUListElement>) {
    const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: (at + 1) % all.length, ArrowUp: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    all[to]?.focus();
  }

  const trigger = (
    <Button variant="outline" size="lg" className={cn("group/add shrink-0", compact ? "h-11" : "pointer-coarse:h-11")} aria-label={tt("card.addTo", "Add to this card")} data-testid="bar-add">
      <PlusIcon aria-hidden="true" />
      {tt("card.add", "Add")}
      {!compact && <ChevronDownIcon className="transition-transform group-aria-expanded/add:rotate-180 motion-reduce:transition-none" aria-hidden="true" />}
    </Button>
  );

  const body =
    form === "checklist" ? (
      <ChecklistForm
        onAdd={onChecklist}
        onDone={() => {
          moved.current = true;
          setOpen(false);
        }}
      />
    ) : form === "link" ? (
      linkForm(() => {
        moved.current = true;
        setOpen(false);
      })
    ) : form === "attachment" ? (
      <AttachmentForm maxMb={maxMb} onUpload={onUpload} onLink={onLink} onDone={() => setOpen(false)} />
    ) : (
      <ul className="grid grid-cols-1 gap-1" onKeyDown={arrows}>
        {items.map((it) => (
          <li key={it.id}>
            <button
              type="button"
              className="flex min-h-11 w-full items-center gap-3 rounded-lg p-1.5 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              onClick={it.go}
              data-testid={`add-${it.id}`}
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-md border [&_svg]:size-4" aria-hidden="true">
                {it.icon}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium">{it.title}</span>
                <span className="block text-xs text-muted-foreground">{it.hint}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    );

  if (compact)
    return (
      <Sheet open={open} onOpenChange={change}>
        <SheetTrigger render={trigger} />
        <SheetContent
          side="bottom"
          dimNested
          showCloseButton={false}
          finalFocus={unlessMoved(finalFocus)}
          className="gap-3 overflow-y-auto rounded-t-2xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] outline-none data-[side=bottom]:max-h-[85dvh]"
          data-testid="add-menu"
        >
          <SheetTitle className={cn("text-center text-sm font-semibold", !form && "sr-only")}>{title}</SheetTitle>
          {body}
          <SheetClose
            render={
              <Button variant="outline" className="h-11 w-full shrink-0" data-testid="add-cancel">
                {t("card.cancel")}
              </Button>
            }
          />
        </SheetContent>
      </Sheet>
    );
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger render={trigger} />
      <PopoverContent align="end" title={title} hideTitle={!form} finalFocus={finalFocus} data-testid="add-menu">
        {body}
      </PopoverContent>
    </Popover>
  );
}
