// Back from OpenAI. The ticket in the address counts once, for the person and
// session that started, and leaves the address at once.
import "@/lib/i18n-extra";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon, SparklesIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { Button, buttonVariants } from "@/components/ui/button";
import { Loading } from "@/features/account/parts";
import { useText } from "@/features/v3/text";
import { ApiError } from "@/lib/api";
import { ai, type AiState } from "@/lib/api-ai";
import { Link, Navigate, navigate } from "@/lib/router";
import { AI_KEY, ManageUsage, StandIn } from "./parts";

const USED = "-";

/** Only for what may have left a trace at OpenAI: which check it was, and what to make of it. */
function WhatNow({ error }: { error: unknown }) {
  const { tt } = useText();
  if (!(error instanceof ApiError) || ["ai_declined", "ai_sign_in_ended"].includes(error.code)) return null;
  return (
    <div className="grid gap-2 rounded-lg border bg-muted/40 p-3 text-sm" data-testid="ai-what-now">
      {error.detail && (
        <p>
          {tt("ai.category", "For support, this was the reason:")}{" "}
          <code dir="ltr" className="font-mono text-xs" data-testid="ai-category">
            {error.code} · {error.detail}
          </code>
        </p>
      )}
      <p>{tt("ai.atOpenAi", "Nothing is stored here. That doesn’t prove that nothing was granted at OpenAI: your permission may be on record there all the same.")}</p>
      <p>{tt("ai.ambiguous", "You can look at the connected apps and the security page in your ChatGPT or OpenAI settings. Compare the time with this attempt. Leave entries alone that you can’t tell apart: they may belong to another app. OpenAI’s support can say what they are.")}</p>
    </div>
  );
}

export default function ConnectedPage({ ticket }: { ticket: string }) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const [state, setState] = useState<AiState>();
  const [error, setError] = useState<unknown>();
  const once = useRef(false);

  useEffect(() => {
    document.title = `${tt("ai.title", "AI connections")} · Kanban Craft`;
    if (once.current || ticket === USED) return;
    once.current = true;
    window.history.replaceState(null, "", `#/ai-connected/${USED}`);
    ai.finish(ticket).then(
      (s) => {
        qc.setQueryData(AI_KEY, s);
        setState(s);
      },
      setError,
    );
  }, [ticket, qc, tt]);

  if (error)
    return (
      <div className="mx-auto grid w-full max-w-lg gap-3 p-4 sm:p-6" data-testid="ai-not-connected">
        <h1 className="text-xl font-semibold tracking-tight">{tt("ai.failed", "Your ChatGPT plan isn’t connected")}</h1>
        <p role="alert" className="flex items-start gap-2 text-sm">
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {errorMessage(t, error)}
        </p>
        <WhatNow error={error} />
        <Link to="/account/ai" className={buttonVariants({ variant: "outline", className: "h-10 justify-self-start pointer-coarse:h-11" })}>
          {tt("ai.back", "Back to AI connections")}
        </Link>
      </div>
    );
  if (!state) {
    // The page was loaded again: there is nothing left to pick up.
    if (ticket === USED && !once.current) return <Navigate to="/account/ai" replace />;
    return (
      <div className="mx-auto w-full max-w-lg p-4 sm:p-6">
        <Loading />
      </div>
    );
  }
  return (
    <div className="mx-auto grid w-full max-w-lg gap-4 p-4 sm:p-6" data-testid="ai-welcome">
      <SparklesIcon className="size-8 text-primary" aria-hidden="true" />
      <h1 className="text-xl font-semibold tracking-tight">{tt("ai.welcome", "You’re using your ChatGPT plan")}</h1>
      {state.stand_in && <StandIn />}
      <p className="text-sm">{tt("ai.welcomeHow", "Open a board and choose “Ask Crafty” in its corner. Your questions there count towards your plan’s limits. Nobody else can use them up.")}</p>
      {!state.connection?.credits_ok && (
        <p className="text-sm">{tt("ai.welcomeStrict", "One choice is left before the first question: whether it may use credits you bought. You find it under AI connections.")}</p>
      )}
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <Button className="h-10 pointer-coarse:h-11" onClick={() => navigate("/account/ai", { replace: true })} data-testid="ai-got-it">
          {tt("ai.gotIt", "Got it")}
        </Button>
        <ManageUsage />
      </div>
    </div>
  );
}
