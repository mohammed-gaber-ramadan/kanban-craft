// What the AI connections page and Crafty have in common.
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { forget, keys, useMe } from "@/app/queries";
import { buttonVariants } from "@/components/ui/button";
import { useText } from "@/features/v3/text";
import { ApiError } from "@/lib/api";
import { Link } from "@/lib/router";

export const AI_KEY = ["ai"] as const;
/** Where a question goes. */
export const COMPANY = { chatgpt_plan: "OpenAI", claude_api: "Anthropic" } as const;
const USAGE = "https://chatgpt.com/settings/usage";

/** What a code from the server means, in words. */
export function useReason() {
  const { t } = useText();
  return (code: string) => errorMessage(t, new ApiError(0, code));
}

/**
 * Somebody else signed in in another tab of this browser: what is on screen
 * belongs to the person before, so it goes.
 */
export function useSamePerson(userId: string | undefined) {
  const qc = useQueryClient();
  const me = useMe().data?.id;
  const changed = !!userId && !!me && userId !== me;
  useEffect(() => {
    if (!changed) return;
    forget(qc);
    void qc.invalidateQueries({ queryKey: keys.me });
  }, [changed, qc]);
  return !changed;
}

export function ManageUsage({ primary }: { primary?: boolean }) {
  const { tt } = useText();
  return (
    <a
      href={USAGE}
      target="_blank"
      rel="noopener noreferrer"
      className={primary ? buttonVariants({ size: "sm", className: "pointer-coarse:h-11" }) : "inline-flex items-center gap-1 rounded underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-2 [&_svg]:size-3.5"}
      data-testid="ai-usage"
    >
      {tt("ai.manageUsage", "Manage usage")}
      <ExternalLinkIcon aria-hidden="true" />
      <span className="sr-only">{tt("help.newTab", "(opens in a new tab)")}</span>
    </a>
  );
}

/** Where personal plans can't be used: why, and what works instead. */
export function Unavailable({ code }: { code: string }) {
  const { tt } = useText();
  const reason = useReason();
  return (
    <div className="grid gap-2 rounded-lg border bg-muted/40 p-3 text-sm" data-testid="ai-unavailable" data-reason={code}>
      <p>{reason(code)}</p>
      <p className="text-muted-foreground">
        {tt("ai.instead", "You can still connect an assistant from the outside, such as Claude, Codex or ChatGPT.")}{" "}
        <Link to="/integrations" className="text-foreground underline underline-offset-2">
          {tt("dev.title", "Developer integrations")}
        </Link>
      </p>
    </div>
  );
}

export function StandIn({ who = "OpenAI" }: { who?: string }) {
  const { tt } = useText();
  return (
    <p className="rounded-lg border border-amber-600/50 bg-amber-500/10 p-3 text-sm" data-testid="ai-stand-in">
      {tt("ai.standIn", "Test installation: a made-up service answers here instead of {{who}}. No real account or plan is used.", { who })}
    </p>
  );
}
