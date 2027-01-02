// "Instance administration > AI providers": the Claude an organization pays for
// (ADR-0042), and Claude Desktop as the other way to use Claude. The key goes in
// here once and is never shown, kept or returned again.
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon, CircleCheckIcon, ExternalLinkIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { FormField } from "@/components/FormField";
import { SelectField } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { HelpLink } from "@/features/help/HelpLink";
import { Busy, Facts, Failed, Loading, Panel, Problem, Tick, useUnsaved } from "@/features/account/parts";
import { Code } from "@/features/integrations/parts";
import { useText } from "@/features/v3/text";
import { ApiError } from "@/lib/api";
import { providers, type Limits, type ProviderChoice, type Providers, type UsageSum } from "@/lib/api-ai";
import i18n, { formatDateTime } from "@/lib/i18n";
import { Link } from "@/lib/router";
import { toast } from "@/lib/toast";
import { StandIn, useReason } from "./parts";
import { TestResult, type Tested } from "./TestResult";

const KEY = ["ai-providers"];
const CONSOLE = "https://platform.claude.com/";
const HELP = "organization-claude";

const number = (n: number) => new Intl.NumberFormat(i18n.language).format(n);
/** Millionths of a US dollar; small amounts with the digits that matter. */
export const dollars = (micro: number) =>
  new Intl.NumberFormat(i18n.language, { style: "currency", currency: "USD", maximumFractionDigits: micro !== 0 && Math.abs(micro) < 1_000_000 ? 4 : 2 }).format(micro / 1_000_000);

export function OrganizationClaude() {
  const { tt } = useText();
  const qc = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: providers.show, staleTime: 0, gcTime: 0, refetchOnWindowFocus: true });
  const reason = useReason();
  if (query.error && !query.data) return <Failed error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Loading />;
  const data = query.data;
  const title = tt("org.title", "Organization Claude");
  const done = (next: Providers) => {
    qc.setQueryData(KEY, next);
    void qc.invalidateQueries({ queryKey: ["security-events"] });
  };
  const on = data.provider !== "disabled";
  return (
    <>
      <Panel title={title} action={<HelpLink to={HELP} about={title} />} testId="org-claude">
        <p className="max-w-prose text-sm text-muted-foreground">
          {tt("org.intro", "Lets Crafty, the assistant on your boards, answer with Claude, through your organization’s Claude API account. Your organization pays for every question. It needs no ChatGPT plan, and a Claude login can’t be used for it.")}
        </p>
        {!data.available ? (
          <p className="rounded-lg border bg-muted/40 p-3 text-sm" data-testid="org-unavailable">
            {tt("org.unavailable", "Organization Claude is switched off in the settings of this server.")}
          </p>
        ) : (
          <>
            {data.stand_in && <StandIn who="Anthropic" />}
            <p className="flex items-center gap-2 text-sm font-medium" data-testid="org-status" data-on={on}>
              {on ? <CircleCheckIcon className="size-4 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden="true" /> : <CircleAlertIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
              {on
                ? tt("org.isOn", "On for {{count}} workspaces", { one: "On for {{count}} workspace", count: data.workspaces.filter((w) => w.allowed).length })
                : data.key.configured
                  ? tt("org.isOff", "Off. Nobody can use it.")
                  : tt("org.noKey", "Not set up. Nobody can use it.")}
            </p>
            {data.problem && (
              <p className="flex items-start gap-2 rounded-lg border border-amber-600/50 bg-amber-500/10 p-3 text-sm" data-testid="org-problem" data-code={data.problem.code}>
                <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>
                  {tt("org.lastProblem", "The latest question failed, {{when}}:", { when: formatDateTime(data.problem.at) })} {reason(data.problem.code)}
                </span>
              </p>
            )}
          </>
        )}
      </Panel>
      {data.available && (
        <>
          <ClaudeKey data={data} onDone={done} />
          <Settings data={data} onDone={done} onReload={() => void query.refetch()} />
          <UsageOf data={data} />
        </>
      )}
    </>
  );
}

function Console({ to, children }: { to: string; children: ReactNode }) {
  const { tt } = useText();
  return (
    <a href={CONSOLE + to} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-2 [&_svg]:size-3.5">
      {children}
      <ExternalLinkIcon aria-hidden="true" />
      <span className="sr-only">{tt("help.newTab", "(opens in a new tab)")}</span>
    </a>
  );
}

type Done = (next: Providers) => void;

function ClaudeKey({ data, onDone }: { data: Providers; onDone: Done }) {
  const { t, tt } = useText();
  const id = useId();
  // Read once when it is sent, and never kept in the page's state.
  const field = useRef<HTMLInputElement>(null);
  const [entering, setEntering] = useState(false);
  const [filled, setFilled] = useState(false);
  const [busy, setBusy] = useState<"key" | "test" | "remove" | null>(null);
  const [error, setError] = useState<string>();
  const [tested, setTested] = useState<Tested | null>(null);
  const { configured, readable, hint, set_at, verified_at } = data.key;
  const form = !configured || entering;
  const title = tt("org.key", "Claude API key");

  async function run(what: NonNullable<typeof busy>, work: () => Promise<Providers>, then: () => void) {
    setBusy(what);
    setError(undefined);
    setTested(null);
    try {
      onDone(await work());
      then();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(null);
    }
  }
  function save(e: FormEvent) {
    e.preventDefault();
    const key = field.current?.value.trim();
    if (!key || busy) return;
    field.current!.value = "";
    setFilled(false);
    void run(
      "key",
      () => providers.setKey(key),
      () => {
        setEntering(false);
        toast.success(tt("org.keySaved", "The key is stored. Claude hasn’t been asked anything yet."));
      },
    );
  }
  const test = () => {
    if (!window.confirm(tt("org.testSure", "Send one tiny question to Claude now? Your organization may be charged for it, usually far less than one cent."))) return;
    void run(
      "test",
      async () => {
        const from = performance.now();
        const before = data.usage.month?.cost ?? 0;
        const end = () => ({ who: "Claude" as const, model: data.models.find((m) => m.id === data.model)?.name, ms: performance.now() - from, at: Date.now() });
        try {
          const next = await providers.test();
          const cost = Math.max(0, (next.usage.month?.cost ?? 0) - before);
          setTested({ ok: true, cost: cost >= 10_000 ? tt("org.testCost", "About {{cost}}", { cost: dollars(cost) }) : tt("org.testCheap", "Less than {{cost}}", { cost: dollars(10_000) }), ...end() });
          return next;
        } catch (err) {
          setTested({ ok: false, why: errorMessage(t, err), ...end() });
          return providers.show();
        }
      },
      () => undefined,
    );
  };
  const remove = () => {
    if (!window.confirm(tt("org.removeSure", "Remove the key? Organization Claude stops for everybody at once, also answers that are coming in. The key itself stays valid until you disable it in the Claude Console."))) return;
    void run("remove", providers.removeKey, () => toast.success(tt("org.removed", "The key is removed.")));
  };

  return (
    <Panel title={title} testId="org-key">
      {configured ? (
        <Facts
          items={[
            { name: title, value: <span dir="ltr">••••••••{hint}</span>, testId: "org-hint" },
            { name: tt("org.keySince", "Stored"), value: set_at ? formatDateTime(set_at) : "–" },
            { name: tt("org.keyWorked", "Last worked"), value: verified_at ? formatDateTime(verified_at) : tt("org.keyNever", "Not tried yet"), testId: "org-verified" },
          ]}
        />
      ) : (
        <div className="grid max-w-prose gap-2 text-sm">
          <ol className="grid list-decimal gap-1 ps-5">
            <li>
              {tt("org.step1", "In the Claude Console, create a workspace only for Kanban Craft, and give it a monthly spend limit.")} <Console to="settings/workspaces">{tt("org.toWorkspaces", "Workspaces")}</Console>
            </li>
            <li>
              {tt("org.step2", "Create a Developer key for that workspace alone, for a service account if you can.")} <Console to="keys/api-keys">{tt("org.toKeys", "API keys")}</Console>
            </li>
            <li>{tt("org.step3", "Paste it here. You can’t look at it again, only replace or remove it.")}</li>
          </ol>
        </div>
      )}
      {configured && !readable && (
        <p role="alert" className="rounded-lg border border-amber-600/50 bg-amber-500/10 p-3 text-sm" data-testid="org-unreadable">
          {tt("org.unreadable", "This computer can’t read the stored key any more, for example after the data folder was moved. Enter a key again.")}
        </p>
      )}
      {form && (
        <form className="grid gap-1.5" onSubmit={save} noValidate>
          <Label htmlFor={id}>{configured ? tt("org.newKey", "New Claude API key") : title}</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              ref={field}
              id={id}
              type="password"
              dir="ltr"
              className="h-10 min-w-0 flex-1 basis-60"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              data-1p-ignore=""
              data-lpignore="true"
              aria-describedby={`${id}-hint`}
              placeholder="sk-ant-…"
              onChange={(e) => (setFilled(!!e.target.value.trim()), setError(undefined))}
              data-testid="org-key-input"
            />
            <Button type="submit" className="h-10 pointer-coarse:h-11" disabled={!!busy || !filled} data-testid="org-key-save">
              <Busy on={busy === "key"} />
              {tt("org.storeKey", "Store key")}
            </Button>
            {configured && (
              <Button type="button" variant="ghost" className="h-10 pointer-coarse:h-11" disabled={!!busy} onClick={() => (setEntering(false), setFilled(false), setError(undefined))}>
                {t("board.cancel")}
              </Button>
            )}
          </div>
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">
            {configured
              ? tt("org.replaceHint", "The stored key goes on working until the new one is safely stored.")
              : tt("org.keyHint", "It is stored encrypted on the server, outside the database, and is in no backup or export. Storing it sends nothing to Anthropic. If your browser offers to save it, decline.")}
          </p>
        </form>
      )}
      <div role="status">
        <TestResult result={tested} busy={busy === "test"} testId="org-works" />
      </div>
      <Problem text={error} />
      {configured && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" className="h-10 pointer-coarse:h-11" disabled={!!busy || !readable} onClick={test} data-testid="org-test">
              <Busy on={busy === "test"} />
              {tt("org.test", "Test connection (may cost money)")}
            </Button>
            {!entering && (
              <Button variant="outline" className="h-10 pointer-coarse:h-11" disabled={!!busy} onClick={() => (setEntering(true), setTimeout(() => field.current?.focus()))} data-testid="org-replace">
                {tt("org.replace", "Replace key")}
              </Button>
            )}
            <Button variant="outline" className="h-10 text-red-700 dark:text-red-300 pointer-coarse:h-11" disabled={!!busy} onClick={remove} data-testid="org-remove">
              <Busy on={busy === "remove"} />
              {tt("org.remove", "Remove key")}
            </Button>
          </div>
          <p className="max-w-prose text-xs text-muted-foreground">{tt("org.testWhy", "Nothing is sent to Anthropic until you choose the test or somebody asks a question.")}</p>
        </>
      )}
    </Panel>
  );
}

const choiceOf = (d: Providers): ProviderChoice => ({
  provider: d.provider,
  default: d.default,
  model: d.model,
  workspaces: d.workspaces.filter((w) => w.allowed).map((w) => w.id),
  limits: d.limits,
});

type Texts = Record<keyof Limits, string>;
const textsOf = (l: Limits): Texts => ({ ...(Object.fromEntries(Object.entries(l).map(([k, v]) => [k, String(v)])) as Texts), monthly_budget: String(l.monthly_budget / 1_000_000) });
/** What was typed as a limit, or null. */
export function limitOf(name: keyof Limits, text: string, [min, max]: [number, number]): number | null {
  if (!text.trim()) return null;
  const n = name === "monthly_budget" ? Math.round(Number(text) * 1_000_000) : Number(text);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function Settings({ data, onDone, onReload }: { data: Providers; onDone: Done; onReload: () => void }) {
  const { t, tt } = useText();
  const id = useId();
  const saved = choiceOf(data);
  const now = JSON.stringify(saved);
  // Null: nothing was changed here, so whatever the server says is shown.
  const [edits, setEdits] = useState<{ choice: ProviderChoice; texts: Texts; from: string; revision: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const { choice, texts } = edits ?? { choice: saved, texts: textsOf(saved.limits) };
  useUnsaved(!!edits && !busy);

  const change = (c: Partial<ProviderChoice>, x: Partial<Texts> = {}) => {
    setError(undefined);
    setEdits((e) => {
      const base = e ?? { choice: saved, texts: textsOf(saved.limits), from: now, revision: data.revision };
      return { ...base, choice: { ...base.choice, ...c }, texts: { ...base.texts, ...x } };
    });
  };
  const names = Object.keys(texts) as (keyof Limits)[];
  const typed = Object.fromEntries(names.map((n) => [n, limitOf(n, texts[n], data.ranges[n])])) as Record<keyof Limits, number | null>;
  const valid = names.every((n) => typed[n] !== null);
  const on = choice.provider !== "disabled";

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!edits || !valid || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      // A new key in between is no reason to ask again; other decisions are.
      const revision = edits.from === now ? data.revision : edits.revision;
      onDone(await providers.save({ ...choice, limits: typed as Limits }, revision));
      setEdits(null);
      toast.success(tt("admin.saved", "Saved."));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const model = data.models.find((m) => m.id === choice.model);
  const price = (cents: number) => dollars(cents * 10_000);
  const limits: { name: keyof Limits; label: string; hint: string }[] = [
    { name: "monthly_budget", label: tt("org.budget", "Budget for a month, in US dollars"), hint: tt("org.budgetHint", "By Kanban Craft’s estimate. At this point it stops for everybody.") },
    { name: "requests_per_day", label: tt("org.perDay", "Questions a day, all together"), hint: "" },
    { name: "user_requests_per_day", label: tt("org.perPerson", "Questions a day for each person"), hint: "" },
    { name: "concurrent", label: tt("org.atOnce", "Answers at the same time"), hint: "" },
    { name: "max_input_chars", label: tt("org.input", "Characters sent with a question, at most"), hint: tt("org.inputHint", "Cards that don’t fit are left out, and people see how many.") },
    { name: "max_output_tokens", label: tt("org.output", "Tokens of an answer, at most"), hint: tt("org.outputHint", "A token is about three characters.") },
  ];
  const range = (n: keyof Limits) => {
    const [min, max] = data.ranges[n].map((v) => (n === "monthly_budget" ? v / 1_000_000 : v)) as [number, number];
    return tt("org.range", "From {{min}} to {{max}}", { min: number(min), max: number(max) });
  };
  return (
    <Panel title={tt("org.settings", "Who can use it, and how much")} testId="org-settings">
      <form className="grid gap-5" onSubmit={save} noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid content-start gap-1.5">
            <Label htmlFor={`${id}-provider`}>{tt("org.provider", "Provider")}</Label>
            <SelectField
              id={`${id}-provider`}
              className="h-10 w-full pointer-coarse:h-11"
              value={choice.provider}
              options={[
                { value: "disabled", label: tt("org.disabled", "Disabled") },
                { value: "claude_api", label: tt("org.claudeApi", "Claude API (organization)") },
              ]}
              onValueChange={(v) => change({ provider: v as ProviderChoice["provider"] })}
              data-testid="org-provider"
            />
          </div>
          <div className="grid content-start gap-1.5">
            <Label htmlFor={`${id}-model`}>{tt("org.model", "Model")}</Label>
            <SelectField id={`${id}-model`} className="h-10 w-full pointer-coarse:h-11" value={choice.model} options={data.models.map((m) => ({ value: m.id, label: m.name }))} onValueChange={(v) => change({ model: v })} data-testid="org-model" />
            {model && (
              <p className="text-xs text-muted-foreground" data-testid="org-price">
                {tt("org.price", "{{input}} for a million tokens sent, {{output}} for a million written (Anthropic’s prices of {{date}}).", { input: price(model.input_price), output: price(model.output_price), date: data.prices_from })}
                {model.kept_days && ` ${tt("org.kept", "Anthropic keeps what is sent to this model for {{n}} days.", { n: model.kept_days })}`}
              </p>
            )}
          </div>
        </div>
        <fieldset className="grid min-w-0 gap-1">
          <legend className="mb-1.5 text-sm font-medium">{tt("org.workspaces", "Workspaces that may use it")}</legend>
          {data.workspaces.length === 0 && <p className="text-sm text-muted-foreground">{tt("org.noWorkspaces", "There is no workspace yet.")}</p>}
          <div className="grid max-h-72 gap-1.5 overflow-y-auto p-0.5">
            {data.workspaces.map((w) => (
              <Tick
                key={w.id}
                checked={choice.workspaces.includes(w.id)}
                onChange={(yes) => change({ workspaces: data.workspaces.map((x) => x.id).filter((x) => (x === w.id ? yes : choice.workspaces.includes(x))) })}
                testId="org-workspace"
              >
                <span className="wrap-anywhere" dir="auto">
                  {w.name ?? tt("org.foreign", "A workspace you’re not in ({{id}})", { id: w.id.slice(-6) })}
                </span>{" "}
                <span className="text-muted-foreground">· {tt("org.members", "{{count}} members", { one: "{{count}} member", count: w.members })}</span>
              </Tick>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{tt("org.workspacesHint", "Everybody there can ask about the boards they can open, and sees only their own questions.")}</p>
        </fieldset>
        <Tick checked={choice.default} onChange={(yes) => change({ default: yes })} testId="org-default">
          {tt("org.default", "Use it as the default in these workspaces")}
          <span className="block text-xs text-muted-foreground">{tt("org.defaultHint", "It is chosen already when somebody opens Crafty. People with their own ChatGPT plan can still choose that.")}</span>
        </Tick>
        <fieldset className="grid min-w-0 gap-x-4 gap-y-3 sm:grid-cols-2">
          <legend className="mb-1.5 text-sm font-medium">{tt("org.limits", "Limits")}</legend>
          {limits.map((l) => (
            <FormField
              key={l.name}
              label={l.label}
              type="number"
              inputMode={l.name === "monthly_budget" ? "decimal" : "numeric"}
              step={l.name === "monthly_budget" ? "0.01" : "1"}
              min={0}
              value={texts[l.name]}
              onChange={(e) => change({}, { [l.name]: e.target.value })}
              hint={[l.hint, range(l.name)].filter(Boolean).join(" ")}
              error={typed[l.name] === null ? range(l.name) : undefined}
              data-testid={`org-${l.name.replaceAll("_", "-")}`}
            />
          ))}
        </fieldset>
        {on && !data.key.configured && <p className="text-sm">{tt("org.keyFirst", "Store a Claude API key above before you switch it on.")}</p>}
        <Problem text={error ? errorMessage(t, error) : null} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="h-10 pointer-coarse:h-11" disabled={busy || !edits || !valid || (on && !data.key.configured)} data-testid="org-save">
            <Busy on={busy} />
            {tt("admin.save", "Save")}
          </Button>
          {edits && (
            <Button
              type="button"
              variant="ghost"
              className="h-10 pointer-coarse:h-11"
              disabled={busy}
              onClick={() => {
                setEdits(null);
                setError(undefined);
                onReload();
              }}
              data-testid="org-reset"
            >
              {error instanceof ApiError && error.code === "ai_settings_changed" ? tt("org.reload", "Show the current settings") : tt("org.undo", "Undo my changes")}
            </Button>
          )}
        </div>
      </form>
    </Panel>
  );
}

function UsageOf({ data }: { data: Providers }) {
  const { tt } = useText();
  const { month, today, workspaces, users, models } = data.usage;
  const sum = (u: UsageSum | null) => (u ? tt("org.sum", "{{cost}} for {{count}} questions", { one: "{{cost}} for {{count}} question", cost: dollars(u.cost), count: u.requests }) : tt("org.nothing", "Nothing yet"));
  const unconfirmed = month?.unconfirmed ?? 0;
  const parts: { title: string; rows: UsageSum[]; name: (u: UsageSum) => string }[] = [
    { title: tt("org.byWorkspace", "Workspace"), rows: workspaces, name: (u) => u.name ?? (u.key === "several" ? tt("org.several", "Questions about several workspaces") : u.key ? tt("org.foreign", "A workspace you’re not in ({{id}})", { id: u.key.slice(-6) }) : tt("org.tests", "Connection tests and deleted workspaces")) },
    { title: tt("org.byPerson", "Person"), rows: users, name: (u) => u.name ?? tt("org.deletedPerson", "Deleted account") },
    { title: tt("org.byModel", "Model"), rows: models, name: (u) => data.models.find((m) => m.id === u.key)?.name ?? u.key ?? "–" },
  ];
  return (
    <Panel title={tt("org.usage", "Used this month")} testId="org-usage">
      <Facts
        items={[
          { name: tt("org.month", "This month"), value: `${sum(month)} · ${tt("org.of", "budget {{budget}}", { budget: dollars(data.limits.monthly_budget) })}`, testId: "org-month" },
          { name: tt("org.today", "Today"), value: sum(today), testId: "org-today" },
        ]}
      />
      {month && (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={tt("org.usage", "Used this month")}>
          <table className="w-full min-w-md text-sm" data-testid="org-table">
            {parts.map((p) => (
              <tbody key={p.title}>
                <tr className="border-b text-xs text-muted-foreground">
                  <th scope="col" className="py-2 pe-3 text-start font-medium">
                    {p.title}
                  </th>
                  <th scope="col" className="px-2 text-end font-medium">
                    {tt("org.questions", "Questions")}
                  </th>
                  <th scope="col" className="px-2 text-end font-medium">
                    {tt("org.tokensIn", "Tokens sent")}
                  </th>
                  <th scope="col" className="px-2 text-end font-medium">
                    {tt("org.tokensOut", "Tokens written")}
                  </th>
                  <th scope="col" className="ps-2 text-end font-medium">
                    {tt("org.cost", "Estimate")}
                  </th>
                </tr>
                {p.rows.map((u, i) => (
                  <tr key={u.key ?? i} className="border-b last:border-0">
                    <th scope="row" className="py-1.5 pe-3 text-start font-normal wrap-anywhere" dir="auto">
                      {p.name(u)}
                    </th>
                    {[u.requests, u.input_tokens, u.output_tokens].map((n, j) => (
                      <td key={j} className="px-2 text-end tabular-nums">
                        {number(n)}
                      </td>
                    ))}
                    <td className="ps-2 text-end tabular-nums">{dollars(u.cost)}</td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
      {unconfirmed > 0 && (
        <p className="text-sm" data-testid="org-unconfirmed">
          {tt("org.unconfirmed", "{{count}} answers broke off before Claude said what they used. They count with the most they can have cost.", { one: "{{count}} answer broke off before Claude said what it used. It counts with the most it can have cost.", count: unconfirmed })}
        </p>
      )}
      <div className="grid max-w-prose gap-2 text-xs text-muted-foreground">
        <p>
          {tt("org.estimate", "These are Kanban Craft’s own estimates, in days and months of UTC. What your organization pays is in the Claude Console:")} <Console to="spending/cost">{tt("org.toCost", "Cost")}</Console> · <Console to="spending/billing">{tt("org.toBilling", "Billing")}</Console>
        </p>
        <p>
          {tt("org.credits", "Claude uses up your organization’s available API credits: those included in a plan first, then credits you bought. Kanban Craft can’t limit it to included credits, and never buys any. A spend limit in the Console is the surest way to cap it.")}{" "}
          <Console to="spending/spend-limits">{tt("org.toLimits", "Spend limits")}</Console>
        </p>
        <p>{tt("org.noTexts", "Questions and answers aren’t recorded here, only how many there were and how long.")}</p>
      </div>
    </Panel>
  );
}

/** The other way to use Claude: its own app, with its own plan. */
export function UseClaudeDesktop() {
  const { tt } = useText();
  const title = tt("org.desktop", "Use Claude Desktop with Kanban Craft");
  return (
    <Panel title={title} action={<HelpLink to="claude-desktop" about={title} />} testId="org-desktop">
      <p className="max-w-prose text-sm text-muted-foreground">
        {tt("org.desktopHow", "Anybody with Claude Desktop can work with their boards from there, with their own Claude account. That is a separate connection: it needs no API key and costs your organization’s API account nothing. It also doesn’t make Claude available inside Kanban Craft.")}{" "}
        <Link to="/integrations" className="text-foreground underline underline-offset-2" data-testid="org-desktop-link">
          {tt("org.desktopSetup", "Set up the extension")}
        </Link>
      </p>
      <p className="text-sm">{tt("org.desktopAsk", "Then ask in Claude Desktop, for example:")}</p>
      <Code
        shown={tt("org.desktopPrompt", "Use Kanban Craft to brief me on my board “Website”: what is overdue or blocked, what is assigned to me, and the three most important next steps. Link the cards, and don’t change anything.")}
        label={tt("org.desktopExample", "example question")}
        testId="org-desktop-prompt"
      />
    </Panel>
  );
}
