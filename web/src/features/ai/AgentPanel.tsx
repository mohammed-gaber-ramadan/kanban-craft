// Crafty, the smart assistant of a board, docked beside it. It answers
// questions and prepares changes; a change happens only when the person
// confirms it. What it says is untrusted text; the numbers are the server's
// own. Conversations live in this component and in the server's memory,
// nowhere else: leaving the board, signing out or another person signing in
// ends them.
import "@/lib/i18n-extra";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { keys, useMe } from "@/app/queries";
import { Failed } from "@/features/account/parts";
import { HelpLink } from "@/features/help/HelpLink";
import { useText } from "@/features/v3/text";
import { ApiError } from "@/lib/api";
import { agent, type AiWay, type Extras } from "@/lib/api-ai";
import { userZone } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { Composer } from "./Composer";
import { NAME } from "./Face";
import { Frame, Loading, StatusLine } from "./Frame";
import { Options, Sent } from "./Options";
import { COMPANY, StandIn, useSamePerson } from "./parts";
import { Said } from "./Said";
import { Setup } from "./Setup";
import { useTalk, useWay, type What } from "./talk";
import { Counts, useBoardTopics, Welcome } from "./Welcome";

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
  const { tt } = useText();
  const qc = useQueryClient();
  const me = useMe().data;
  const tz = userZone();
  const { saved, keep, chosen, setChosen, pick } = useWay(me?.id);
  const extras: Extras = { descriptions: !!saved.descriptions, comments: !!saved.comments };
  const talk = useTalk();
  const { turns, setTurns, draft, setDraft, last, busy, offer, stop, startAnew } = talk;
  const [options, setOptions] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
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
  }, [gone, setTurns, qc, workspaceId, boardId]);

  // Closed: the question ends at the server, too.
  useEffect(() => {
    if (!open) stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const close = useCallback(() => {
    onClose();
    setTimeout(() => (document.querySelector<HTMLElement>("[data-testid=ask-crafty]") ?? document.querySelector<HTMLElement>("[data-testid=board-menu]"))?.focus());
  }, [onClose]);

  function choose(way: AiWay) {
    startAnew();
    setChosen(way);
    keep({ way });
  }

  const data = same && !gone ? query.data : undefined;
  const own = data?.personal;
  const { way, ready, madeUp } = pick(data);
  const topics = useBoardTopics(!!data?.can_edit);

  function ask(what: What, question: string) {
    if (busy || !me || !way) return;
    setChosen(way);
    setOptions(false);
    void talk.ask(what, question, {
      me,
      way,
      send: (q, signal, on) => agent.ask(workspaceId, boardId, { ...q, ...extras }, signal, on),
      onLost: () => void qc.invalidateQueries({ queryKey: keys.board(workspaceId, boardId) }),
      onStopped: () => void query.refetch(),
    });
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
  const setup = data && own && <Setup data={data} way={way} madeUp={madeUp} busy={busy} onChoose={choose} onOptions={() => setOptions(true)} />;
  return (
    <Frame
      about={tt("agent.descriptor", "Kanban Craft Smart Assistant")}
      busy={busy}
      talking={turns.length > 0}
      options={options}
      ready={!!data}
      wide={!!saved.wide}
      box={box}
      onNew={() => (startAnew(), setOptions(false))}
      onOptions={() => setOptions(!options)}
      onWide={() => keep({ wide: !saved.wide })}
      onClose={close}
      footer={
        <>
          {data && way && ready && !options && (
            <Composer
              box={box}
              label={tt("agent.ask", "Ask about this board")}
              placeholder={data.can_edit ? tt("agent.askOrDo", "Ask, or tell me what to change…") : tt("agent.ask", "Ask about this board")}
              topics={topics}
              sent={data.sent}
              way={way}
              draft={draft}
              onDraft={setDraft}
              busy={busy}
              talking={turns.length > 0}
              next={last?.state === "done" ? last.next : []}
              onStop={stop}
              onAsk={(text) => ask({ kind: "question" }, text)}
              onOptions={() => setOptions(true)}
            />
          )}
          <StatusLine state={last?.state} reading={tt("agent.reading", "Reading the board…")} />
        </>
      }
    >
      {query.error && !data && <Failed error={query.error} onRetry={() => void query.refetch()} />}
      {!query.error && !data && <Loading />}
      {data && own && options && (
        <Options data={data} way={way} disabled={busy} onWay={choose} onBack={() => setOptions(false)}>
          {way && (
            <Sent
              data={data}
              way={way}
              extras={extras}
              disabled={busy}
              talking={turns.length > 0}
              onExtras={(x) => {
                startAnew();
                keep(x);
              }}
            />
          )}
        </Options>
      )}
      {data && own && !options && turns.length === 0 && (
        <>
          <Welcome
            name={me?.display_name.split(" ")[0] ?? ""}
            about={
              data.can_edit
                ? tt("agent.helloEdit", "I know this board. Ask me anything about it, or tell me what to change.")
                : tt("agent.helloView", "I know this board. Ask me anything about it. Changing it needs the right to edit.")
            }
            facts={data.facts}
            brief={tt("agent.brief", "Brief me on this board")}
            topics={topics}
            ready={ready}
            onPick={(x) => {
              setDraft(x);
              box.current?.focus();
            }}
            onAsk={(kind, text) => ask({ kind }, text)}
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
                where={{ workspaceId, boardId, onOpenCard }}
                onDo={(ids) => void act(x.id, ids)}
                onDrop={(id) => offer(x.id, id, { state: "dropped" })}
                onAgain={ready && x === last && !busy ? () => ask(x.what, x.question) : undefined}
              />
            ))}
          </ol>
        </div>
      )}
    </Frame>
  );
}
