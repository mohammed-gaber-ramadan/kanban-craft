// Where Home and My work ask Crafty: a box, a few questions to start from, and
// what they are about. Nothing is asked, or sent to anybody, by opening the page.
import "@/lib/i18n-extra";
import { lazy, Suspense, useId, useRef, useState } from "react";
import { ArrowUpIcon, FileTextIcon, ListFilterIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { openAcross, type Opening } from "@/features/ai/door";
import { Face, GLOW } from "@/features/ai/Face";
import { useText } from "@/features/v3/text";
import { EVERYTHING, type Scope } from "@/lib/api-ai";
import { cn } from "@/lib/utils";
import { scopeText } from "./words";

const ReportsDialog = lazy(() => import("@/features/ai/ReportsDialog").then((m) => ({ default: m.ReportsDialog })));

interface Props {
  at: "home" | "work";
  scope?: Scope;
  /** The names of chosen workspaces. */
  places?: { id: string; name: string }[];
}

export default function CraftyHere({ at, scope = EVERYTHING, places }: Props) {
  const { tt } = useText();
  const id = useId();
  const [text, setText] = useState("");
  const [reports, setReports] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const question = text.trim();
  const own = at === "work";
  const typed = (q: string): Opening["ask"] => ({ what: { kind: "question" }, text: q });
  const start: { text: string; ask: Opening["ask"] }[] = own
    ? [
        { text: tt("here.today", "What should I focus on today?"), ask: undefined },
        { text: tt("here.blocked", "What is blocking my work?"), ask: undefined },
        { text: tt("here.standup", "Prepare my daily stand-up"), ask: { what: { kind: "report", report: "standup" }, text: tt("here.standup", "Prepare my daily stand-up") } },
        { text: tt("here.tomorrow", "Help me plan tomorrow"), ask: undefined },
      ]
    : [
        { text: tt("across.brief", "Brief me on all my projects"), ask: { what: { kind: "brief" }, text: tt("across.brief", "Brief me on all my projects") } },
        { text: tt("agent.attention", "What needs my attention today?"), ask: { what: { kind: "attention" }, text: tt("agent.attention", "What needs my attention today?") } },
        { text: tt("here.projects", "Which projects need an update?"), ask: undefined },
        { text: tt("here.management", "Prepare a management summary"), ask: { what: { kind: "report", report: "management" }, text: tt("here.management", "Prepare a management summary") } },
      ];
  const label = own ? tt("here.askWork", "Ask Crafty about your work") : tt("here.askHome", "Ask Crafty about your projects");
  const about = scopeText(
    tt,
    scope,
    places?.map((p) => ({ ...p, archived: false, theme: null, logo_version: null, organization: false, boards: [] })),
  );
  return (
    <section aria-labelledby={id} className="grid gap-2.5 rounded-xl border bg-linear-to-r from-[#4453c7]/6 via-[#7c3aed]/6 to-[#a21caf]/6 p-3 sm:p-4" data-testid="crafty-here">
      <h2 id={id} className="sr-only">
        {label}
      </h2>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!question) return;
          openAcross({ scope, ask: typed(question) });
          setText("");
        }}
      >
        <Face className="size-9 max-[22rem]:hidden" />
        <Input
          className="h-10 min-w-0 flex-1 bg-card pointer-coarse:h-11"
          value={text}
          maxLength={2000}
          onChange={(e) => setText(e.target.value)}
          placeholder={label}
          aria-label={label}
          autoComplete="off"
          dir="auto"
          data-testid="here-question"
        />
        <Button type="submit" size="icon" className={cn("size-10 shrink-0 pointer-coarse:size-11", question && GLOW, "hover:brightness-110")} disabled={!question} aria-label={tt("agent.launch", "Ask Crafty")} data-testid="here-ask">
          <ArrowUpIcon aria-hidden="true" />
        </Button>
      </form>
      <ul className="flex flex-wrap gap-1.5" aria-label={tt("here.start", "Questions to start with")}>
        {start.map((x) => (
          <li key={x.text} className="max-w-full">
            <button
              type="button"
              className="min-h-8 rounded-2xl border bg-card px-3 py-1 text-start text-xs font-medium outline-none hover:border-[#7c3aed]/60 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
              onClick={() => openAcross({ scope, ask: x.ask ?? typed(x.text) })}
              data-testid="here-start"
            >
              {x.text}
            </button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1 text-xs text-muted-foreground">
        <Button variant="ghost" size="sm" className="-ms-2 max-w-full text-foreground pointer-coarse:h-11" onClick={() => openAcross({ scope, choose: true })} data-testid="here-scope">
          <ListFilterIcon aria-hidden="true" />
          <span className="truncate">{tt("scope.label", "Scope: {{scope}}", { scope: about })}</span>
        </Button>
        <Button ref={button} variant="ghost" size="sm" className="text-foreground pointer-coarse:h-11" onClick={() => setReports(true)} data-testid="here-reports">
          <FileTextIcon aria-hidden="true" />
          {tt("report.title", "Reports")}
        </Button>
        <span className="min-w-0 flex-1 basis-56">{tt("here.quiet", "Nothing goes to an AI service until you ask a question.")}</span>
      </div>
      {reports && (
        <Suspense fallback={null}>
          <ReportsDialog scope={scope} onClose={() => (setReports(false), setTimeout(() => button.current?.focus()))} />
        </Suspense>
      )}
    </section>
  );
}
