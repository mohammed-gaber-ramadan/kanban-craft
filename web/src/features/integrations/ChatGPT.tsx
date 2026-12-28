// ChatGPT: it runs on the internet, so it needs a way to this server. On one's
// own computer that is OpenAI's Secure MCP Tunnel, set up and switched here; a
// server with a public address is entered in ChatGPT directly.
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { BotIcon, ChevronRightIcon, CircleAlertIcon, CircleCheckIcon, CircleIcon, DownloadIcon, ExternalLinkIcon, Loader2Icon, MessageSquareIcon, PlayIcon, SquareIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { HelpLink } from "@/features/help/HelpLink";
import { useText, type TT } from "@/features/v3/text";
import { ApiError } from "@/lib/api";
import { tunnel, type AccessToken, type Tunnel } from "@/lib/api-integrations";
import { formatDateTime } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Code, Copy, Panel, Step } from "./parts";

const TUNNELS = "https://platform.openai.com/settings/organization/tunnels";
const KEYS = "https://platform.openai.com/settings/organization/api-keys";
const PLUGINS = "https://chatgpt.com/plugins";
const TUNNEL = ["integrations", "tunnel"] as const;
type Ready = Extract<Tunnel, { available: true }>;

export function ChatGPT({ tokens }: { tokens: AccessToken[] }) {
  const { tt } = useText();
  const query = useQuery({
    queryKey: TUNNEL,
    queryFn: tunnel.get,
    // Quickly while something is happening, slowly while it runs.
    refetchInterval: ({ state: { data } }) => (!data?.available ? false : data.installing || (data.on && data.state !== "connected") ? 1500 : data.on ? 5000 : false),
  });
  const data = query.data;
  const connected = tokens.filter((x) => x.app && !x.revoked_at && !x.expired);
  return (
    <Panel icon={<BotIcon aria-hidden="true" />} title="ChatGPT" testId="dev-chatgpt" action={
      <div className="flex items-center gap-2">
        <Badge variant="outline">{tt("gpt.preview", "Preview")}</Badge>
        <HelpLink to="chatgpt" about="ChatGPT" />
      </div>
    }>
      <p className="max-w-prose text-sm text-muted-foreground">
        {tt("gpt.intro", "Work with your boards in ChatGPT conversations on the web. You sign in to Kanban Craft once and choose what ChatGPT may do.")}
      </p>
      <p className="flex max-w-prose items-start gap-1.5 text-sm" data-testid="gpt-unverified">
        <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {tt("gpt.unverified", "Tested with OpenAI’s own tunnel program, but not yet with a real ChatGPT account. OpenAI decides which accounts may add their own connections.")}
      </p>
      {query.isPending ? (
        <Skeleton className="h-40" />
      ) : data?.public_url ? (
        <ol className="grid grid-cols-1 gap-4">
          <InChatGPT n={1} address={data.public_url} />
        </ol>
      ) : data?.available ? (
        <ol className="grid grid-cols-1 gap-4">
          <Program data={data} />
          <Details key={`${data.tunnel_id}`} data={data} />
          <Switch data={data} />
          <InChatGPT n={4} tunnelId={data.tunnel_id} />
        </ol>
      ) : (
        <p className="rounded-lg border border-dashed p-4 text-sm" role="status" data-testid="gpt-unavailable">
          {data?.reason === "admin"
            ? tt("gpt.needAdmin", "ChatGPT reaches this server through a tunnel that only its administrator can switch on. Ask whoever set up this Kanban Craft.")
            : data?.reason === "elsewhere"
              ? tt("gpt.elsewhere", "The tunnel is set up on the computer Kanban Craft runs on. Open this page there.")
              : tt("gpt.noServer", "This server can’t open a tunnel. ChatGPT can connect once Kanban Craft has a public https address.")}
        </p>
      )}
      {connected.length > 0 && (
        <p className="flex items-start gap-1.5 text-sm" role="status" data-testid="gpt-signed-in">
          <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-emerald-800 dark:text-emerald-300" aria-hidden="true" />
          {connected[0]!.last_used_at
            ? tt("gpt.used", "{{app}} is signed in, and last used Kanban Craft {{date}}.", { app: connected[0]!.app!, date: formatDateTime(connected[0]!.last_used_at) })
            : tt("gpt.signedIn", "{{app}} is signed in, but hasn’t used Kanban Craft yet.", { app: connected[0]!.app! })}
        </p>
      )}
      <Problems local={!data?.public_url} />
    </Panel>
  );
}

function useAction(run: () => Promise<Tunnel>, done?: string) {
  const qc = useQueryClient();
  const { t, tt } = useText();
  return useMutation({
    mutationFn: run,
    onSuccess: (now) => {
      qc.setQueryData(TUNNEL, now);
      if (done) toast.success(done);
    },
    onError: (err) => toast.error(reason(tt, err) ?? errorMessage(t, err)),
  });
}

function reason(tt: TT, err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  switch (err.code) {
    case "invalid_tunnel_id":
      return tt("gpt.badId", "A tunnel ID starts with “tunnel_”, followed by 32 letters and digits. Copy it from OpenAI’s Tunnels page.");
    case "api_key_required":
    case "invalid_api_key":
      return tt("gpt.badKey", "Enter a project’s API key. It starts with “sk-”; an administrator key (“sk-admin…”) isn’t accepted, because it could do far more than is needed.");
    case "tunnel_not_installed":
      return tt("gpt.first", "Get OpenAI’s tunnel program first.");
    case "tunnel_not_set_up":
      return tt("gpt.second", "Save the tunnel ID and the key first.");
    case "tunnel_key_unreadable":
      return tt("gpt.keyLost", "The saved key can’t be read on this computer or Windows account. Enter it again.");
    case "tunnel_storage":
      return tt("gpt.disk", "Kanban Craft couldn’t write to its data folder. Check that the disk isn’t full.");
    default:
      return null;
  }
}

const hint = "text-xs text-muted-foreground";

function Program({ data }: { data: Ready }) {
  const { tt } = useText();
  const install = useAction(tunnel.install);
  const mb = Math.round(data.download_bytes / 1_000_000);
  const why = {
    download: tt("gpt.noDownload", "The download didn’t work. Check the internet connection and try again."),
    checksum: tt("gpt.noChecksum", "The downloaded file isn’t the one that was tested, so it was removed. Try again later."),
    unpack: tt("gpt.noUnpack", "Windows couldn’t unpack the file. Security software may have blocked it."),
    disk: tt("gpt.disk", "Kanban Craft couldn’t write to its data folder. Check that the disk isn’t full."),
  };
  return (
    <Step n={1} title={tt("gpt.step1", "Get OpenAI’s tunnel program. It connects this computer to ChatGPT with outgoing connections only, so nothing here becomes public.")}>
      {data.installed ? (
        <p className="flex items-center gap-1.5 text-sm font-medium text-emerald-800 dark:text-emerald-300" data-testid="gpt-installed">
          <CircleCheckIcon className="size-4" aria-hidden="true" />
          {tt("gpt.installed", "Ready (version {{version}})", { version: data.version })}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button className="pointer-coarse:h-11" disabled={data.installing || install.isPending} onClick={() => install.mutate()} data-testid="gpt-install">
            {data.installing ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : <DownloadIcon aria-hidden="true" />}
            {data.installing ? tt("gpt.downloading", "Downloading…") : tt("gpt.install", "Download from OpenAI")}
          </Button>
          <span className={hint}>{tt("gpt.size", "{{mb}} MB from github.com/openai/tunnel-client, checked before use", { mb })}</span>
        </div>
      )}
      {data.install_problem && (
        <p role="alert" className="text-sm text-destructive">
          {why[data.install_problem]}
        </p>
      )}
    </Step>
  );
}

function Out({ href, children, testId }: { href: string; children: ReactNode; testId?: string }) {
  const { tt } = useText();
  return (
    <a href={href} target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "pointer-coarse:h-11")} data-testid={testId}>
      <ExternalLinkIcon aria-hidden="true" />
      {children}
      <span className="sr-only"> {tt("gpt.newTab", "(opens in a new tab)")}</span>
    </a>
  );
}

function Details({ data }: { data: Ready }) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const ids = useId();
  const [id, setId] = useState(data.tunnel_id ?? "");
  const [key, setKey] = useState("");
  const save = useMutation({
    mutationFn: () => tunnel.save({ tunnel_id: id.trim(), ...(key.trim() ? { api_key: key.trim() } : {}) }),
    onSuccess: (now) => {
      setKey("");
      qc.setQueryData(TUNNEL, now);
      toast.success(tt("gpt.saved", "Saved."));
    },
  });
  const forget = useAction(tunnel.forget, tt("gpt.forgotten", "The tunnel’s ID and key were removed."));
  const complete = !!data.tunnel_id && data.has_key;
  const changed = id.trim() !== (data.tunnel_id ?? "") || key.trim() !== "";
  return (
    <Step n={2} title={tt("gpt.step2", "At OpenAI, create a tunnel, and a restricted API key that may only read and use tunnels. Enter both here.")}>
      <div className="flex flex-wrap gap-2">
        <Out href={TUNNELS}>{tt("gpt.openTunnels", "Tunnels at OpenAI")}</Out>
        <Out href={KEYS}>{tt("gpt.openKeys", "API keys at OpenAI")}</Out>
      </div>
      <p className={hint}>
        {tt("gpt.step2Hint", "Create the tunnel for the same ChatGPT workspace you use. For the key choose “Restricted”, and under Tunnels allow Read and Use; leave everything else at None. If you don’t see the Tunnels page, an owner of your OpenAI organisation has to give you access.")}
      </p>
      <form
        className="grid grid-cols-1 gap-3 rounded-lg border p-3 sm:grid-cols-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
        data-testid="gpt-form"
      >
        <div className="grid min-w-0 content-start gap-1.5">
          <Label htmlFor={`${ids}-id`}>{tt("gpt.tunnelId", "Tunnel ID")}</Label>
          <Input id={`${ids}-id`} value={id} dir="ltr" spellCheck={false} autoComplete="off" placeholder="tunnel_…" required className="h-9 font-mono text-xs pointer-coarse:h-11" onChange={(e) => setId(e.target.value)} data-testid="gpt-id" />
        </div>
        <div className="grid min-w-0 content-start gap-1.5">
          <Label htmlFor={`${ids}-key`}>{tt("gpt.apiKey", "Restricted API key")}</Label>
          <Input
            id={`${ids}-key`}
            type="password"
            value={key}
            dir="ltr"
            autoComplete="off"
            placeholder={data.has_key ? tt("gpt.keyKept", "Saved; enter a new one to replace it") : "sk-…"}
            required={!data.has_key}
            aria-describedby={`${ids}-key-hint`}
            className="h-9 text-xs pointer-coarse:h-11"
            onChange={(e) => setKey(e.target.value)}
            data-testid="gpt-key"
          />
        </div>
        <p id={`${ids}-key-hint`} className={cn(hint, "sm:col-span-2")}>
          {tt("gpt.keyHint", "The key is encrypted for your Windows account on this computer, and is never shown again.")}
        </p>
        {save.error && (
          <p role="alert" className="text-sm text-destructive sm:col-span-2">
            {reason(tt, save.error) ?? errorMessage(t, save.error)}
          </p>
        )}
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button type="submit" className="pointer-coarse:h-11" disabled={save.isPending || !changed || !id.trim()} data-testid="gpt-save">
            {save.isPending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
            {tt("gpt.save", "Save")}
          </Button>
          {(data.tunnel_id || data.has_key) && (
            <Button
              type="button"
              variant="ghost"
              className="pointer-coarse:h-11"
              disabled={forget.isPending}
              onClick={() => window.confirm(tt("gpt.confirmForget", "Stop the tunnel and remove its ID and key from this computer?")) && forget.mutate()}
              data-testid="gpt-forget"
            >
              {tt("gpt.forget", "Remove")}
            </Button>
          )}
          {complete && !changed && (
            <span className="flex items-center gap-1.5 text-sm text-emerald-800 dark:text-emerald-300">
              <CircleCheckIcon className="size-4" aria-hidden="true" />
              {tt("gpt.complete", "Both are saved")}
            </span>
          )}
        </div>
      </form>
    </Step>
  );
}

function Switch({ data }: { data: Ready }) {
  const { tt } = useText();
  const start = useAction(tunnel.start);
  const stop = useAction(tunnel.stop);
  const possible = data.installed && !!data.tunnel_id && data.has_key;
  const good = data.state === "connected";
  const text = {
    off: tt("gpt.off", "Off"),
    starting: tt("gpt.starting", "Connecting…"),
    connected: tt("gpt.connected", "Connected to OpenAI"),
    retrying: tt("gpt.retrying", "Not connected; trying again by itself"),
  };
  const why: Record<string, string> = {
    key_refused: tt("gpt.keyRefused", "OpenAI refused the API key. Create a new one and enter it above."),
    not_allowed: tt("gpt.notAllowed", "This key may not use this tunnel. Give it the Tunnels permissions Read and Use, in the organisation the tunnel belongs to."),
    unknown_tunnel: tt("gpt.unknownTunnel", "OpenAI doesn’t know this tunnel ID. A new tunnel can take half a minute; otherwise copy its ID again."),
    offline: tt("gpt.offline", "OpenAI can’t be reached. Check the internet connection, a proxy or a firewall."),
    service: tt("gpt.service", "OpenAI’s service has a problem. This usually passes."),
    server_unreachable: tt("gpt.serverUnreachable", "The tunnel program can’t reach Kanban Craft on this computer. Security software may be blocking it."),
    program_ended: tt("gpt.programEnded", "The tunnel program stopped. If this goes on, remove it from the quarantine of your security software."),
  };
  return (
    <Step n={3} title={tt("gpt.step3", "Start the tunnel. It stays on, and starts again together with Kanban Craft, until you stop it.")}>
      <div className="flex flex-wrap items-center gap-3">
        {data.on ? (
          <Button variant="outline" className="pointer-coarse:h-11" disabled={stop.isPending} onClick={() => stop.mutate()} data-testid="gpt-stop">
            <SquareIcon aria-hidden="true" />
            {tt("gpt.stop", "Stop")}
          </Button>
        ) : (
          <Button className="pointer-coarse:h-11" disabled={!possible || start.isPending} onClick={() => start.mutate()} data-testid="gpt-start">
            <PlayIcon className="rtl:-scale-x-100" aria-hidden="true" />
            {tt("gpt.start", "Start the tunnel")}
          </Button>
        )}
        <span role="status" className={cn("flex items-center gap-1.5 text-sm font-medium [&_svg]:size-4", good && "text-emerald-800 dark:text-emerald-300", data.problem && "text-destructive")} data-testid="gpt-state" data-state={data.state}>
          {good ? <CircleCheckIcon aria-hidden="true" /> : data.problem ? <CircleAlertIcon aria-hidden="true" /> : data.state === "starting" ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : <CircleIcon aria-hidden="true" />}
          {text[data.state]}
        </span>
      </div>
      {data.problem && (
        <p className="text-sm" data-testid="gpt-problem">
          {why[data.problem] ?? data.problem}
        </p>
      )}
      {!possible && <p className={hint}>{tt("gpt.notYet", "Possible once steps 1 and 2 are done.")}</p>}
    </Step>
  );
}

/** The part that happens in ChatGPT; it is the same however ChatGPT gets here. */
function InChatGPT({ n, tunnelId, address }: { n: number; tunnelId?: string | null; address?: string }) {
  const { tt } = useText();
  const examples = [
    { about: tt("desk.aboutBoards", "Boards"), ask: tt("gpt.askBoards", "@Kanban Craft Show my boards, and for each one what is overdue.") },
    { about: tt("desk.aboutCards", "Cards"), ask: tt("gpt.askCards", "@Kanban Craft Add a card “Contact form” to the Backlog of my board “Website”, with a short description, then move “Logo” to Done.") },
    { about: tt("desk.aboutPeople", "Assignments"), ask: tt("gpt.askPeople", "@Kanban Craft Who can be assigned on “Website”? Assign “Contact form” to me, due Friday at 5 pm.") },
    { about: tt("desk.aboutLists", "Checklists"), ask: tt("gpt.askLists", "@Kanban Craft Add a checklist “Before launch” with five sensible items to “Contact form”, and tick off the first one.") },
    { about: tt("gpt.aboutAutomation", "Automation"), ask: tt("gpt.askAutomation", "@Kanban Craft Which card buttons does the board “Website” have? Press “Ready for review” on “Contact form”.") },
  ];
  return (
    <>
      <Step n={n} title={tt("gpt.stepAdd", "In ChatGPT on the web, open Plugins, choose the plus sign and “Add custom MCP server”.")}>
        <div className="flex">
          <Out href={PLUGINS} testId="gpt-plugins">
            {tt("gpt.openPlugins", "Open ChatGPT’s plugins")}
          </Out>
        </div>
        <ul className="grid list-disc gap-1 ps-4 text-sm">
          <li>{tt("gpt.addName", "Name: Kanban Craft")}</li>
          <li>{address ? tt("gpt.addUrl", "Connection: Server URL, with this address") : tt("gpt.addTunnel", "Connection: Tunnel, with this tunnel ID")}</li>
          <li>{tt("gpt.addOauth", "Authentication: OAuth. ChatGPT finds the rest by itself.")}</li>
          <li>{tt("gpt.addCreate", "Confirm that you want to continue, choose “Create as a plugin”, and install it.")}</li>
        </ul>
        {address ? <Code shown={address} label={tt("dev.endpoint", "Address")} testId="gpt-address" /> : tunnelId ? <Code shown={tunnelId} label={tt("gpt.tunnelId", "Tunnel ID")} testId="gpt-tunnel-copy" /> : null}
        <p className={hint}>
          {tt("gpt.addHint", "If “Add custom MCP server” is missing, your plan or the administrator of your ChatGPT workspace doesn’t allow it. In a company, ask them to allow custom MCP servers.")}
        </p>
      </Step>
      <Step n={n + 1} title={address ? tt("gpt.stepAllow", "Your browser opens Kanban Craft. Sign in if asked, choose what ChatGPT may do, and choose Allow.") : tt("gpt.stepAllowHere", "Your browser opens Kanban Craft. Do this on this computer: sign in if asked, choose what ChatGPT may do, and choose Allow.")}>
        <p className={hint}>
          {tt("gpt.scopeHint", "“Change cards” is enough for cards, assignments and checklists. Leave out “Delete for good” unless you need it, and pick single workspaces if ChatGPT shouldn’t see all of them. What it reads is processed by OpenAI under the terms of your account.")}
        </p>
      </Step>
      <Step n={n + 2} title={tt("gpt.stepAsk", "Start a new conversation, type @, choose Kanban Craft, and ask:")}>
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="gpt-examples">
          {examples.map((x) => (
            <li key={x.about} className="flex min-w-0 flex-col items-start gap-1.5 rounded-lg border bg-muted/50 p-2.5">
              <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <MessageSquareIcon className="size-3.5" aria-hidden="true" />
                {x.about}
              </span>
              <span className="flex-1 text-sm">{x.ask}</span>
              <Copy text={x.ask} label={x.about} />
            </li>
          ))}
        </ul>
        <p className={hint}>{tt("gpt.confirm", "ChatGPT asks before it changes something. Tools that only read are marked as such, and so are those that delete.")}</p>
      </Step>
    </>
  );
}

function Problems({ local }: { local: boolean }) {
  const { tt } = useText();
  const problems: { title: string; text: string }[] = [
    ...(local
      ? [
          {
            title: tt("gpt.pTunnel", "ChatGPT can’t reach the server, or doesn’t offer the tunnel"),
            text: tt("gpt.pTunnelHint", "Step 3 must say “Connected to OpenAI”, and this computer has to be on. The tunnel must belong to the ChatGPT workspace you are using; check that on OpenAI’s Tunnels page. A new tunnel can take half a minute to appear."),
          },
          {
            title: tt("gpt.pPage", "The page to allow access doesn’t open"),
            text: tt("gpt.pPageHint", "That page is on this computer, not on the internet: use the browser here, not a phone or another computer. Whether every browser opens it from ChatGPT couldn’t be tested yet."),
          },
        ]
      : []),
    {
      title: tt("gpt.pAgain", "ChatGPT asks to connect again"),
      text: tt("gpt.pAgainHint", "The connection was revoked, has expired, or ChatGPT hasn’t used it for 90 days. Connect again from the plugin’s page in ChatGPT."),
    },
    {
      title: tt("gpt.pScope", "ChatGPT says it isn’t allowed to do something"),
      text: tt("gpt.pScopeHint", "You didn’t tick that permission or workspace, or you don’t have the right yourself. Connect again and choose more."),
    },
    {
      title: tt("gpt.pTools", "ChatGPT doesn’t use Kanban Craft, or misses new tools"),
      text: tt("gpt.pToolsHint", "Type @ and choose Kanban Craft in the conversation. After an update of Kanban Craft, choose Refresh on the plugin’s page in ChatGPT."),
    },
  ];
  return (
    <div className="grid gap-1 border-t pt-3">
      <h3 className="text-sm font-medium">{tt("desk.trouble", "When something doesn’t work")}</h3>
      {problems.map((p) => (
        <details key={p.title} className="group text-sm">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded py-1 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 rtl:-scale-x-100" aria-hidden="true" />
            {p.title}
          </summary>
          <p className="max-w-prose ps-5.5 pb-1.5 text-muted-foreground">{p.text}</p>
        </details>
      ))}
      <p className="pt-1 text-xs text-muted-foreground">
        {local
          ? tt("gpt.removeLocal", "To disconnect, revoke ChatGPT under Access tokens above; it ends at once. You can then stop or remove the tunnel here, delete the plugin in ChatGPT, and delete the key and the tunnel at OpenAI.")
          : tt("gpt.remove", "To disconnect, revoke ChatGPT under Access tokens above; it ends at once. Then delete the plugin in ChatGPT.")}
      </p>
    </div>
  );
}
