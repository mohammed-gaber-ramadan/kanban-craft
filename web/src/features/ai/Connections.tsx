// "My account > AI connections": the person's own ChatGPT plan for
// Crafty. It says what it means, for their allowance and their data, before
// anything is connected.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { Button } from "@/components/ui/button";
import { HelpLink } from "@/features/help/HelpLink";
import { Busy, Facts, Failed, Loading, Panel, Problem, Tick } from "@/features/account/parts";
import { useText } from "@/features/v3/text";
import { ai, type AiState } from "@/lib/api-ai";
import { formatDateTime } from "@/lib/i18n";
import { Link } from "@/lib/router";
import { toast } from "@/lib/toast";
import { TestResult, type Tested } from "./TestResult";
import { AI_KEY, ManageUsage, StandIn, Unavailable, useSamePerson } from "./parts";

export function Connections() {
  const { tt } = useText();
  const query = useQuery({ queryKey: AI_KEY, queryFn: ai.show, staleTime: 0, refetchOnWindowFocus: true });
  const same = useSamePerson(query.data?.user_id);
  if (query.error) return <Failed error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data || !same) return <Loading />;
  const data = query.data;
  const title = tt("ai.plan", "Use my ChatGPT plan");
  return (
    <>
      <Panel title={title} action={<HelpLink to="crafty" about={title} />} testId="ai-plan">
        <p className="max-w-prose text-sm text-muted-foreground">
          {tt("ai.planIntro", "Lets Crafty, the assistant on your boards, answer your questions with your own ChatGPT plan, instead of a paid key. Only you can use this connection. You keep signing in to Kanban Craft as before.")}
        </p>
        {data.stand_in && <StandIn />}
        {data.reason && <Unavailable code={data.reason} />}
        {data.connection?.state === "connected" ? <Connected data={data} /> : data.available && <Connect data={data} />}
      </Panel>
      <Panel title={tt("ai.outside", "The other way round")} testId="ai-outside">
        <p className="max-w-prose text-sm text-muted-foreground">
          {tt("ai.outsideHow", "An assistant such as Claude, Codex or ChatGPT can also work with your boards from its own app. That is a separate connection with its own permissions: this page doesn’t allow it, and it doesn’t connect your plan here.")}{" "}
          <Link to="/integrations" className="text-foreground underline underline-offset-2">
            {tt("dev.title", "Developer integrations")}
          </Link>
        </p>
      </Panel>
    </>
  );
}

function CreditsTick({ checked, onChange, disabled }: { checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  const { tt } = useText();
  return (
    <div className="grid gap-1.5 rounded-lg border p-3">
      <Tick checked={checked} onChange={onChange} disabled={disabled} testId="ai-credits">
        {tt("ai.creditsOk", "My questions may also use ChatGPT credits I bought, if my ChatGPT settings allow it")}
      </Tick>
      <p className="ps-6 text-xs text-muted-foreground">
        {tt("ai.creditsWhy", "OpenAI doesn’t tell apps whether a question uses credits, so Kanban Craft can’t promise that it stays within your plan. Until you tick this, Crafty sends nothing. You can switch credits off, and see your limits, at OpenAI.")}{" "}
        <ManageUsage />
      </p>
    </div>
  );
}

function Connect({ data }: { data: AiState }) {
  const { t, tt } = useText();
  const [credits, setCredits] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const before = data.connection;

  async function go(other: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      // Stays busy: the browser is on its way to OpenAI.
      window.location.assign(await ai.connect(credits, other));
    } catch (err) {
      setError(errorMessage(t, err));
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-4" data-testid="ai-connect">
      {before && (
        <p className="flex items-start gap-2 text-sm" data-testid="ai-before" data-state={before.state}>
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {before.state === "disconnected"
            ? tt("ai.wasDisconnected", "You disconnected your ChatGPT plan.")
            : before.state === "no_plan"
              ? tt("ai.wasNoPlan", "You signed in, but didn’t allow the use of your plan. Signing in alone isn’t enough.")
              : tt("ai.wasEnded", "Your sign-in at OpenAI has ended. Connect again to go on.")}
        </p>
      )}
      <ul className="grid max-w-prose list-disc gap-1 ps-5 text-sm">
        <li>{tt("ai.needs", "You need ChatGPT Plus or Pro. OpenAI decides whether your account may be used this way.")}</li>
        <li>{tt("ai.shared", "Questions count towards the limits of your plan, together with ChatGPT and other apps that use it. Kanban Craft can’t see how much is left.")}</li>
        <li>{tt("ai.sends", "Nothing is sent by connecting. When you ask something, the board’s cards go to OpenAI. You can see exactly what beforehand.")}</li>
        <li>{tt("ai.keeps", "The sign-in is kept encrypted on this computer. Whoever controls the computer Kanban Craft runs on could still get at it.")}</li>
      </ul>
      <CreditsTick checked={credits} onChange={setCredits} disabled={busy} />
      <Problem text={error} />
      <div className="flex flex-wrap gap-2">
        <Button className="h-10 pointer-coarse:h-11" disabled={busy} onClick={() => void go(false)} data-testid="ai-continue">
          <Busy on={busy} />
          {tt("ai.continue", "Continue with ChatGPT")}
        </Button>
        {before && (
          <Button variant="ghost" className="h-10 pointer-coarse:h-11" disabled={busy} onClick={() => void go(true)} data-testid="ai-other">
            {tt("ai.other", "Use another ChatGPT account")}
          </Button>
        )}
      </div>
    </div>
  );
}

function Connected({ data }: { data: AiState }) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const c = data.connection!;
  const [busy, setBusy] = useState<"test" | "credits" | "disconnect" | null>(null);
  const [error, setError] = useState<string>();
  const [tested, setTested] = useState<Tested | null>(null);

  async function run(what: NonNullable<typeof busy>, work: () => Promise<void>) {
    setBusy(what);
    setError(undefined);
    setTested(null);
    try {
      await work();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      await qc.invalidateQueries({ queryKey: AI_KEY });
      setBusy(null);
    }
  }
  const test = () =>
    run("test", async () => {
      const from = performance.now();
      const end = () => ({ who: "OpenAI" as const, ms: performance.now() - from, at: Date.now() });
      try {
        const { model } = await ai.test();
        setTested({ ok: true, model, cost: tt("ai.testNoPlan", "Nothing of your plan"), ...end() });
      } catch (err) {
        setTested({ ok: false, why: errorMessage(t, err), ...end() });
      }
    });
  const disconnect = () => {
    if (!window.confirm(tt("ai.disconnectSure", "Disconnect your ChatGPT plan? An answer that is coming in stops, and your conversations with Crafty end."))) return;
    void run("disconnect", async () => {
      const { revoked } = await ai.disconnect();
      if (revoked) toast.success(tt("ai.disconnected", "Disconnected. OpenAI ended the sign-in."));
      else toast.error(tt("ai.notRevoked", "Disconnected here, but OpenAI didn’t confirm it. To be sure, remove Kanban Craft in ChatGPT’s settings, too."), { duration: 20_000 });
    });
  };
  return (
    <div className="grid gap-4" data-testid="ai-connected">
      <p className="flex items-center gap-2 text-sm font-medium">
        <CircleCheckIcon className="size-4 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
        {tt("ai.isConnected", "Your ChatGPT plan is connected")}
      </p>
      <Facts
        items={[
          { name: tt("ai.account", "ChatGPT account"), value: <span dir="ltr">{c.account ?? "•••"}</span>, testId: "ai-account" },
          { name: tt("ai.since", "Connected"), value: c.connected_at ? formatDateTime(c.connected_at) : "–" },
          { name: tt("ai.verified", "Last checked with OpenAI"), value: c.verified_at ? formatDateTime(c.verified_at) : tt("ai.never", "Not yet"), testId: "ai-verified" },
        ]}
      />
      {data.available && <CreditsTick checked={c.credits_ok} disabled={!!busy} onChange={(on) => void run("credits", () => ai.credits(on))} />}
      {data.available && !c.credits_ok && (
        <p className="text-sm" data-testid="ai-strict">
          {tt("ai.strict", "Crafty is waiting for your choice above.")}
        </p>
      )}
      <div role="status">
        <TestResult result={tested} busy={busy === "test"} testId="ai-works" />
      </div>
      <Problem text={error} />
      <div className="flex flex-wrap items-center gap-2">
        {data.available && (
          <Button variant="outline" className="h-10 pointer-coarse:h-11" disabled={!!busy} onClick={() => void test()} data-testid="ai-test">
            <Busy on={busy === "test"} />
            {tt("ai.test", "Test connection")}
          </Button>
        )}
        <Button variant="outline" className="h-10 text-red-700 dark:text-red-300 pointer-coarse:h-11" disabled={!!busy} onClick={disconnect} data-testid="ai-disconnect">
          <Busy on={busy === "disconnect"} />
          {tt("ai.disconnect", "Disconnect")}
        </Button>
      </div>
    </div>
  );
}
