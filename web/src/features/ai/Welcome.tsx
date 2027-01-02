// What Crafty shows before the first question: the work in numbers and what it
// can be asked, as examples to start from.
import { useId, useState, type ReactNode } from "react";
import { ChartNoAxesColumnIcon, CompassIcon, PenLineIcon, SearchIcon, SunIcon, WandSparklesIcon, ZapIcon } from "lucide-react";
import { useText } from "@/features/v3/text";
import type { Facts, Question } from "@/lib/api-ai";
import { cn } from "@/lib/utils";
import { Face } from "./Face";

/** The numbers that a board and several boards have in common. */
export type Numbers = Pick<Facts, "open" | "done" | "overdue" | "due_today" | "due_next_7_days" | "blocked"> & { mine: { open: number } };

/** Counted by the server, with or without an assistant. */
export function Counts({ facts: f, small, label }: { facts: Numbers; small?: boolean; label?: string }) {
  const { tt } = useText();
  const total = f.open + f.done;
  const share = total ? Math.round((f.done / total) * 100) : 0;
  const items = [
    [tt("agent.open", "Open"), f.open, ""],
    [tt("agent.overdue", "Overdue"), f.overdue, f.overdue ? "text-red-700 dark:text-red-300" : ""],
    [tt("agent.today", "Due today"), f.due_today, f.due_today ? "text-amber-800 dark:text-amber-300" : ""],
    [tt("agent.week", "Next 7 days"), f.due_next_7_days, ""],
    [tt("agent.blocked", "Blocked"), f.blocked, f.blocked ? "text-red-700 dark:text-red-300" : ""],
    [tt("agent.mine", "Yours"), f.mine.open, ""],
  ] as const;
  return (
    <section aria-label={label ?? tt("agent.counts", "This board in numbers")} className="grid gap-2" data-testid={small ? "agent-facts" : "agent-counts"}>
      <dl className={cn("grid gap-1.5 text-sm", small ? "grid-cols-3 @md:grid-cols-6" : "grid-cols-3")}>
        {items.map(([name, n, colour]) => (
          <div key={name} className="flex min-w-0 flex-col-reverse justify-end rounded-xl border bg-card px-2.5 py-1.5">
            <dt className="text-xs text-muted-foreground">{name}</dt>
            <dd className={cn("leading-tight font-semibold tabular-nums", small ? "text-base" : "text-lg", colour)}>{n}</dd>
          </div>
        ))}
      </dl>
      {total > 0 && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <span className="block h-full rounded-full bg-linear-to-r from-[#4453c7] to-[#a21caf]" style={{ width: `${share}%` }} />
          </span>
          {tt("agent.share", "{{done}} of {{all}} done", { done: f.done, all: total })}
        </div>
      )}
    </section>
  );
}

export type Topic = { id: string; name: string; about: string; icon: ReactNode; examples: string[] };

export function useBoardTopics(canEdit: boolean): Topic[] {
  const { tt } = useText();
  const all: Topic[] = [
    {
      id: "find",
      name: tt("agent.find", "Find"),
      about: tt("agent.findAbout", "Find cards and facts without searching."),
      icon: <SearchIcon />,
      examples: [
        tt("agent.find1", "Which cards are waiting for another card?"),
        tt("agent.find2", "What is assigned to me, and when is it due?"),
        tt("agent.find3", "Which cards have no due date or nobody on them?"),
        tt("agent.find4", "Are there cards that look like duplicates?"),
      ],
    },
    {
      id: "analyse",
      name: tt("agent.analyse", "Analyse"),
      about: tt("agent.analyseAbout", "See how the work is going."),
      icon: <ChartNoAxesColumnIcon />,
      examples: [
        tt("agent.analyse1", "Compare how much work each person has, in a table."),
        tt("agent.analyse2", "What are the biggest risks on this board right now?"),
        tt("agent.analyse3", "Where is work getting stuck, and why?"),
        tt("agent.analyse4", "Summarize each list in one sentence."),
      ],
    },
    {
      id: "decide",
      name: tt("agent.decide", "Decide"),
      about: tt("agent.decideAbout", "Get a recommendation with its reasons."),
      icon: <CompassIcon />,
      examples: [
        tt("agent.decide1", "What should we do first this week, and why?"),
        tt("agent.decide2", "We can finish only three cards this week. Which ones?"),
        tt("agent.decide3", "Who could take over an overdue card?"),
        tt("agent.decide4", "Which cards could we drop or do later?"),
      ],
    },
    {
      id: "write",
      name: tt("agent.write", "Write"),
      about: tt("agent.writeAbout", "Get a text you can copy."),
      icon: <PenLineIcon />,
      examples: [
        tt("agent.write1", "Write a short status update for my manager."),
        tt("agent.write2", "Write an agenda for our weekly meeting from this board."),
        tt("agent.write3", "Suggest a clear description for the card about …"),
        tt("agent.write4", "Explain this board to somebody who is new to the team."),
      ],
    },
    {
      id: "act",
      name: tt("agent.act", "Do"),
      about: tt("agent.actAbout", "Crafty prepares the change. It happens only when you confirm it."),
      icon: <ZapIcon />,
      examples: [
        tt("agent.act1", "Add a card “Call the printer” to the first list, high priority, due Friday at 15:00, with a checklist of the steps."),
        tt("agent.act2", "Break the biggest card down into a checklist."),
        tt("agent.act3", "Move all finished cards to the last list."),
        tt("agent.act4", "Set overdue cards to urgent and comment that they need a new date."),
        tt("agent.act5", "Turn these notes into cards: …"),
        tt("agent.act6", "Archive the cards that are done."),
      ],
    },
  ];
  return canEdit ? all : all.filter((t) => t.id !== "act");
}

export function Examples({ topics, onPick }: { topics: Topic[]; onPick: (text: string) => void }) {
  const { tt } = useText();
  const id = useId();
  const [at, setAt] = useState("");
  const topic = topics.find((x) => x.id === at) ?? topics[0]!;
  return (
    <section aria-labelledby={id} className="grid min-w-0 gap-2.5" data-testid="agent-examples">
      <h3 id={id} className="text-sm font-semibold">
        {tt("agent.examples", "What you can ask")}
      </h3>
      <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby={id}>
        {topics.map((x) => (
          <button
            key={x.id}
            type="button"
            aria-pressed={x === topic}
            onClick={() => setAt(x.id)}
            className={cn(
              "flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 [&_svg]:size-3.5",
              x === topic ? "border-transparent bg-[#7c3aed] text-white" : "bg-card hover:bg-muted",
            )}
            data-testid={`agent-topic-${x.id}`}
          >
            <span aria-hidden="true">{x.icon}</span>
            {x.name}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {topic.about} {tt("agent.pick", "Choose an example to put it in the box below, and change it as you like.")}
      </p>
      <ul className="grid gap-1.5">
        {topic.examples.map((x) => (
          <li key={x}>
            <button
              type="button"
              onClick={() => onPick(x)}
              className="w-full rounded-xl border bg-card px-3 py-2 text-start text-sm outline-none hover:border-[#7c3aed]/60 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
              data-testid="agent-example"
            >
              {x}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface Props {
  name: string;
  /** What Crafty can do here. */
  about: string;
  facts: Numbers;
  /** What the numbers are of, when that isn't one board. */
  label?: string;
  brief: string;
  topics: Topic[];
  /** Questions can be asked now. */
  ready: boolean;
  onPick: (text: string) => void;
  onAsk: (kind: Question["kind"], shown: string) => void;
  children?: ReactNode;
  /** After the big buttons, before the examples. */
  more?: ReactNode;
}

export function Welcome({ name, about, facts, label, brief, topics, ready, onPick, onAsk, children, more }: Props) {
  const { tt } = useText();
  const attention = tt("agent.attention", "What needs my attention today?");
  const start = [
    { kind: "brief", text: brief, icon: <WandSparklesIcon /> },
    { kind: "attention", text: attention, icon: <SunIcon /> },
  ] as const;
  return (
    <div className="grid min-w-0 gap-5" data-testid="agent-welcome">
      <div className="grid justify-items-center gap-2 pt-2 text-center">
        <Face className="size-16" />
        <h3 className="text-xl font-semibold tracking-tight wrap-anywhere">{tt("agent.hello", "Hi {{name}}, how can I help?", { name })}</h3>
        <p className="max-w-xs text-sm text-muted-foreground">{about}</p>
      </div>
      <Counts facts={facts} label={label} />
      {children}
      {ready && (
        <>
          <div className="grid grid-cols-2 gap-2">
            {start.map((x) => (
              <button
                key={x.kind}
                type="button"
                onClick={() => onAsk(x.kind, x.text)}
                className="grid content-start gap-2 rounded-2xl border bg-linear-to-br from-[#4453c7]/10 to-[#a21caf]/10 p-3 text-start text-sm font-medium outline-none hover:border-[#7c3aed]/60 focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-5"
                data-testid={`agent-${x.kind}`}
              >
                <span className="text-[#6d28d9] dark:text-[#c4b5fd]" aria-hidden="true">
                  {x.icon}
                </span>
                {x.text}
              </button>
            ))}
          </div>
          {more}
          <Examples topics={topics} onPick={onPick} />
        </>
      )}
    </div>
  );
}
