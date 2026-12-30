// What to do with the dates of cards that wait for each other, asked before
// anything is saved.
import "@/lib/i18n-extra";
import { ArrowRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useText } from "@/features/v3/text";
import { spanText, type Answer, type Question } from "./timelineDates";

export function TimelineQuestion({ question: q, onAnswer }: { question: Question; onAnswer: (a: Answer) => void }) {
  const { t, tt } = useText();
  const early = q.kind === "early";
  return (
    <Dialog open onOpenChange={(open) => !open && onAnswer("cancel")}>
      <DialogContent className="sm:max-w-md" data-testid="timeline-question">
        <DialogHeader>
          <DialogTitle className="pe-8 leading-snug wrap-anywhere">
            {early ? tt("timeline.earlyTitle", "“{{card}}” would start too early", { card: q.card }) : tt("timeline.laterTitle", "Move the cards that wait for “{{card}}”?", { card: q.card })}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {early
              ? tt("timeline.earlyText", "It waits for “{{other}}”, which is due on {{date}}.", { other: q.blocker, date: q.due })
              : tt("timeline.laterText", "It now ends on {{date}}, so these would start before it is done.", { date: q.end })}
          </DialogDescription>
        </DialogHeader>
        {!early && (
          <ul className="grid max-h-60 grid-cols-1 gap-2 overflow-y-auto">
            {q.cards.map((c) => (
              <li key={c.id} className="rounded-lg border px-3 py-2" data-testid="timeline-follower">
                <span className="block font-medium wrap-anywhere" dir="auto">
                  {c.title}
                </span>
                <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                  {spanText(c.from)}
                  <ArrowRightIcon className="size-3.5 rtl:rotate-180" aria-label={tt("timeline.becomes", "becomes")} />
                  <span className="font-medium text-foreground">{spanText(c.to)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="ghost" className="pointer-coarse:h-11 sm:me-auto" onClick={() => onAnswer("cancel")} data-testid="timeline-cancel">
            {t("card.cancel")}
          </Button>
          <Button variant="outline" className="pointer-coarse:h-11" onClick={() => onAnswer("keep")} data-testid="timeline-keep">
            {early ? tt("timeline.keep", "Keep my dates") : tt("timeline.onlyThis", "Only this card")}
          </Button>
          <Button className="pointer-coarse:h-11" autoFocus onClick={() => onAnswer("fit")} data-testid="timeline-fit">
            {early ? tt("timeline.startOn", "Start on {{date}}", { date: q.start }) : tt("timeline.moveAll", "Move them too")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
