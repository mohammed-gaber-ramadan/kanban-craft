// Adds several cards at once: one title per line, typed or pasted (from notes,
// a chat or a spreadsheet column). Bullets, numbers and boxes in front of a
// line are left out. Lines that couldn't be added stay, to try again.
import "@/lib/i18n-extra";
import { useId, useState, type FormEvent } from "react";
import { toast } from "@/lib/toast";
import { errorMessage } from "@/app/errors";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useText } from "@/features/v3/text";
import { MAX_CARDS, MAX_TITLE, titles } from "./several";

interface Props {
  text?: string;
  onAdd: (title: string) => Promise<unknown>;
  onDone?: () => void;
  onClose: () => void;
}

export default function SeveralCards({ text = "", onAdd, onDone, onClose }: Props) {
  const { t, tt } = useText();
  const [value, setValue] = useState(text);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string>();
  const id = useId();
  const list = titles(value);
  const long = list.some((x) => x.length > MAX_TITLE);
  const busy = progress !== null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    e.stopPropagation(); // Opened from the "Add card" form: that one isn't sent.
    setError(undefined);
    let done = 0;
    try {
      for (const title of list) {
        setProgress(done);
        await onAdd(title);
        done += 1;
      }
      toast.success(tt("several.added", "Cards added: {{n}}", { n: done }));
      onDone?.();
      onClose();
    } catch (err) {
      setValue(list.slice(done).join("\n"));
      setError(tt("several.stopped", "Added {{n}}; the rest is still here. {{reason}}", { n: done, reason: errorMessage(t, err) }));
      setProgress(null);
      onDone?.();
    }
  }

  function status() {
    if (list.length > MAX_CARDS) return tt("several.tooMany", "At most {{max}} cards at once; there are {{n}}.", { max: MAX_CARDS, n: list.length });
    if (long) return tt("several.tooLong", "Some lines are longer than a card title can be ({{max}} characters).", { max: MAX_TITLE });
    if (progress !== null) return tt("several.progress", "Adding {{n}} of {{total}}…", { n: progress + 1, total: list.length });
    return tt("several.count", "Cards to add: {{n}}", { n: list.length });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="several-cards">
        <DialogHeader>
          <DialogTitle>{tt("several.title", "Add several cards")}</DialogTitle>
          <DialogDescription>{tt("several.intro", "One card per line. Paste a list from anywhere: bullets and numbers in front are left out.")}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={submit}>
          <Label htmlFor={id} className="sr-only">
            {tt("several.titles", "Card titles, one per line")}
          </Label>
          <Textarea id={id} rows={8} autoFocus dir="auto" value={value} disabled={busy} onChange={(e) => setValue(e.target.value)} className="max-h-[50dvh]" data-testid="several-titles" />
          <p className="text-xs text-muted-foreground" role="status">
            {status()}
          </p>
          {error && (
            <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" className="pointer-coarse:h-11" onClick={onClose} disabled={busy}>
              {t("board.cancel")}
            </Button>
            <Button type="submit" className="pointer-coarse:h-11" disabled={busy || list.length === 0 || list.length > MAX_CARDS || long} data-testid="several-add">
              {tt("several.add", "Add cards")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
