// What a connection test said: whether it works, in how long, for how much, and
// what to do next. The same card for a ChatGPT plan and for the organization's Claude.
import type { ReactNode } from "react";
import { CircleAlertIcon, CircleCheckIcon, Loader2Icon } from "lucide-react";
import { useText } from "@/features/v3/text";
import { formatDateTime } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { NAME } from "./Face";

export interface Tested {
  ok: boolean;
  /** Who was asked. */
  who: "OpenAI" | "Claude";
  /** Why it didn't work, in words. */
  why?: string;
  model?: string;
  ms: number;
  cost?: string;
  at: number;
}

export function TestResult({ result, busy, testId }: { result: Tested | null; busy: boolean; testId: string }) {
  const { tt, i18n } = useText();
  if (busy)
    return (
      <Card tone="wait" icon={<Loader2Icon className="size-5 animate-spin" aria-hidden="true" />} title={tt("ai.testing", "Testing the connection…")} testId={`${testId}-busy`}>
        <p className="text-muted-foreground">{tt("ai.testingHow", "This usually takes a few seconds.")}</p>
      </Card>
    );
  if (!result) return null;
  const { ok, who } = result;
  const seconds = new Intl.NumberFormat(i18n.language, { style: "unit", unit: "second", maximumFractionDigits: 1 }).format(Math.max(0.1, result.ms / 1000));
  const facts = [
    result.model && { name: tt("ai.testModel", "Model"), value: result.model },
    { name: ok ? tt("ai.testTook", "Answered in") : tt("ai.testTried", "Tried for"), value: seconds },
    ok && { name: tt("ai.testCost", "Cost"), value: result.cost ?? tt("ai.testFree", "Nothing") },
    { name: tt("ai.testAt", "Tested"), value: formatDateTime(new Date(result.at).toISOString()) },
  ].filter((x) => !!x);
  return (
    <Card
      tone={ok ? "good" : "bad"}
      icon={ok ? <CircleCheckIcon className="size-5" aria-hidden="true" /> : <CircleAlertIcon className="size-5" aria-hidden="true" />}
      title={ok ? (who === "Claude" ? tt("ai.claudeWorks", "It works: Claude answered") : tt("ai.planWorks", "It works: your ChatGPT plan is ready")) : tt("ai.testFailed", "The test didn’t work")}
      testId={ok ? testId : `${testId}-failed`}
    >
      {!ok && <p role="alert">{result.why}</p>}
      <dl className="flex flex-wrap gap-x-6 gap-y-2">
        {facts.map((f) => (
          <div key={f.name}>
            <dt className="text-xs text-muted-foreground">{f.name}</dt>
            <dd className="font-medium tabular-nums">{f.value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground">
        {ok
          ? tt("ai.testNext", "Next: open a board and choose “Ask {{name}}” in its corner.", { name: NAME })
          : tt("ai.testKept", "Your settings are as they were. Once that is solved, test again.")}
      </p>
    </Card>
  );
}

const TONE = {
  good: ["border-emerald-600/40 bg-emerald-500/5", "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"],
  bad: ["border-destructive/40 bg-destructive/5", "bg-destructive/10 text-destructive"],
  wait: ["bg-muted/40", "bg-muted text-muted-foreground"],
} as const;

function Card({ tone, icon, title, testId, children }: { tone: keyof typeof TONE; icon: ReactNode; title: string; testId: string; children: ReactNode }) {
  return (
    <div className={cn("flex gap-3 rounded-xl border p-4 text-sm", TONE[tone][0])} data-testid={testId}>
      <span className={cn("grid size-9 shrink-0 place-items-center rounded-full", TONE[tone][1])}>{icon}</span>
      <div className="grid min-w-0 flex-1 gap-2">
        <p className="pt-1.5 leading-6 font-medium">{title}</p>
        {children}
      </div>
    </div>
  );
}
