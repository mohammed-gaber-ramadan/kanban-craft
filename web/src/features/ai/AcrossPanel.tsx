// Crafty for several boards and workspaces at once, opened from Home and My
// work (ADR-0046). It only reads. What a question is about is always on screen
// and can be changed; changing it starts a new conversation. Opening something
// from an answer puts the conversation aside, and one click brings it back,
// after the server has said again what this person may still see.
import "@/lib/i18n-extra";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleAlertIcon, FileTextIcon, InfoIcon, ListFilterIcon, XIcon } from "lucide-react";
import { useMe } from "@/app/queries";
import { Button } from "@/components/ui/button";
import { Failed } from "@/features/account/parts";
import { HelpLink } from "@/features/help/HelpLink";
import { scopeText } from "@/features/home/words";
import { useText } from "@/features/v3/text";
import { across, type AcrossState, type AiWay, type Report, type Scope } from "@/lib/api-ai";
import { userZone } from "@/lib/dates";
import { matchPath, navigate, usePath } from "@/lib/router";
import { cn } from "@/lib/utils";
import { useAcrossTopics, useReportNames } from "./acrossTopics";
import { Composer } from "./Composer";
import type { Opening } from "./door";
import { Face, NAME } from "./Face";
import { Frame, Loading, StatusLine } from "./Frame";
import { Exactly, Options, OrgTerms } from "./Options";
import { COMPANY, StandIn, useSamePerson } from "./parts";
import { ReportsDialog } from "./ReportsDialog";
import { Said } from "./Said";
import { sameScope, ScopePicker } from "./ScopePicker";
import { Setup } from "./Setup";
import { useTalk, useWay, type What } from "./talk";
import { Counts, Welcome } from "./Welcome";

/** Why there is a new conversation. */
type Notice = "changed" | "lost" | "forgotten";

export default function AcrossPanel({ opening }: { opening: Opening }) {
  const { tt } = useText();
  const me = useMe().data;
  const tz = userZone();
  const onBoard = !!matchPath("/w/:w/b/:b", usePath().replace(/\/c\/[^/?]+/, ""));
  const { saved, keep, chosen, setChosen, pick } = useWay(me?.id);
  const talk = useTalk();
  const { turns, conversation, setConversation, draft, setDraft, last, busy, stop, startAnew } = talk;
  const [open, setOpen] = useState(true);
  const [view, setView] = useState<"talk" | "options" | "scope">("talk");
  const [scope, setScope] = useState<Scope>(opening.scope);
  const [notice, setNotice] = useState<Notice>();
  const [reports, setReports] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  // What had the focus before; it gets it back.
  const from = useRef<Element | null>(null);
  const waiting = useRef<Opening["ask"]>(undefined);
  /** The boards this conversation has talked about. */
  const known = useRef(new Set<string>());

  const text = view === "options" ? draft.trim() : "";
  const query = useQuery({
    queryKey: ["across", me?.id, tz, scope, chosen, conversation, text],
    queryFn: () => across.look({ tz, scope, text, provider: chosen, conversation }),
    enabled: open,
    staleTime: 0,
    gcTime: 0,
    // Who may see what can change while it is open.
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    placeholderData: (before) => before,
  });
  // What is new is at the top, above whatever was read last.
  const top = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (notice) top.current?.scrollIntoView({ block: "end" });
  }, [notice]);
  const same = useSamePerson(query.data?.user_id);
  const data = same ? query.data : undefined;
  const { way, ready: connected, madeUp } = pick(data);
  const nothing = !!data && data.covers.length === 0;
  const ready = connected && !nothing;
  const topics = useAcrossTopics(scope.mine);
  const names = useReportNames();
  const about = scopeText(tt, scope, data?.places);

  const choose = (next: Scope, why: Notice = "changed") => {
    if (sameScope(next, scope)) return;
    if (turns.length > 0) setNotice(why);
    startAnew();
    setScope(next);
  };

  // Opened, or opened again with something else.
  useEffect(() => {
    from.current = document.activeElement;
    setOpen(true);
    setView(opening.choose ? "scope" : "talk");
    setNotice(undefined);
    choose(opening.scope);
    waiting.current = opening.ask;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening]);

  // Something they can't open any more was part of this conversation: it goes.
  const fresh = data && !query.isPlaceholderData ? data : undefined;
  useEffect(() => {
    if (!fresh || turns.length === 0) return;
    const there = new Set(fresh.places.flatMap((p) => p.boards.map((b) => b.id)));
    if ([...known.current].some((id) => !there.has(id))) {
      known.current.clear();
      startAnew();
      setNotice("lost");
    } else if (conversation && !fresh.conversation && !busy) {
      setConversation(undefined);
      setNotice("forgotten");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh]);
  useEffect(() => {
    if (turns.length === 0) known.current.clear();
  }, [turns.length]);

  const ask = (what: What, question: string) => {
    if (busy || !me || !way || !data || nothing) return;
    data.covers.forEach((id) => known.current.add(id));
    setChosen(way);
    setView("talk");
    setNotice(undefined);
    if (!saved.across) keep({ across: true });
    void talk.ask(what, question, {
      me,
      way,
      send: (q, signal, on) => across.ask({ ...q, scope }, signal, on),
      onLost: () => {
        setNotice("lost");
        void query.refetch();
      },
      onStopped: () => void query.refetch(),
    });
  };

  // The question they came with. The first one ever waits in the box, beside
  // what it would send and to whom.
  useEffect(() => {
    const q = waiting.current;
    if (!q || !fresh || busy) return;
    waiting.current = undefined;
    if (ready && saved.across) ask(q.what, q.text);
    else {
      setDraft(q.text);
      box.current?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh, opening]);

  const putAside = useCallback(() => {
    setOpen(false);
    setReports(false);
  }, []);
  const close = () => {
    stop();
    putAside();
    const back = from.current;
    setTimeout(() => (back instanceof HTMLElement && back !== document.body && back.isConnected ? back : document.getElementById("main"))?.focus());
  };
  const onGo = (address: string) => {
    putAside();
    navigate(address);
  };

  if (!open) {
    if (turns.length === 0) return null;
    return (
      <div
        className={cn("fixed end-4 z-30 flex max-w-[calc(100vw-2rem)] items-center gap-0.5 rounded-full border bg-popover p-1 text-popover-foreground shadow-lg shadow-violet-900/20 print:hidden", onBoard ? "bottom-20" : "bottom-4")}
        data-testid="across-return"
      >
        <button
          type="button"
          className="flex min-h-9 min-w-0 items-center gap-2 rounded-full ps-1 pe-2 text-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
          onClick={() => {
            from.current = null;
            setOpen(true);
          }}
          data-testid="across-back"
        >
          <Face className="size-7" busy={busy} />
          <span className="truncate">{tt("across.back", "Back to your conversation")}</span>
        </button>
        <Button
          variant="ghost"
          size="icon"
          className="size-9 rounded-full pointer-coarse:size-11"
          aria-label={tt("across.end", "End this conversation")}
          title={tt("across.end", "End this conversation")}
          onClick={() => {
            startAnew();
            document.getElementById("main")?.focus();
          }}
          data-testid="across-end"
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
    );
  }

  const onWay = (next: AiWay) => {
    startAnew();
    setChosen(next);
    keep({ way: next });
  };
  const setup = data && <Setup data={data} way={way} madeUp={madeUp} busy={busy} onChoose={onWay} onOptions={() => setView("options")} />;
  const label = tt("across.counts", "These boards in numbers");
  const reading = tt("across.reading", "Reading the boards…");
  return (
    <Frame
      about={tt("across.descriptor", "Across your boards · only reads")}
      busy={busy}
      talking={turns.length > 0}
      options={view === "options"}
      ready={!!data}
      wide={!!saved.wide}
      box={box}
      onNew={() => {
        startAnew();
        setNotice(undefined);
        setView("talk");
      }}
      onOptions={() => setView(view === "options" ? "talk" : "options")}
      onWide={() => keep({ wide: !saved.wide })}
      onClose={close}
      footer={
        <>
          {data && view === "talk" && (
            <ScopeLine about={about} data={data} bare={!(way && connected)} onChoose={() => setView("scope")} />
          )}
          {data && way && connected && view === "talk" && (
            <Composer
              box={box}
              label={tt("across.ask", "Ask about your work")}
              placeholder={tt("across.ask", "Ask about your work")}
              topics={topics}
              sent={data.sent}
              off={nothing}
              way={way}
              draft={draft}
              onDraft={setDraft}
              busy={busy}
              talking={turns.length > 0}
              next={last?.state === "done" ? last.next : []}
              onStop={stop}
              onAsk={(q) => ask({ kind: "question" }, q)}
              onOptions={() => setView("options")}
            />
          )}
          <StatusLine state={last?.state} reading={reading} />
        </>
      }
    >
      {query.error && !data && <Failed error={query.error} onRetry={() => void query.refetch()} />}
      {!query.error && !data && <Loading />}
      {data && view === "scope" && (
        <ScopePicker
          scope={scope}
          places={data.places}
          organization={way === "claude_api"}
          talking={turns.length > 0}
          onChoose={(next) => {
            choose(next);
            setView("talk");
          }}
          onBack={() => setView("talk")}
        />
      )}
      {data && view === "options" && (
        <Options data={data} way={way} disabled={busy} onWay={onWay} onBack={() => setView("talk")}>
          {way && <SentAcross data={data} way={way} />}
        </Options>
      )}
      {data && view === "talk" && notice && (
        <div className="relative">
          <span ref={top} className="absolute -top-4" aria-hidden="true" />
          <NoticeLine notice={notice} />
        </div>
      )}
      {data && view === "talk" && turns.length === 0 && (
        <>
          <Welcome
            name={me?.display_name.split(" ")[0] ?? ""}
            about={tt("across.hello", "I can look across the boards you choose: brief you, compare projects, find risks and write reports. I change nothing here.")}
            facts={data.facts}
            label={label}
            brief={scope.mine ? tt("across.briefMine", "Brief me on my work") : tt("across.brief", "Brief me on all my projects")}
            topics={topics}
            ready={ready}
            onPick={(x) => {
              setDraft(x);
              box.current?.focus();
            }}
            onAsk={(kind, q) => ask({ kind }, q)}
            more={
              <section aria-label={tt("across.reports", "Reports to copy")} className="grid gap-2">
                <h3 className="text-sm font-semibold">{tt("across.reports", "Reports to copy")}</h3>
                <div className="flex flex-wrap gap-1.5">
                  {(Object.keys(names) as Report[]).map((r) => (
                    <button
                      key={r}
                      type="button"
                      className="h-8 rounded-full border bg-card px-3 text-xs font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11"
                      onClick={() => ask({ kind: "report", report: r }, names[r])}
                      data-testid={`across-report-${r}`}
                    >
                      {names[r]}
                    </button>
                  ))}
                </div>
              </section>
            }
          >
            {nothing ? <Nothing data={data} onChoose={() => setView("scope")} /> : setup}
          </Welcome>
          <Button variant="outline" className="h-10 justify-self-start pointer-coarse:h-11" onClick={() => setReports(true)} data-testid="across-plain-reports">
            <FileTextIcon aria-hidden="true" />
            {tt("across.plain", "Reports without AI")}
          </Button>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <p className="min-w-0 flex-1 basis-48">{tt("agent.counted", "Counted by Kanban Craft in your time zone, {{zone}}.", { zone: data.facts.time_zone.replaceAll("_", " ") })}</p>
            <HelpLink to="crafty?at=across" about={NAME} />
          </div>
        </>
      )}
      {turns.length > 0 && (
        // Kept while the settings are open, so that nothing scrolls away.
        <div className={cn("grid min-w-0 gap-5", view !== "talk" && "hidden")}>
          {data && !ready && (
            <>
              <Counts facts={data.facts} label={label} />
              {nothing ? <Nothing data={data} onChoose={() => setView("scope")} /> : setup}
            </>
          )}
          {data && ready && way && madeUp && <StandIn who={COMPANY[way]} />}
          <ol className="grid min-w-0 gap-6" data-testid="agent-turns" aria-label={tt("agent.conversation", "Conversation")}>
            {turns.map((x) => (
              <Said key={x.id} turn={x} where={{ onGo }} label={label} reading={reading} onAgain={ready && x === last && !busy ? () => ask(x.what, x.question) : undefined} />
            ))}
          </ol>
        </div>
      )}
      {reports && data && <ReportsDialog scope={scope} onClose={() => setReports(false)} />}
    </Frame>
  );
}

/** What the questions are about, and what of it can't be part of them. */
function ScopeLine({ about, data, bare, onChoose }: { about: string; data: AcrossState; /** Nothing else below. */ bare: boolean; onChoose: () => void }) {
  const { tt } = useText();
  const out = data.places.filter((p) => data.excluded.includes(p.id)).map((p) => p.name);
  return (
    <div className={cn("grid gap-1 border-t bg-background px-3 pt-2", bare && "pb-3")}>
      <button
        type="button"
        onClick={onChoose}
        className="flex h-8 max-w-full min-w-0 items-center gap-1.5 justify-self-start rounded-full border bg-card px-3 text-xs font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11"
        data-testid="across-scope"
      >
        <ListFilterIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{tt("scope.label", "Scope: {{scope}}", { scope: about })}</span>
      </button>
      {out.length > 0 && (
        <p className="px-1 text-xs text-muted-foreground" data-testid="across-excluded">
          {tt("across.excluded", "Left out, as Organization Claude isn’t allowed there: {{names}}", { names: out.join(", ") })}
        </p>
      )}
      {data.missing > 0 && (
        <p className="px-1 text-xs text-muted-foreground" data-testid="across-missing">
          {tt("across.missing", "{{count}} of the chosen boards and workspaces aren’t available to you any more.", { one: "{{count}} of the chosen boards and workspaces isn’t available to you any more.", count: data.missing })}
        </p>
      )}
    </div>
  );
}

function NoticeLine({ notice }: { notice: Notice }) {
  const { tt } = useText();
  return (
    <p role="status" className="flex items-start gap-2 rounded-xl border bg-muted/40 p-3 text-sm" data-testid="across-notice" data-notice={notice}>
      <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      {notice === "changed"
        ? tt("across.changed", "You changed what this is about, so a new conversation has started. Nothing of the last one goes along.")
        : notice === "lost"
          ? tt("across.lost", "What you can open has changed, so the last conversation was closed.")
          : tt("across.forgotten", "This conversation has ended. You can still read it; your next question starts a new one.")}
    </p>
  );
}

/** There is nothing to ask about: why, and what to do. */
function Nothing({ data, onChoose }: { data: AcrossState; onChoose: () => void }) {
  const { tt } = useText();
  const boards = data.places.reduce((n, p) => n + p.boards.length, 0);
  return (
    <div className="grid justify-items-start gap-2 rounded-xl border bg-muted/40 p-3 text-sm" data-testid="across-nothing">
      <p className="flex items-start gap-2">
        <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {data.places.length === 0
          ? tt("across.noWorkspace", "You aren’t in a workspace yet. Create one on Home, or ask somebody to invite you.")
          : boards === 0
            ? tt("across.noBoard", "There is no board you can open yet. Once there is one, Crafty can tell you about it.")
            : data.excluded.length > 0
              ? tt("across.notAllowed", "Organization Claude isn’t allowed in the workspaces of this choice. Choose others, or ask an administrator of this installation.")
              : tt("across.nothing", "There is nothing to look at in this choice. Choose other boards or workspaces.")}
      </p>
      {boards > 0 && (
        <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={onChoose}>
          {tt("across.change", "Change the scope")}
        </Button>
      )}
    </div>
  );
}

/** What a question about several boards sends, to whom, before it is sent. */
function SentAcross({ data, way }: { data: AcrossState; way: AiWay }) {
  const { tt } = useText();
  const title = tt("agent.scope", "What is sent");
  const on = data.places.flatMap((p) => p.boards.filter((b) => data.covers.includes(b.id)).map((b) => ({ ...b, place: p.name })));
  return (
    <section aria-label={title} className="grid min-w-0 gap-2 text-sm" data-testid="agent-scope">
      <h4 className="font-medium">{title}</h4>
      <p>
        {tt("across.sends", "Each question sends {{who}} the numbers of {{boards}} boards and the {{count}} cards that matter most: titles, lists, dates, priorities, labels, estimates, logged time and names of people on them.", {
          one: "Each question sends {{who}} the numbers of {{boards}} boards and {{count}} card: its title, list, dates, priority, labels, estimate, logged time and names of people on it.",
          count: data.sent,
          boards: on.length,
          who: COMPANY[way],
        })}{" "}
        {tt("across.sendsToo", "Your checklist items, what was completed in the last 14 days and what changed since yesterday go along.")}
        {data.left_out > 0 && ` ${tt("agent.leftOut", "Cards that don’t fit and are left out: {{n}}.", { n: data.left_out })}`}
      </p>
      <p className="text-xs text-muted-foreground">{tt("across.never", "Never sent: descriptions, comments, files, email addresses, custom fields, boards you can’t open or didn’t choose, and what looks like a password or key.")}</p>
      <OrgTerms data={data} way={way} />
      <details className="min-w-0">
        <summary className="w-fit cursor-pointer rounded underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-2" data-testid="across-boards">
          {tt("across.which", "See which boards")}
        </summary>
        <ul className="mt-2 grid max-h-48 gap-1 overflow-y-auto rounded border bg-background p-2 text-xs" tabIndex={0} aria-label={tt("across.which", "See which boards")}>
          {on.map((b) => (
            <li key={b.id} dir="auto">
              {b.title} <span className="text-muted-foreground">· {b.place}</span>
            </li>
          ))}
        </ul>
      </details>
      <Exactly text={data.text} />
    </section>
  );
}
