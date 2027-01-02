// Where questions to Crafty are written.
import { useId, useRef, useState, type FormEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { ArrowUpIcon, LightbulbIcon, SquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useText } from "@/features/v3/text";
import type { AiWay } from "@/lib/api-ai";
import { cn } from "@/lib/utils";
import { GLOW } from "./Face";
import { COMPANY, ManageUsage } from "./parts";
import { Examples, type Topic } from "./Welcome";

const MAX = 2000;
/** Stop and Send share a place: a second click right after stopping isn't a new question. */
const AFTER_STOP = 1000;

interface Props {
  box: RefObject<HTMLTextAreaElement | null>;
  /** What the box is for, and what stands in it while it is empty. */
  label: string;
  placeholder: string;
  topics: Topic[];
  /** How many cards a question sends. */
  sent: number;
  /** Above the box: what the question is about. */
  above?: ReactNode;
  /** Nothing can be asked right now. */
  off?: boolean;
  way: AiWay;
  draft: string;
  onDraft: (text: string) => void;
  busy: boolean;
  /** Something was asked already, so the examples aren't on screen any more. */
  talking: boolean;
  next: string[];
  onStop: () => void;
  onAsk: (question: string) => void;
  onOptions: () => void;
}

export function Composer({ box, label, placeholder, topics, sent, above, off, way, draft, onDraft, busy, talking, next, onStop, onAsk, onOptions }: Props) {
  const { tt } = useText();
  const id = useId();
  const stoppedAt = useRef(-AFTER_STOP);
  const [ideas, setIdeas] = useState(false);
  const text = draft.trim();
  const send = (e?: FormEvent) => {
    e?.preventDefault();
    if (!text || off || busy || performance.now() - stoppedAt.current <= AFTER_STOP) return;
    setIdeas(false);
    onAsk(text);
  };
  const stop = (e: MouseEvent) => {
    // The question comes back to the box; this click must not send it again.
    e.preventDefault();
    stoppedAt.current = performance.now();
    onStop();
    box.current?.focus();
  };
  return (
    <form className="grid gap-2 border-t bg-background p-3" onSubmit={send} data-testid="agent-composer">
      {ideas && talking && (
        <div className="max-h-[40dvh] overflow-y-auto p-1">
          <Examples
            topics={topics}
            onPick={(x) => {
              setIdeas(false);
              onDraft(x);
              box.current?.focus();
            }}
          />
        </div>
      )}
      {!ideas && !busy && next.length > 0 && (
        <ul aria-label={tt("agent.next", "Ask next")} className="flex flex-wrap gap-1.5" data-testid="agent-next">
          {next.map((q) => (
            <li key={q} className="max-w-full">
              <button
                type="button"
                className="rounded-2xl border border-[#7c3aed]/40 bg-[#7c3aed]/5 px-3 py-1.5 text-start text-xs font-medium outline-none wrap-anywhere hover:bg-[#7c3aed]/12 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
                onClick={() => onAsk(q)}
              >
                {q}
              </button>
            </li>
          ))}
        </ul>
      )}
      {above}
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <div className="flex items-end gap-1 rounded-2xl border bg-card p-1.5 shadow-xs focus-within:border-[#7c3aed] focus-within:ring-3 focus-within:ring-[#7c3aed]/20">
        <Textarea
          ref={box}
          id={id}
          className="max-h-40 min-h-9 flex-1 resize-none border-0 bg-transparent px-2 py-1.5 shadow-none focus-visible:ring-0 dark:bg-transparent"
          rows={1}
          maxLength={MAX}
          dir="auto"
          autoComplete="off"
          placeholder={placeholder}
          value={draft}
          onChange={(e) => onDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (!e.repeat) send();
          }}
          data-testid="agent-question"
        />
        {talking && (
          <Button type="button" size="icon" variant="ghost" className="size-9 shrink-0 rounded-xl pointer-coarse:size-11" aria-expanded={ideas} onClick={() => setIdeas(!ideas)} aria-label={tt("agent.ideas", "Examples of what you can ask")} data-testid="agent-ideas">
            <LightbulbIcon aria-hidden="true" />
          </Button>
        )}
        {busy ? (
          <Button key="stop" type="button" size="icon" variant="outline" className="size-9 shrink-0 rounded-xl pointer-coarse:size-11" onClick={stop} aria-label={tt("agent.stop", "Stop")} data-testid="agent-stop">
            <SquareIcon aria-hidden="true" />
          </Button>
        ) : (
          <Button key="send" type="submit" size="icon" className={cn("size-9 shrink-0 rounded-xl pointer-coarse:size-11", text && GLOW, "hover:brightness-110")} disabled={!text || off} aria-label={tt("agent.send", "Send")} data-testid="agent-send">
            <ArrowUpIcon aria-hidden="true" />
          </Button>
        )}
      </div>
      <p className="flex flex-wrap items-center gap-x-2 px-1 text-xs text-muted-foreground">
        <span data-testid="agent-using">{way === "claude_api" ? tt("agent.usingOrg", "Using Organization Claude") : tt("agent.using", "Using your ChatGPT plan")}</span>
        <span aria-hidden="true">·</span>
        <button type="button" className="rounded underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-2" onClick={onOptions} data-testid="agent-sent">
          {tt("agent.sentTo", "Sends {{count}} cards to {{who}}", { one: "Sends {{count}} card to {{who}}", count: sent, who: COMPANY[way] })}
        </button>
        {way === "chatgpt_plan" && <ManageUsage />}
      </p>
    </form>
  );
}
