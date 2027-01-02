// What is missing before Crafty can be asked something: who answers, a
// connection, or a decision.
import { Button, buttonVariants } from "@/components/ui/button";
import { useText } from "@/features/v3/text";
import type { AiWay, WaysData } from "@/lib/api-ai";
import { Link } from "@/lib/router";
import { Ways } from "./Options";
import { COMPANY, StandIn, Unavailable, useReason } from "./parts";

interface Props {
  data: WaysData;
  way: AiWay | null;
  madeUp: boolean;
  busy: boolean;
  onChoose: (way: AiWay) => void;
  onOptions: () => void;
}

export function Setup({ data, way, madeUp, busy, onChoose, onOptions }: Props) {
  const { tt } = useText();
  const { personal: own, organization: claude } = data;
  return (
    <>
      {way && madeUp && <StandIn who={COMPANY[way]} />}
      {!way && own.available && claude && <Ways data={data} way={way} onChoose={onChoose} disabled={busy} />}
      {way === "claude_api" && !claude ? (
        <Gone onOptions={onOptions} />
      ) : (way === "chatgpt_plan" || !claude) && own.reason ? (
        <Unavailable code={own.reason} />
      ) : way === "chatgpt_plan" && !own.connected ? (
        <Step
          text={tt("agent.connect", "To ask questions, connect your own ChatGPT plan. It’s optional: everything else in Kanban Craft works without it.")}
          link={tt("agent.toConnect", "Set it up in My account")}
        />
      ) : way === "chatgpt_plan" && !own.credits_ok ? (
        <Step
          text={tt("agent.credits", "Your plan is connected. Before the first question, decide whether questions may also use ChatGPT credits you bought.")}
          link={tt("agent.toCredits", "Decide in My account")}
        />
      ) : null}
      {way === "claude_api" && claude && claude.left_today === 0 && (
        <p className="rounded-xl border border-amber-600/50 bg-amber-500/10 p-3 text-sm" data-testid="agent-used-up">
          {tt("agent.usedUp", "You have used all your questions to Organization Claude for today. The numbers and reports of Kanban Craft still work.")}
        </p>
      )}
    </>
  );
}

function Step({ text, link }: { text: string; link: string }) {
  return (
    <div className="grid gap-3 rounded-xl border bg-card p-3 text-sm" data-testid="agent-setup">
      <p>{text}</p>
      <Link to="/account/ai" className={buttonVariants({ className: "h-10 justify-self-start pointer-coarse:h-11" })}>
        {link}
      </Link>
    </div>
  );
}

/** It was switched off for this while the panel was open. */
function Gone({ onOptions }: { onOptions: () => void }) {
  const { tt } = useText();
  const reason = useReason();
  return (
    <div role="alert" className="grid justify-items-start gap-2 rounded-xl border bg-muted/40 p-3 text-sm" data-testid="agent-org-off">
      <p>{reason("org_ai_off")}</p>
      <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={onOptions}>
        {tt("agent.chooseOther", "Choose who answers")}
      </Button>
    </div>
  );
}
