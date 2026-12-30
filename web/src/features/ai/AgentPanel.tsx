// Crafty, the smart assistant of a board, docked beside it. It answers
// questions and prepares changes; a change happens only when the person
// confirms it. What it says is untrusted text; the numbers are the server's
// own. Conversations live in this component and in the server's memory,
// nowhere else: leaving the board, signing out or another person signing in
// ends them.
import "@/lib/i18n-extra";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Maximize2Icon, Minimize2Icon, Settings2Icon, SquarePenIcon, XIcon } from "lucide-react";
import { forget, keys, useMe } from "@/app/queries";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Failed } from "@/features/account/parts";
import { HelpLink } from "@/features/help/HelpLink";
import { useText } from "@/features/v3/text";
import { ApiError } from "@/lib/api";
import { agent, type AiWay, type Extras, type Question } from "@/lib/api-ai";
import { userZone } from "@/lib/dates";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";
import type { Offer } from "./Actions";
import { Composer } from "./Composer";
import { Face, NAME } from "./Face";
import { Options, savedChoices, saveChoices, Ways, type Saved } from "./Options";
import { COMPANY, StandIn, Unavailable, useReason, useSamePerson } from "./parts";
import { Said, type Turn } from "./Said";
import { Counts, Welcome } from "./Welcome";

/** These end the conversation at the server; the next question starts a new one. */
const ENDED = ["conversation_ended", "org_ai_off"];
/** After these, what was said isn't this person's to see any more. */
const NOT_THEIRS = ["board_access_lost", "not_found", "unauthenticated", "account_changed"];

interface Props {
  workspaceId: string;
  boardId: string;
  open: boolean;
  /** A card is open on top: the conversation waits behind it. */
  behind: boolean;
  onOpenCard: (id: string) => void;
  /** The board was changed with Crafty's help. */
  onChanged: () => void;
  onClose: () => void;
}

export default function AgentPanel({ workspaceId, boardId, open, behind, onOpenCard, onChanged, onClose }: Props) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const me = useMe().data;
  const tz = userZone();
  const [saved, setSaved] = useState<Saved>(() => savedChoices(me?.id));
  const extras: Extras = { descriptions: !!saved.descriptions, comments: !!saved.comments };
  const [turns, setTurns] = useState<Turn[]>([]);
  const [conversation, setConversation] = useState<string>();
  const [draft, setDraft] = useState("");
  const [options, setOptions] = useState(false);
  // Who answers, once the person has chosen or asked: from then on it changes
  // only when they change it, whatever is switched on or off meanwhile.
  const [chosen, setChosen] = useState<AiWay>();
  const running = useRef<AbortController | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);
  const last = turns.at(-1);
  const busy = last?.state === "waiting" || last?.state === "answering";
  const shown = open && !behind;

  const query = useQuery({
    queryKey: ["agent", me?.id, workspaceId, boardId, tz, extras, chosen],
    queryFn: () => agent.look(workspaceId, boardId, tz, extras, chosen),
    enabled: open,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    placeholderData: (before) => before,
  });
  const same = useSamePerson(query.data?.user_id);

  // The board isn't theirs any more: neither is what was said about it.
  const gone = query.error instanceof ApiError && query.error.status === 404;
  useEffect(() => {
    if (!gone) return;
    setTurns([]);
    void qc.invalidateQueries({ queryKey: keys.board(workspaceId, boardId) });
  }, [gone, qc, workspaceId, boardId]);

  // Closed, or gone with the page: the question ends at the server, too.
  useEffect(() => {
    if (!open) running.current?.abort();
  }, [open]);
  useEffect(() => () => running.current?.abort(), []);

  const close = useCallback(() => {
    onClose();
    setTimeout(() => (document.querySelector<HTMLElement>("[data-testid=ask-crafty]") ?? document.querySelector<HTMLElement>("[data-testid=board-menu]"))?.focus());
  }, [onClose]);

  // It takes the focus when it appears. Escape closes it, unless something on
  // top of it or a part of the board is using the key.
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => (box.current ?? panel.current)?.focus({ preventScroll: true }));
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const at = document.activeElement;
      if (at === document.body || panel.current?.contains(at)) close();
    };
    document.addEventListener("keydown", key);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("keydown", key);
    };
  }, [shown, close]);

  const change = (id: string, f: (t: Turn) => Turn) => setTurns((all) => all.map((x) => (x.id === id ? f(x) : x)));
  const offer = (turn: string, id: string, next: Partial<Offer>) => change(turn, (x) => ({ ...x, offers: x.offers.map((o) => (o.id === id ? { ...o, ...next } : o)) }));

  function keep(next: Saved) {
    setSaved((s) => ({ ...s, ...next }));
    saveChoices(me?.id, next);
  }
  function startAnew() {
    running.current?.abort();
    setTurns([]);
    setConversation(undefined);
  }
  function choose(way: AiWay) {
    startAnew();
    setChosen(way);
    keep({ way });
  }

  const data = same && !gone ? query.data : undefined;
  const own = data?.personal;
  const claude = data?.organization;
  // What they chose last time, where that still works.
  const before = saved.way === "claude_api" ? !!claude : !!own?.available && own.connected;
  const way = chosen ?? (saved.way && before ? saved.way : (data?.provider ?? null));
  const ready = way === "claude_api" ? !!claude : !!way && !!own?.available && own.connected && own.credits_ok;
  const madeUp = way === "claude_api" ? claude?.stand_in : own?.stand_in;

  async function ask(kind: Question["kind"], question: string) {
    if (busy || !me || !way) return;
    const id = crypto.randomUUID();
    const typed = kind === "question";
    const stop = new AbortController();
    running.current = stop;
    setChosen(way);
    setOptions(false);
    setTurns((all) => [...all, { id, way, question, text: "", sources: new Map(), left_out: 0, offers: [], next: [], state: "waiting" }]);
    if (typed) setDraft("");
    let started: string | undefined;
    let code: string | undefined;
    try {
      const q: Question = { request_id: id, signed_in_as: me.id, provider: way, conversation, kind, tz, ...extras, ...(typed ? { text: question } : {}) };
      await agent.ask(workspaceId, boardId, q, stop.signal, (line) => {
        if (line.type === "data") {
          started = line.conversation;
          change(id, (x) => ({ ...x, sources: new Map(line.sources.map((s) => [s.ref, s])), left_out: line.left_out, facts: typed ? undefined : line.facts }));
        } else if (line.type === "model") change(id, (x) => ({ ...x, model: line.name }));
        else if (line.type === "text") change(id, (x) => ({ ...x, state: "answering", text: x.text + line.text }));
        else if (line.type === "action") {
          change(id, (x) => ({ ...x, state: "answering", offers: [...x.offers, { ...line, state: "open" }] }));
        } else if (line.type === "next") change(id, (x) => ({ ...x, next: line.questions }));
        else if (line.type === "stopped") code = line.code;
      });
    } catch (err) {
      code = stop.signal.aborted ? "stopped" : err instanceof ApiError ? err.code : "interrupted";
    }
    if (running.current === stop) running.current = null;
    if (!code) {
      setConversation(started);
      change(id, (x) => ({ ...x, state: "done" }));
      return;
    }
    if (NOT_THEIRS.includes(code)) {
      setTurns([]);
      setConversation(undefined);
      setDraft("");
      if (code === "unauthenticated" || code === "account_changed") {
        forget(qc);
        void qc.invalidateQueries({ queryKey: keys.me });
      } else void qc.invalidateQueries({ queryKey: keys.board(workspaceId, boardId) });
      return;
    }
    if (ENDED.includes(code)) setConversation(undefined);
    change(id, (x) => ({ ...x, state: "stopped", code }));
    // Theirs to send again, or not.
    if (typed) setDraft((d) => d || question);
    void query.refetch();
  }

  /** The person confirmed these, in this order. The first one that fails ends it: the others may need it. */
  async function act(turn: string, ids: string[]) {
    for (const id of ids) {
      offer(turn, id, { state: "running", result: undefined });
      try {
        const result = await agent.act(workspaceId, boardId, id);
        offer(turn, id, { state: result.ok ? "done" : "failed", result });
        if (result.ok) onChanged();
        else return;
      } catch (err) {
        const code = err instanceof ApiError ? err.code : "network";
        offer(turn, id, code === "action_done" ? { state: "done" } : { state: "failed", result: { ok: false, code } });
        if (code !== "action_done") return;
      }
    }
    void query.refetch();
  }

  if (!shown) return null;
  const wide = !!saved.wide;
  const icon = "size-9 pointer-coarse:size-11";
  const setup = data && own && (
    <>
      {way && madeUp && <StandIn who={COMPANY[way]} />}
      {!way && own.available && claude && <Ways data={data} way={way} onChoose={choose} disabled={busy} />}
      {way === "claude_api" && !claude ? (
        <Gone onOptions={() => setOptions(true)} />
      ) : way === "chatgpt_plan" && own.reason ? (
        <Unavailable code={own.reason} />
      ) : way === "chatgpt_plan" && !own.connected ? (
        <Setup
          text={tt("agent.connect", "To ask questions, connect your own ChatGPT plan. It’s optional: everything else in Kanban Craft works without it.")}
          link={tt("agent.toConnect", "Set it up in My account")}
        />
      ) : way === "chatgpt_plan" && !own.credits_ok ? (
        <Setup
          text={tt("agent.credits", "Your plan is connected. Before the first question, decide whether questions may also use ChatGPT credits you bought.")}
          link={tt("agent.toCredits", "Decide in My account")}
        />
      ) : null}
    </>
  );
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label={NAME}
      className={cn(
        "fixed inset-0 z-40 flex animate-in flex-col overflow-hidden bg-background text-foreground shadow-2xl shadow-violet-950/20 outline-none fade-in slide-in-from-bottom-4 motion-reduce:animate-none sm:inset-y-3 sm:start-auto sm:end-3 sm:rounded-2xl sm:border print:hidden",
        wide ? "sm:w-[min(46rem,calc(100vw-1.5rem))]" : "sm:w-[26.5rem]",
      )}
      data-testid="agent-panel"
    >
      <header className="flex items-center gap-2.5 border-b bg-linear-to-r from-[#4453c7]/12 via-[#7c3aed]/12 to-[#a21caf]/12 py-2 ps-3 pe-1.5">
        <Face busy={busy} />
        <div className="min-w-0 flex-1">
          <h2 className="leading-tight font-semibold">{NAME}</h2>
          <p className="truncate text-xs text-muted-foreground">{tt("agent.descriptor", "Kanban Craft Smart Assistant")}</p>
        </div>
        {turns.length > 0 && (
          <Button variant="ghost" size="icon" className={icon} onClick={() => (startAnew(), setOptions(false))} aria-label={tt("agent.new", "New conversation")} title={tt("agent.new", "New conversation")} data-testid="agent-new">
            <SquarePenIcon aria-hidden="true" />
          </Button>
        )}
        <Button variant="ghost" size="icon" className={icon} aria-pressed={options} disabled={!data} onClick={() => setOptions(!options)} aria-label={tt("agent.options", "Crafty’s settings")} title={tt("agent.options", "Crafty’s settings")} data-testid="agent-settings">
          <Settings2Icon aria-hidden="true" />
        </Button>
        <Button variant="ghost" size="icon" className={cn(icon, "max-sm:hidden")} aria-pressed={wide} onClick={() => keep({ wide: !wide })} aria-label={tt("agent.wide", "Wide window")} title={tt("agent.wide", "Wide window")} data-testid="agent-wide">
          {wide ? <Minimize2Icon aria-hidden="true" /> : <Maximize2Icon aria-hidden="true" />}
        </Button>
        <Button variant="ghost" size="icon" className={icon} onClick={close} aria-label={tt("agent.close", "Close Crafty")} data-testid="agent-close">
          <XIcon aria-hidden="true" />
        </Button>
      </header>
      <div className="@container grid min-h-0 flex-1 [container-type:size] content-start gap-4 overflow-y-auto p-4" data-testid="agent-body">
        {query.error && !data && <Failed error={query.error} onRetry={() => void query.refetch()} />}
        {!query.error && !data && (
          <div role="status" aria-label={t("app.loading")} className="grid gap-3">
            <Skeleton className="mx-auto size-16 rounded-2xl" />
            <Skeleton className="h-16" />
            <Skeleton className="h-28" />
          </div>
        )}
        {data && own && options && (
          <Options
            data={data}
            way={way}
            extras={extras}
            disabled={busy}
            talking={turns.length > 0}
            onWay={choose}
            onExtras={(x) => {
              startAnew();
              keep(x);
            }}
            onBack={() => setOptions(false)}
          />
        )}
        {data && own && !options && turns.length === 0 && (
          <>
            <Welcome
              name={me?.display_name.split(" ")[0] ?? ""}
              facts={data.facts}
              canEdit={data.can_edit}
              ready={ready}
              onPick={(x) => {
                setDraft(x);
                box.current?.focus();
              }}
              onAsk={(kind, text) => void ask(kind, text)}
            >
              {setup}
            </Welcome>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <p className="min-w-0 flex-1 basis-48">{tt("agent.counted", "Counted by Kanban Craft in your time zone, {{zone}}.", { zone: data.facts.time_zone.replaceAll("_", " ") })}</p>
              <HelpLink to="crafty" about={NAME} />
            </div>
          </>
        )}
        {turns.length > 0 && (
          // Kept while the settings are open, so that nothing scrolls away.
          <div className={cn("grid min-w-0 gap-5", options && "hidden")}>
            {data && !ready && (
              <>
                <Counts facts={data.facts} />
                {setup}
              </>
            )}
            {data && ready && way && madeUp && <StandIn who={COMPANY[way]} />}
            <ol className="grid min-w-0 gap-6" data-testid="agent-turns" aria-label={tt("agent.conversation", "Conversation")}>
              {turns.map((x) => (
                <Said
                  key={x.id}
                  turn={x}
                  workspaceId={workspaceId}
                  boardId={boardId}
                  onOpenCard={onOpenCard}
                  onDo={(ids) => void act(x.id, ids)}
                  onDrop={(id) => offer(x.id, id, { state: "dropped" })}
                />
              ))}
            </ol>
          </div>
        )}
      </div>
      {data && way && ready && !options && (
        <Composer
          box={box}
          data={data}
          way={way}
          draft={draft}
          onDraft={setDraft}
          busy={busy}
          talking={turns.length > 0}
          next={last?.state === "done" ? last.next : []}
          onStop={() => running.current?.abort()}
          onAsk={(kind, text) => void ask(kind, text)}
          onOptions={() => setOptions(true)}
        />
      )}
      <p role="status" className="sr-only" data-testid="agent-status">
        {last?.state === "waiting" && tt("agent.reading", "Reading the board…")}
        {last?.state === "answering" && tt("agent.answering", "The answer is coming in.")}
        {last?.state === "done" && tt("agent.complete", "The answer is complete.")}
      </p>
    </aside>
  );
}

function Setup({ text, link }: { text: string; link: string }) {
  return (
    <div className="grid gap-3 rounded-xl border bg-card p-3 text-sm" data-testid="agent-setup">
      <p>{text}</p>
      <Link to="/account/ai" className={buttonVariants({ className: "h-10 justify-self-start pointer-coarse:h-11" })}>
        {link}
      </Link>
    </div>
  );
}

/** It was switched off for this workspace while the panel was open. */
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
