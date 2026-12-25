import { lazy, Suspense, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const SeveralCards = lazy(() => import("./SeveralCards"));

interface Props {
  openLabel: string;
  inputLabel: string;
  placeholder: string;
  submitLabel: string;
  maxLength: number;
  onSubmit: (title: string) => Promise<void>;
  disabled?: boolean;
  className?: string;
  testId?: string;
  /** Changing this number opens the composer (e.g. "Add card" in the list menu). */
  openRequest?: number;
  /** Pasting several lines offers to add a card for each. */
  several?: boolean;
}

/** Inline "add" control: Enter saves and keeps the field open for the next item. */
export function Composer({ openLabel, inputLabel, placeholder, submitLabel, maxLength, onSubmit, disabled, className, testId, openRequest, several }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [pasted, setPasted] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const [lastRequest, setLastRequest] = useState(openRequest);
  if (openRequest !== lastRequest) {
    setLastRequest(openRequest);
    if (openRequest) setOpen(true);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const title = value.trim();
    if (!title) return;
    setValue("");
    inputRef.current?.focus();
    try {
      await onSubmit(title);
    } catch {
      setValue((v) => v || title);
    }
  }

  if (!open) {
    return (
      <Button
        variant="ghost"
        className={cn("h-10 w-full justify-start gap-2 text-muted-foreground hover:text-foreground", className)}
        onClick={() => setOpen(true)}
        disabled={disabled}
        data-testid={testId}
      >
        <PlusIcon aria-hidden="true" />
        {openLabel}
      </Button>
    );
  }

  return (
    <form className={cn("grid gap-2", className)} onSubmit={submit}>
      <Input
        ref={inputRef}
        autoFocus
        aria-label={inputLabel}
        placeholder={placeholder}
        value={value}
        maxLength={maxLength}
        dir="auto"
        className="h-10 bg-card"
        onChange={(e) => setValue(e.target.value)}
        onPaste={(e) => {
          const text = e.clipboardData.getData("text");
          if (!several || !/\S[^\n]*\n\s*\S/.test(text)) return;
          e.preventDefault();
          setPasted(text);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setOpen(false);
            setValue("");
          }
        }}
      />
      <div className="flex items-center gap-1">
        <Button type="submit" className="h-9" disabled={value.trim() === ""}>
          {submitLabel}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label={t("board.cancel")}
          onClick={() => {
            setOpen(false);
            setValue("");
          }}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
      {pasted && (
        <Suspense fallback={null}>
          <SeveralCards text={pasted} onAdd={onSubmit} onClose={() => setPasted("")} />
        </Suspense>
      )}
    </form>
  );
}
