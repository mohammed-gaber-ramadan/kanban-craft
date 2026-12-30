// Developer integrations: connect an AI client (Claude Code, Codex…) to Kanban
// Craft through its MCP endpoint. Shows whether the endpoint is on and answering,
// manages the person's own access tokens, gives the commands for this very
// server, and tests a token with the first steps a client takes.
//
// A token's secret is only known right after it is made. It stays in this page's
// memory until the page is left; nothing here stores it.
import { HelpLink } from "@/features/help/HelpLink";
import "@/lib/i18n-extra";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { CircleAlertIcon, CircleCheckIcon, KeyRoundIcon, Loader2Icon, PlugZapIcon, PlusIcon, ShieldCheckIcon, TerminalIcon, TriangleAlertIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { useWorkspaces } from "@/app/queries";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useText } from "@/features/v3/text";
import { checkConnection, endpointAnswers, integrations, type AccessToken, type Check, type Integrations } from "@/lib/api-integrations";
import { approvals } from "@/lib/api-approvals";
import { formatDate, formatDateTime } from "@/lib/i18n";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";
import { AccessFields, asRequest, placeChosen, scopeText, startAccess, type Access } from "./access";
import { ChatGPT } from "./ChatGPT";
import { ClaudeDesktop, DESKTOP_TOKEN } from "./ClaudeDesktop";
import { Code, Copy, Panel, Step, type Fresh } from "./parts";
import * as setup from "./setup";

const KEY = ["integrations"] as const;

export default function IntegrationsPage() {
  const { t, tt } = useText();
  const query = useQuery({ queryKey: KEY, queryFn: integrations.list, staleTime: 5_000, refetchOnWindowFocus: true });
  // The suggested name of the token being created.
  const [creating, setCreating] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Fresh | null>(null);
  const data = query.data;
  const endpoint = `${window.location.origin}${data?.mcp.path ?? "/mcp"}`;

  useEffect(() => {
    document.title = `${tt("dev.title", "Developer integrations")} · Kanban Craft`;
  }, [tt]);

  return (
    <div className="mx-auto grid w-full max-w-4xl grid-cols-1 gap-5 p-4 sm:p-6" data-testid="integrations">
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{tt("dev.title", "Developer integrations")}</h1>
        <p className="max-w-prose text-sm text-muted-foreground">
          {tt("dev.intro", "Let an AI assistant such as Claude, ChatGPT or Codex read and update your boards. It acts as you: it sees what you see, and can never do more than you can.")}
        </p>
      </header>
      {query.isPending && (
        <div className="grid gap-3" aria-hidden="true">
          <Skeleton className="h-32" />
          <Skeleton className="h-40" />
        </div>
      )}
      {query.error && (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(t, query.error)}
        </p>
      )}
      {data && (
        <>
          <Waiting />
          <Connection data={data} endpoint={endpoint} />
          <Tokens data={data} fresh={fresh} onNew={() => setCreating("Claude Code")} onHide={() => setFresh(null)} onRevoked={(id) => fresh?.id === id && setFresh(null)} />
          {data.mcp.enabled && (
            <>
              <ClaudeDesktop endpoint={endpoint} fresh={fresh} onNewToken={() => setCreating(DESKTOP_TOKEN)} />
              <ChatGPT tokens={data.tokens} />
              <Setup endpoint={endpoint} fresh={fresh} />
              <Test endpoint={endpoint} protocol={data.mcp.protocol_versions[0]!} fresh={fresh} />
            </>
          )}
        </>
      )}
      {creating && data && (
        <NewToken
          data={data}
          suggested={creating}
          onClose={() => setCreating(null)}
          onCreated={(f) => {
            setFresh(f);
            setCreating(null);
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- waiting

/** What clients are waiting for; not there when there is nothing. */
function Waiting() {
  const { tt } = useText();
  const waiting = useQuery({ queryKey: ["approvals"], queryFn: approvals.waiting, staleTime: 5_000, refetchOnWindowFocus: true }).data;
  if (!waiting?.length) return null;
  return (
    <Panel icon={<ShieldCheckIcon aria-hidden="true" />} title={tt("ask.waiting", "Waiting for your approval")} testId="dev-approvals">
      <ul className="grid gap-2">
        {waiting.map((a) => (
          <li key={a.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
            <span className="min-w-0 wrap-anywhere">
              <span className="font-medium">{a.summary.title}</span>
              <span className="block text-xs text-muted-foreground">
                {a.client} · {a.summary.where}
              </span>
            </span>
            <Link to={`/approve/${a.id}`} className="rounded underline underline-offset-4 pointer-coarse:py-3">
              {tt("ask.answer", "Look and answer")}
              <span className="sr-only"> {a.summary.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

// ------------------------------------------------------------- connection

function Connection({ data, endpoint }: { data: Integrations; endpoint: string }) {
  const { tt } = useText();
  const { mcp } = data;
  const answers = useQuery({ queryKey: [...KEY, "answers", endpoint], queryFn: () => endpointAnswers(endpoint), enabled: mcp.enabled, staleTime: 30_000 });
  const good = mcp.enabled && answers.data === true;
  const bad = !mcp.enabled || answers.data === false;
  const status = !mcp.enabled
    ? tt("dev.off", "Turned off on this server")
    : answers.isPending
      ? tt("dev.checking", "Checking…")
      : good
        ? tt("dev.on", "On and answering")
        : tt("dev.silent", "On, but not answering at this address");
  const row = "grid gap-0.5 sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-center sm:gap-3";
  return (
    <Panel icon={<PlugZapIcon aria-hidden="true" />} title={tt("dev.connection", "Connection (MCP)")} testId="dev-connection">
      <dl className="grid gap-2.5 text-sm [&_dt]:text-muted-foreground">
        <div className={row}>
          <dt>{tt("dev.status", "Status")}</dt>
          <dd>
            <span className={cn("flex items-center gap-1.5 font-medium [&_svg]:size-4", good && "text-emerald-800 dark:text-emerald-300", bad && "text-destructive")} role="status" data-testid="dev-status">
              {good ? <CircleCheckIcon aria-hidden="true" /> : bad ? <CircleAlertIcon aria-hidden="true" /> : <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {status}
            </span>
          </dd>
        </div>
        {mcp.enabled ? (
          <>
            <div className={row}>
              <dt>{tt("dev.endpoint", "Address")}</dt>
              <dd className="flex min-w-0 items-center gap-2">
                <code dir="ltr" className="min-w-0 rounded bg-muted px-1.5 py-1 font-mono text-xs wrap-anywhere" data-testid="dev-endpoint">
                  {endpoint}
                </code>
                <Copy text={endpoint} label={tt("dev.endpoint", "Address")} />
              </dd>
            </div>
            <div className={row}>
              <dt>{tt("dev.transport", "Transport")}</dt>
              <dd>
                {tt("dev.transportHttp", "Streamable HTTP, signed in with an access token (Bearer)")}
                <span className="block text-xs text-muted-foreground">{tt("dev.protocols", "Protocol versions: {{list}}", { list: mcp.protocol_versions.join(", ") })}</span>
              </dd>
            </div>
            <div className={row}>
              <dt>{tt("dev.tools", "Tools")}</dt>
              <dd>{tt("dev.toolCount", "{{count}} tools for workspaces, boards, lists, cards, checklists, comments, attachments and automation", { count: mcp.tools })}</dd>
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{tt("dev.offHint", "Whoever runs this server can turn it on by removing TC_MCP=false from its settings and starting it again.")}</p>
        )}
      </dl>
      {mcp.enabled && setup.onlyThisComputer(window.location.host) && (
        <p className="text-xs text-muted-foreground">
          {tt("dev.localOnly", "This address works only on this computer. To connect from another one, open Kanban Craft there by its network address and use the address this page then shows.")}
        </p>
      )}
    </Panel>
  );
}

// ----------------------------------------------------------------- tokens

function Tokens({ data, fresh, onNew, onHide, onRevoked }: { data: Integrations; fresh: Fresh | null; onNew: () => void; onHide: () => void; onRevoked: (id: string) => void }) {
  const { tt } = useText();
  const active = data.tokens.filter((x) => !x.revoked_at && !x.expired);
  const ended = data.tokens.filter((x) => x.revoked_at || x.expired);
  return (
    <Panel
      icon={<KeyRoundIcon aria-hidden="true" />}
      title={tt("dev.tokens", "Access tokens")}
      testId="dev-tokens"
      action={
        <div className="flex items-center gap-2">
          <HelpLink to="access-tokens" about={tt("dev.tokens", "Access tokens")} />
          <Button className="pointer-coarse:h-11" onClick={onNew} disabled={active.length >= data.limit} data-testid="token-new">
            <PlusIcon aria-hidden="true" />
            {tt("dev.newToken", "New token")}
          </Button>
        </div>
      }
    >
      <p className="text-sm text-muted-foreground">{tt("dev.tokensHint", "Give every client its own token, with only the permissions it needs. A token opens the connection above and nothing else.")}</p>
      {fresh && <Secret fresh={fresh} onHide={onHide} />}
      {active.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">{tt("dev.noTokens", "No active tokens. Create one to connect a client.")}</p>
      ) : (
        <ul className="grid gap-2" data-testid="token-list">
          {active.map((x) => (
            <TokenRow key={x.id} token={x} onRevoked={onRevoked} />
          ))}
        </ul>
      )}
      {active.length >= data.limit && <p className="text-xs text-muted-foreground">{tt("dev.limit", "You have {{count}} active tokens, the most possible. Revoke one to create another.", { count: data.limit })}</p>}
      {ended.length > 0 && (
        <details className="text-sm">
          <summary className="w-fit cursor-pointer rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            {tt("dev.ended", "Revoked and expired ({{count}})", { count: ended.length })}
          </summary>
          <ul className="mt-2 grid gap-2">
            {ended.map((x) => (
              <TokenRow key={x.id} token={x} />
            ))}
          </ul>
        </details>
      )}
    </Panel>
  );
}

function Secret({ fresh, onHide }: { fresh: Fresh; onHide: () => void }) {
  const { tt } = useText();
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  // Said by a screen reader, and ready to copy.
  useEffect(() => field.current?.focus(), [fresh.id]);
  return (
    <div className="grid gap-2 rounded-lg border border-amber/60 bg-amber/10 p-3" data-testid="token-secret-box">
      <Label htmlFor={id} className="leading-snug">
        {tt("dev.secret", "Your new token “{{name}}”", { name: fresh.name })}
      </Label>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Input
          id={id}
          ref={field}
          readOnly
          dir="ltr"
          value={fresh.secret}
          aria-describedby={`${id}-hint`}
          className="h-9 min-w-48 flex-1 bg-background font-mono text-xs pointer-coarse:h-11"
          onFocus={(e) => e.currentTarget.select()}
          data-testid="token-secret"
        />
        <Copy text={fresh.secret} label={tt("dev.token", "token")} testId="token-copy" />
        <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={onHide} data-testid="token-hide">
          {tt("dev.hide", "I’ve saved it")}
        </Button>
      </div>
      <p id={`${id}-hint`} className="flex items-start gap-1.5 text-sm">
        <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {tt("dev.once", "Copy it now: it is shown only this once. Treat it like a password, and never put it in a file you share or commit.")}
      </p>
    </div>
  );
}

function TokenRow({ token, onRevoked }: { token: AccessToken; onRevoked?: (id: string) => void }) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const names = useWorkspaces().data;
  const [busy, setBusy] = useState(false);
  const scopes = scopeText(tt);
  const over = !!token.revoked_at || token.expired;
  const soon = !over && token.expires_at && Date.parse(token.expires_at) - Date.now() < 7 * 86_400_000;

  async function revoke() {
    if (!window.confirm(tt("dev.confirmRevoke", "Revoke “{{name}}”? Clients using it are disconnected at once. This can’t be undone.", { name: token.name }))) return;
    setBusy(true);
    try {
      await integrations.revoke(token.id);
      toast.success(tt("dev.revoked", "“{{name}}” revoked.", { name: token.name }));
      onRevoked?.(token.id);
    } catch (err) {
      toast.error(errorMessage(t, err));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: KEY, exact: true });
    }
  }

  const where =
    token.workspace_ids === null
      ? tt("dev.allWorkspaces", "All my workspaces")
      : token.workspace_ids.map((id) => names?.find((w) => w.id === id)?.name ?? tt("dev.goneWorkspace", "a workspace you left")).join(", ");
  return (
    <li className={cn("flex min-w-0 flex-wrap items-start justify-between gap-3 rounded-lg border p-3", over && "opacity-80")} data-testid="token" data-token-name={token.name}>
      <div className="grid min-w-0 flex-1 basis-56 gap-1.5">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium wrap-anywhere" dir="auto">
            {token.name}
          </span>
          {token.app ? (
            <span className="text-xs text-muted-foreground" data-testid="token-app">
              {tt("dev.signedInFrom", "Signed in from {{app}}", { app: token.app })}
            </span>
          ) : (
            <code dir="ltr" className="font-mono text-xs text-muted-foreground">
              {token.token_prefix}…
            </code>
          )}
          {token.revoked_at ? <Badge variant="secondary">{tt("dev.isRevoked", "Revoked")}</Badge> : token.expired ? <Badge variant="secondary">{tt("dev.isExpired", "Expired")}</Badge> : null}
        </p>
        <p className="flex flex-wrap gap-1">
          <Badge variant="outline">{tt("dev.scopeRead", "Read")}</Badge>
          {token.scopes.map((s) => (
            <Badge key={s} variant="outline" className={cn(s === "delete" && "border-destructive/50 text-red-700 dark:text-red-300")}>
              {scopes[s]?.title ?? s}
            </Badge>
          ))}
        </p>
        <p className="text-xs text-muted-foreground wrap-anywhere">
          {tt("dev.where", "Workspaces: {{names}}", { names: where })}
          {" · "}
          <span className={cn(soon && "font-medium text-foreground")}>
            {token.revoked_at
              ? tt("dev.revokedOn", "Revoked {{date}}", { date: formatDate(token.revoked_at) })
              : token.expires_at
                ? token.expired
                  ? tt("dev.expiredOn", "Expired {{date}}", { date: formatDate(token.expires_at) })
                  : tt("dev.expiresOn", "Expires {{date}}", { date: formatDate(token.expires_at) })
                : tt("dev.noExpiry", "Never expires")}
          </span>
          {" · "}
          <span data-testid="token-last-used">
            {token.last_used_at
              ? token.last_client
                ? tt("dev.lastUsedBy", "Last used {{date}} by {{client}}", { date: formatDateTime(token.last_used_at), client: clientName(token.last_client, tt("dev.browser", "a web browser")) })
                : tt("dev.lastUsed", "Last used {{date}}", { date: formatDateTime(token.last_used_at) })
              : tt("dev.neverUsed", "Never used")}
          </span>
        </p>
      </div>
      {!over && (
        <Button variant="outline" size="sm" className="text-red-700 dark:text-red-300 pointer-coarse:h-11" disabled={busy} onClick={() => void revoke()} data-testid="token-revoke">
          {tt("dev.revoke", "Revoke")}
          <span className="sr-only"> {token.name}</span>
        </Button>
      )}
    </li>
  );
}

/** A browser (this page’s own test) introduces itself in a paragraph; say what it is. */
function clientName(client: string, browser: string) {
  return client.startsWith("Mozilla/") ? browser : client;
}

function NewToken({ data, suggested, onClose, onCreated }: { data: Integrations; suggested: string; onClose: () => void; onCreated: (f: Fresh) => void }) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const [access, setAccess] = useState<Access>({ ...startAccess, name: suggested });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!placeChosen(access)) return setError(tt("dev.pickWorkspace", "Choose at least one workspace."));
    setBusy(true);
    setError(null);
    try {
      const { token, secret } = await integrations.create(asRequest(access));
      await qc.invalidateQueries({ queryKey: KEY, exact: true });
      onCreated({ id: token.id, name: token.name, secret, prefix: token.token_prefix });
    } catch (err) {
      setError(errorMessage(t, err));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="token-dialog">
        <DialogTitle>{tt("dev.newTitle", "New access token")}</DialogTitle>
        <DialogDescription>{tt("dev.newHint", "The client acts as you, within the permissions you choose here.")}</DialogDescription>
        <form className="grid grid-cols-1 gap-4" onSubmit={submit}>
          <AccessFields access={access} onChange={(a) => (setAccess(a), setError(null))} offered={data.scopes} />
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" className="pointer-coarse:h-11" disabled={busy || !access.name.trim()} data-testid="token-create">
              {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {tt("dev.create", "Create token")}
            </Button>
            <Button type="button" variant="ghost" className="pointer-coarse:h-11" onClick={onClose}>
              {t("card.cancel")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ setup

function Setup({ endpoint, fresh }: { endpoint: string; fresh: Fresh | null }) {
  const { tt } = useText();
  const [client, setClient] = useState<setup.ClientId>("claude");
  const [system, setSystem] = useState<setup.System>(() => (/Win/i.test(navigator.platform) ? "windows" : "unix"));
  const token = fresh?.secret ?? "YOUR_TOKEN";
  const shown = fresh ? `${fresh.prefix}…` : "YOUR_TOKEN";
  const steps = "grid grid-cols-1 gap-4";
  const more = "text-xs text-muted-foreground";
  const need = fresh
    ? tt("dev.copyFills", "Copying puts your new token in; on screen it is shortened.")
    : tt("dev.needToken", "Create a token above first, then put it in place of YOUR_TOKEN.");
  const help =
    client === "claude" ? (
      <HelpLink to="claude-code" about="Claude Code" />
    ) : client === "codex" ? (
      <HelpLink to="codex" about="Codex" />
    ) : (
      <HelpLink to="ai-assistants" about={tt("dev.other", "Other")} />
    );
  return (
    <Panel icon={<TerminalIcon aria-hidden="true" />} title={tt("dev.connectOther", "Claude Code, Codex and other clients")} testId="dev-setup" action={help}>
      <Tabs value={client} onValueChange={(v) => setClient(v as setup.ClientId)}>
        <TabsList className="w-full sm:w-fit pointer-coarse:h-11" aria-label={tt("dev.connect", "Connect a client")}>
          <TabsTrigger value="claude" className="px-3" data-testid="setup-claude">
            Claude Code
          </TabsTrigger>
          <TabsTrigger value="codex" className="px-3" data-testid="setup-codex">
            Codex
          </TabsTrigger>
          <TabsTrigger value="other" className="px-3" data-testid="setup-other">
            {tt("dev.other", "Other")}
          </TabsTrigger>
        </TabsList>
        <p className="pt-1 text-sm text-muted-foreground">{need}</p>
        <TabsContent value="claude" className="pt-2">
          <ol className={steps}>
            <Step n={1} title={tt("dev.claudeAdd", "Run this in PowerShell or any terminal. It is saved in your own Claude Code settings, for all your projects.")}>
              <Code shown={setup.claudeAdd(endpoint, shown)} copy={setup.claudeAdd(endpoint, token)} label={tt("dev.command", "command")} testId="copy-claude-add" />
            </Step>
            <Step n={2} title={tt("dev.claudeCheck", "Check it: kanban-craft should say “Connected”.")}>
              <Code shown={setup.claudeList} label={tt("dev.checkCommand", "check command")} />
            </Step>
            <Step n={3} title={tt("dev.claudeUse", "Start Claude Code and ask, for example: “Use Kanban Craft to show my overdue cards.” The command /mcp lists the tools.")}>
              <details className="text-sm">
                <summary className="w-fit cursor-pointer rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">{tt("dev.moreOptions", "Shared project file, and disconnecting")}</summary>
                <div className="mt-2 grid grid-cols-1 gap-2">
                  <p className={more}>{tt("dev.claudeProject", "To share the connection with a team, put this in the project’s .mcp.json. It holds no token: everyone sets KANBAN_CRAFT_TOKEN on their own computer (see step 1 under Codex).")}</p>
                  <Code shown={setup.claudeProject(endpoint)} label=".mcp.json" />
                  <p className={more}>{tt("dev.claudeRemove", "To disconnect, revoke the token above and run:")}</p>
                  <Code shown={setup.claudeRemove} label={tt("dev.removeCommand", "remove command")} />
                </div>
              </details>
            </Step>
          </ol>
        </TabsContent>
        <TabsContent value="codex" className="pt-2">
          <ol className={steps}>
            <Step n={1} title={tt("dev.codexVariable", "Keep the token in an environment variable of your account, then open a new terminal so that it is known there.")}>
              <div className="flex w-fit gap-1 rounded-lg bg-muted p-0.5" role="group" aria-label={tt("dev.system", "Your system")}>
                {(["windows", "unix"] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={system === s}
                    className={cn("h-7 rounded-md px-2.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11", system === s ? "bg-background shadow-sm" : "text-muted-foreground")}
                    onClick={() => setSystem(s)}
                  >
                    {s === "windows" ? "Windows PowerShell" : "macOS, Linux"}
                  </button>
                ))}
              </div>
              <Code shown={setup.setVariable(system, shown)} copy={setup.setVariable(system, token)} label={tt("dev.variableCommand", "variable command")} testId="copy-variable" />
            </Step>
            <Step n={2} title={tt("dev.codexAdd", "Add the server to Codex.")}>
              <Code shown={setup.codexAdd(endpoint)} label={tt("dev.command", "command")} testId="copy-codex-add" />
              <details className="text-sm">
                <summary className="w-fit cursor-pointer rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">{tt("dev.codexFile", "Or write it in ~/.codex/config.toml yourself")}</summary>
                <div className="mt-2">
                  <Code shown={setup.codexConfig(endpoint)} label="config.toml" />
                </div>
              </details>
            </Step>
            <Step n={3} title={tt("dev.codexCheck", "Check it, then start Codex and ask it to use Kanban Craft.")}>
              <Code shown={setup.codexList} label={tt("dev.checkCommand", "check command")} />
            </Step>
          </ol>
        </TabsContent>
        <TabsContent value="other" className="pt-2">
          <ol className={steps}>
            <Step n={1} title={tt("dev.otherConfig", "Any client that supports MCP over Streamable HTTP with a header works. Many read a file like this; the names of the fields differ a little between clients.")}>
              <Code shown={setup.otherConfig(endpoint, shown)} copy={setup.otherConfig(endpoint, token)} label={tt("dev.settings", "settings")} testId="copy-other" />
            </Step>
          </ol>
        </TabsContent>
      </Tabs>
    </Panel>
  );
}

// ------------------------------------------------------------------- test

function Test({ endpoint, protocol, fresh }: { endpoint: string; protocol: string; fresh: Fresh | null }) {
  const { tt } = useText();
  const qc = useQueryClient();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Check | null>(null);
  const id = useId();
  const token = (typed.trim() || fresh?.secret) ?? "";
  const why = {
    unreachable: tt("dev.whyUnreachable", "Nothing answered. Is Kanban Craft still running?"),
    token: tt("dev.whyToken", "The server doesn’t accept this token: it may be cut off, revoked or expired. Create a new one."),
    busy: tt("dev.whyBusy", "Too many attempts. Wait a minute and try again."),
    off: tt("dev.whyOff", "The connection is turned off on this server."),
    other: tt("dev.whyOther", "Something else went wrong."),
  };

  async function run(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    setResult(await checkConnection(endpoint, token, protocol));
    setBusy(false);
    void qc.invalidateQueries({ queryKey: KEY, exact: true });
  }

  return (
    <Panel icon={<CircleCheckIcon aria-hidden="true" />} title={tt("dev.test", "Test a token")} testId="dev-test">
      <p className="text-sm text-muted-foreground">{tt("dev.testHint", "Takes the same first steps as a client: signs in, lists the tools and uses one. Nothing is changed.")}</p>
      <form className="flex flex-wrap items-end gap-2" onSubmit={run}>
        <div className="grid min-w-0 flex-1 basis-60 gap-1.5">
          <Label htmlFor={id}>{fresh ? tt("dev.testField", "Token (empty: the one you just created)") : tt("dev.testFieldPaste", "Paste a token")}</Label>
          <Input id={id} type="password" autoComplete="off" spellCheck={false} dir="ltr" className="h-9 font-mono pointer-coarse:h-11" placeholder={fresh ? `${fresh.prefix}…` : "kc_pat_…"} value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="test-token" />
        </div>
        <Button type="submit" variant="outline" size="lg" className="pointer-coarse:h-11" disabled={busy || !token} data-testid="test-run">
          {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
          {tt("dev.testRun", "Test connection")}
        </Button>
      </form>
      <div role="status" data-testid="test-result" data-ok={result?.ok}>
        {result?.ok && (
          <div className="grid gap-1 rounded-lg border border-moss/40 bg-moss/10 p-3 text-sm">
            <p className="flex items-center gap-1.5 font-medium">
              <CircleCheckIcon className="size-4 shrink-0" aria-hidden="true" />
              {tt("dev.works", "It works: {{tools}} tools, answered in {{ms}} ms.", { tools: result.tools, ms: result.ms })}
            </p>
            <p className="wrap-anywhere">
              {tt("dev.actsFor", "{{server}}, acting for {{person}} in: {{workspaces}}.", { server: result.server, person: result.person, workspaces: result.workspaces.join(", ") || "–" })}
            </p>
            <p>{tt("dev.mayDo", "Allowed: {{list}}.", { list: result.allows.map((a) => (a === "read" ? tt("dev.scopeRead", "Read") : (scopeText(tt)[a as keyof ReturnType<typeof scopeText>]?.title ?? a))).join(", ") })}</p>
          </div>
        )}
        {result && !result.ok && (
          <div className="grid gap-1 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
            <p className="flex items-start gap-1.5 font-medium">
              <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
              {why[result.reason]}
            </p>
            {result.reason === "other" && result.detail && <p className="text-muted-foreground wrap-anywhere">{result.detail}</p>}
          </div>
        )}
      </div>
    </Panel>
  );
}
