// Card buttons (automations run with one click) as rows: the button's own name,
// what its rule does in words, Run, and what happened when it ran. A result is
// only shown once the server has answered.
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { CircleCheckIcon, CircleMinusIcon, CircleXIcon, ExternalLinkIcon, Loader2Icon, PlayIcon, PlusIcon, ZapIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { Button } from "@/components/ui/button";
import { v3, type Automation, type AutomationInput } from "@/lib/api-v3";
import type { BoardDetail } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { BoardCommand } from "@/features/board/BoardToolbar";
import { Section } from "@/features/card/CardSections";
import { actionText, conditionText } from "./automationText";
import { useText, type TT } from "./text";

const send = (draft: unknown) => window.dispatchEvent(new CustomEvent<BoardCommand>("kc:board", { detail: { action: "automation", draft } }));

/** Opens the automation builder on a new card button; the card stays open behind it. */
export const newCardButton = () =>
  send({ name: "", kind: "card_button", trigger: { type: "button" }, conditions: { op: "and", items: [] }, actions: [] } satisfies AutomationInput);

const sentenceCase = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

/** What the rule does, from the rule itself. */
function describe(a: Automation, tt: TT, board: BoardDetail): string {
  const what = a.actions.map((x) => actionText(x, tt, board)).join(", ") || tt("auto.noActions", "(no actions yet)");
  const items = a.conditions?.items ?? [];
  if (!items.length) return `${sentenceCase(what)}.`;
  const when = items.map((c) => conditionText(c, tt, board)).join(a.conditions.op === "or" ? ` ${tt("auto.or", "or")} ` : ` ${tt("auto.and", "and")} `);
  return `${sentenceCase(what)}. ${tt("card.buttonOnlyIf", "Only if {{conditions}}.", { conditions: when })}`;
}

type Result = { state: "running" | "done" | "skipped" | "failed"; text: string };
const RESULT = {
  running: { icon: Loader2Icon, tone: "text-muted-foreground" },
  done: { icon: CircleCheckIcon, tone: "text-emerald-900 dark:text-emerald-200" },
  skipped: { icon: CircleMinusIcon, tone: "text-muted-foreground" },
  failed: { icon: CircleXIcon, tone: "text-destructive" },
} as const;

interface Props {
  workspaceId: string;
  board: BoardDetail;
  cardId: string;
  editable: boolean;
  onRan: () => void;
}

export function CardButtons({ workspaceId, board, cardId, editable, onRan }: Props) {
  const { t, tt } = useText();
  const buttons = (board.buttons ?? []).filter((b) => b.kind === "card_button");
  const query = useQuery({
    queryKey: ["automations", workspaceId, board.id],
    queryFn: () => v3.automations(workspaceId, board.id),
    enabled: buttons.length > 0,
    staleTime: 30_000,
  });
  const [results, setResults] = useState<Record<string, Result>>({});
  // Set at once, so a double click never runs the button twice.
  const busy = useRef(new Set<string>());
  if (buttons.length === 0) return null;

  async function run(id: string, name: string) {
    if (busy.current.has(id)) return;
    busy.current.add(id);
    const show = (r: Result) => setResults((all) => ({ ...all, [id]: r }));
    show({ state: "running", text: tt("card.buttonRunning", "Running…") });
    try {
      const out = await v3.runAutomation(workspaceId, board.id, id, cardId);
      if (out.status === "success") {
        const steps = out.steps.join("; ");
        show({ state: "done", text: steps ? tt("card.buttonRan", "Done: {{steps}}", { steps }) : tt("card.buttonOk", "Done.") });
        toast.success(tt("card.buttonDone", "“{{name}}”: {{steps}}", { name, steps: steps || tt("card.buttonOk", "Done.") }));
      } else {
        const why: Record<string, string> = {
          "The automation is turned off.": tt("card.buttonOff", "This button is turned off."),
          "No card matched the conditions.": tt("card.buttonNoMatch", "Not run: this card doesn’t meet the conditions."),
          "Nothing needed to change.": tt("card.buttonNoChange", "Nothing needed to change."),
        };
        show({ state: "skipped", text: why[out.message] ?? out.message });
      }
    } catch (err) {
      const text = errorMessage(t, err);
      show({ state: "failed", text: tt("card.buttonFailed", "Failed: {{reason}}", { reason: text }) });
      toast.error(text);
    } finally {
      busy.current.delete(id);
      onRan();
    }
  }

  return (
    <Section
      id="buttons"
      testId="card-buttons"
      icon={<ZapIcon />}
      title={tt("card.buttons", "Card buttons")}
      aside={<span className="hidden text-sm text-muted-foreground tabular-nums @[24rem]:inline">({buttons.length})</span>}
      actions={
        editable && (
          <Button variant="ghost" size="sm" className="h-8 text-primary pointer-coarse:h-11" onClick={() => send({ tab: "card_button" })} data-testid="card-manage-automation">
            {tt("card.manageAutomation", "Manage automation")}
            <ExternalLinkIcon aria-hidden="true" />
          </Button>
        )
      }
    >
      <ul className="grid grid-cols-1 gap-2">
        {buttons.map((b) => {
          const rule = query.data?.automations.find((a) => a.id === b.id);
          const off = rule?.enabled === false;
          const result = results[b.id];
          const running = result?.state === "running";
          const Icon = result && RESULT[result.state].icon;
          return (
            <li key={b.id} className="flex min-w-0 items-center gap-3 rounded-lg border bg-muted/40 p-2.5" data-testid="card-button" data-name={b.name}>
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10" aria-hidden="true">
                <ZapIcon className="size-4.5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold wrap-anywhere" dir="auto">
                  {b.name}
                </p>
                {rule && (
                  <p className="text-xs wrap-anywhere text-muted-foreground" dir="auto" data-testid="card-button-about">
                    {describe(rule, tt, board)}
                  </p>
                )}
                {off && !result && <p className="text-xs text-muted-foreground">{tt("card.buttonOff", "This button is turned off.")}</p>}
                <p role="status" className={cn("flex items-start gap-1 text-xs font-medium wrap-anywhere empty:hidden", result && RESULT[result.state].tone)} data-testid="card-button-result" data-state={result?.state}>
                  {result && Icon && (
                    <>
                      <Icon className={cn("mt-0.5 size-3.5 shrink-0", running && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
                      <span className="min-w-0">{result.text}</span>
                    </>
                  )}
                </p>
              </div>
              <Button
                variant="outline"
                className="shrink-0 pointer-coarse:h-11"
                disabled={!editable || off}
                focusableWhenDisabled={running}
                aria-disabled={running || undefined}
                aria-label={tt("card.runNamed", "Run {{name}}", { name: b.name })}
                onClick={() => void run(b.id, b.name)}
                data-testid="card-button-run"
              >
                {running ? <Loader2Icon className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <PlayIcon aria-hidden="true" />}
                {tt("card.run", "Run")}
              </Button>
            </li>
          );
        })}
      </ul>
      {editable && (
        <Button variant="ghost" size="sm" className="h-8 justify-self-start px-1.5 text-primary pointer-coarse:h-11" onClick={newCardButton} data-testid="card-button-new">
          <PlusIcon aria-hidden="true" />
          {tt("card.newButton", "Create a card button…")}
        </Button>
      )}
    </Section>
  );
}
