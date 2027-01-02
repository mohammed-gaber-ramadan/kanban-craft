// A conversation with Crafty, about one board or about several: what was asked
// and answered, and the one question that is running. It lives in the page and
// in the server's memory, nowhere else. What it says is untrusted text; the
// numbers and the things it can name are the server's own.
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { forget, keys } from "@/app/queries";
import { ApiError, type User } from "@/lib/api";
import type { AgentLine, AiWay, Asked, WaysData } from "@/lib/api-ai";
import { userZone } from "@/lib/dates";
import type { Offer } from "./Actions";
import { savedChoices, saveChoices, type Saved } from "./Options";
import type { Turn } from "./Said";

/** These end the conversation at the server; the next question starts a new one. */
const ENDED = ["conversation_ended", "org_ai_off", "scope_changed"];
/** After these, what was said isn't this person's to see any more. */
const NOT_THEIRS = ["board_access_lost", "not_found", "unauthenticated", "account_changed"];

interface Talk {
  me: User | undefined;
  /** Who answers the next question. */
  way: AiWay | null;
  send: (q: Asked, signal: AbortSignal, on: (line: AgentLine) => void) => Promise<void>;
  /** They can't see (all of) this any more. */
  onLost: () => void;
  /** A question is over, and didn't get its answer. */
  onStopped: () => void;
}

export type What = Pick<Asked, "kind" | "report">;

/** Everything about the conversation except who it is with. */
export function useTalk() {
  const qc = useQueryClient();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [conversation, setConversation] = useState<string>();
  const [draft, setDraft] = useState("");
  const running = useRef<AbortController | null>(null);
  const last = turns.at(-1);
  const busy = last?.state === "waiting" || last?.state === "answering";

  // Gone with the page: the question ends at the server, too.
  useEffect(() => () => running.current?.abort(), []);

  const change = (id: string, f: (t: Turn) => Turn) => setTurns((all) => all.map((x) => (x.id === id ? f(x) : x)));
  const offer = (turn: string, id: string, next: Partial<Offer>) => change(turn, (x) => ({ ...x, offers: x.offers.map((o) => (o.id === id ? { ...o, ...next } : o)) }));
  const stop = () => running.current?.abort();
  const startAnew = () => {
    stop();
    setTurns([]);
    setConversation(undefined);
  };

  async function ask(what: What, question: string, { me, way, send, onLost, onStopped }: Talk) {
    if (busy || !me || !way) return;
    const id = crypto.randomUUID();
    const typed = what.kind === "question";
    const stopper = new AbortController();
    running.current = stopper;
    setTurns((all) => [...all, { id, way, what, question, text: "", sources: new Map(), left_out: 0, offers: [], next: [], state: "waiting" }]);
    if (typed) setDraft((d) => (d.trim() === question ? "" : d));
    let started: string | undefined;
    let code: string | undefined;
    try {
      const q: Asked = { request_id: id, signed_in_as: me.id, provider: way, conversation, tz: userZone(), ...what, ...(typed ? { text: question } : {}) };
      await send(q, stopper.signal, (line) => {
        if (line.type === "data") {
          started = line.conversation;
          change(id, (x) => ({ ...x, sources: new Map(line.sources.map((s) => [s.ref, s])), left_out: line.left_out, facts: what.kind === "brief" || what.kind === "attention" ? line.facts : undefined }));
        } else if (line.type === "model") change(id, (x) => ({ ...x, model: line.name }));
        else if (line.type === "text") change(id, (x) => ({ ...x, state: "answering", text: x.text + line.text }));
        else if (line.type === "action") {
          change(id, (x) => ({ ...x, state: "answering", offers: [...x.offers, { ...line, state: "open" }] }));
        } else if (line.type === "read_only") change(id, (x) => ({ ...x, readOnly: true }));
        else if (line.type === "next") change(id, (x) => ({ ...x, next: line.questions }));
        else if (line.type === "stopped") code = line.code;
      });
    } catch (err) {
      code = stopper.signal.aborted ? "stopped" : err instanceof ApiError ? err.code : "interrupted";
    }
    if (running.current === stopper) running.current = null;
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
      } else onLost();
      return;
    }
    if (ENDED.includes(code)) setConversation(undefined);
    change(id, (x) => ({ ...x, state: "stopped", code }));
    // Theirs to send again, or not.
    if (typed) setDraft((d) => d || question);
    onStopped();
  }

  return { turns, setTurns, conversation, setConversation, draft, setDraft, last, busy, ask, stop, startAnew, offer };
}

/** Who answers: what the person chose, as long as that is there; never swapped for something else. */
export function useWay(user: string | undefined) {
  const [saved, setSaved] = useState<Saved>(() => savedChoices(user));
  // Once the person has chosen or asked, it changes only when they change it,
  // whatever is switched on or off meanwhile.
  const [chosen, setChosen] = useState<AiWay>();
  const keep = (next: Saved) => {
    setSaved((s) => ({ ...s, ...next }));
    saveChoices(user, next);
  };
  const pick = (data: WaysData | undefined) => {
    const own = data?.personal;
    const claude = data?.organization;
    // What they chose last time, where that still works.
    const before = saved.way === "claude_api" ? !!claude : !!own?.available && own.connected;
    const way = chosen ?? (saved.way && before ? saved.way : (data?.provider ?? null));
    const ready = way === "claude_api" ? !!claude : !!way && !!own?.available && own.connected && own.credits_ok;
    const madeUp = way === "claude_api" ? !!claude?.stand_in : !!own?.stand_in;
    return { way, ready, madeUp };
  };
  return { saved, keep, chosen, setChosen, pick };
}
