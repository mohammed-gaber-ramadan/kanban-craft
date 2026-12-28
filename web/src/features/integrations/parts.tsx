// Pieces shared by the sections of the Developer integrations page.
import { useId, type ReactNode } from "react";
import { toast } from "@/lib/toast";
import { CopyIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useText } from "@/features/v3/text";
import { copyText } from "@/lib/clipboard";

/** What was just created: shown once, and used in the commands below. */
export interface Fresh {
  id: string;
  name: string;
  secret: string;
  prefix: string;
}

export function Panel({ icon, title, action, children, testId }: { icon: ReactNode; title: string; action?: ReactNode; children: ReactNode; testId: string }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border bg-card p-4" data-testid={testId}>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <h2 id={id} className="flex items-center gap-2 font-semibold [&_svg]:size-4 [&_svg]:text-muted-foreground">
          {icon}
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Copy({ text, label, testId }: { text: string; label: string; testId?: string }) {
  const { tt } = useText();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="shrink-0 pointer-coarse:h-11"
      onClick={async () => {
        if (await copyText(text)) toast.success(tt("dev.copied", "Copied."));
        else toast.error(tt("dev.copyFailed", "The browser didn’t allow copying. Select the text and copy it yourself."));
      }}
      data-testid={testId}
    >
      <CopyIcon aria-hidden="true" />
      {tt("dev.copy", "Copy")}
      <span className="sr-only"> {label}</span>
    </Button>
  );
}

/** Text to paste somewhere; what is shown may hide the secret that is copied. */
export function Code({ shown, copy, label, testId }: { shown: string; copy?: string; label: string; testId?: string }) {
  return (
    <div className="flex min-w-0 items-start gap-2 rounded-lg border bg-muted/50 p-2">
      <pre tabIndex={0} aria-label={label} dir="ltr" className="min-w-0 flex-1 overflow-x-auto rounded py-1 font-mono text-xs leading-relaxed whitespace-pre-wrap outline-none wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring">
        {shown}
      </pre>
      <Copy text={copy ?? shown} label={label} testId={testId} />
    </div>
  );
}

export function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="grid min-w-0 grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2.5 gap-y-2">
      <span className="grid size-6 place-items-center rounded-full bg-muted text-xs font-semibold" aria-hidden="true">
        {n}
      </span>
      <div className="grid min-w-0 grid-cols-1 gap-2">
        <p className="pt-0.5 text-sm">{title}</p>
        {children}
      </div>
    </li>
  );
}
