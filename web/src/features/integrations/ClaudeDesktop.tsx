// Claude Desktop: an extension to download and open, instead of commands. The
// steps from the token to the first question, questions to start with, and what
// to do when something doesn't work.
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRightIcon, CircleAlertIcon, DownloadIcon, KeyRoundIcon, MessageSquareIcon, MonitorDownIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { HelpLink } from "@/features/help/HelpLink";
import { useText } from "@/features/v3/text";
import { extensionFile } from "@/lib/api-integrations";
import { cn } from "@/lib/utils";
import { Code, Copy, Panel, Step, type Fresh } from "./parts";
import { EXTENSION_ENDPOINT } from "./setup";

export const DESKTOP_TOKEN = "Claude Desktop";

export function ClaudeDesktop({ endpoint, fresh, onNewToken }: { endpoint: string; fresh: Fresh | null; onNewToken: () => void }) {
  const { tt } = useText();
  const file = useQuery({ queryKey: ["integrations", "extension"], queryFn: extensionFile, staleTime: 60_000 });
  const windows = /Win/i.test(navigator.platform);
  const usual = endpoint.replace("//localhost:", "//127.0.0.1:") === EXTENSION_ENDPOINT;
  const examples = [
    { about: tt("desk.aboutBoards", "Boards"), ask: tt("desk.askBoards", "Show my Kanban Craft boards, and for each one what is overdue.") },
    { about: tt("desk.aboutCards", "Cards"), ask: tt("desk.askCards", "Create three cards in the Backlog of my board “Website” for a new contact page: design, text and form. Give each a short description.") },
    { about: tt("desk.aboutPeople", "Assignments"), ask: tt("desk.askPeople", "Who can be assigned on the board “Website”? Assign the card “Contact form” to me, due Friday at 5 pm.") },
    { about: tt("desk.aboutLists", "Checklists"), ask: tt("desk.askLists", "Add a checklist “Before launch” with five sensible items to the card “Contact form”, and tick off the first one.") },
  ];
  const problems: { title: string; text: ReactNode }[] = [
    {
      title: tt("desk.noOpen", "Opening the file does nothing, or another program opens"),
      text: tt("desk.noOpenHint", "Update Claude Desktop, then drag the file into its window under Settings → Plugins. If your organisation manages Claude Desktop, it may have to allow extensions first."),
    },
    {
      title: tt("desk.noAnswer", "“Kanban Craft isn’t answering”"),
      text: tt("desk.noAnswerHint", "Start Kanban Craft on this computer. Claude’s tools come back by themselves within seconds. If the address on this page is different, change it in Claude Desktop under Settings → Plugins → Kanban Craft."),
    },
    {
      title: tt("desk.noToken", "“This access token isn’t valid”"),
      text: tt("desk.noTokenHint", "It was revoked, has expired, or wasn’t copied completely. Create a new one above and paste it into the extension’s settings."),
    },
    {
      title: tt("desk.noScope", "Claude says it isn’t allowed to do something"),
      text: tt("desk.noScopeHint", "The token may lack that permission or workspace, or you may not have the right yourself. Create a token with what you need; permissions of an existing one can’t be changed."),
    },
    {
      title: tt("desk.noTools", "Claude doesn’t use Kanban Craft"),
      text: tt("desk.noToolsHint", "Start a new chat, and check in Claude Desktop under Settings → Plugins that Kanban Craft is switched on. Naming it in your question helps."),
    },
  ];

  return (
    <Panel
      icon={<MonitorDownIcon aria-hidden="true" />}
      title="Claude Desktop"
      testId="dev-desktop"
      action={
        <div className="flex items-center gap-2">
          <Badge variant="outline">{tt("desk.windows", "Windows")}</Badge>
          <HelpLink to="claude-desktop" about="Claude Desktop" />
        </div>
      }
    >
      <p className="max-w-prose text-sm text-muted-foreground">
        {tt("desk.intro", "Install a small extension, and work with your boards in ordinary conversations. No commands and no settings files.")}
      </p>
      {!windows && (
        <p className="flex items-start gap-1.5 text-sm" data-testid="desk-not-windows">
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {tt("desk.notWindows", "The extension runs on Windows only. Open this page on the Windows computer where you use Claude Desktop.")}
        </p>
      )}
      <ol className="grid grid-cols-1 gap-4">
        <Step n={1} title={tt("desk.step1", "Create an access token for Claude Desktop, and keep it at hand.")}>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" className="pointer-coarse:h-11" onClick={onNewToken} data-testid="desk-token">
              <KeyRoundIcon aria-hidden="true" />
              {tt("desk.newToken", "Create a token")}
            </Button>
            {fresh && <Copy text={fresh.secret} label={tt("dev.token", "token")} />}
          </div>
          <p className="text-xs text-muted-foreground">
            {tt("desk.tokenHint", "“Change cards” is enough for cards, assignments and checklists. Add “Manage workspaces and boards” if Claude should create boards. Leave out “Delete for good” unless you need it.")}
          </p>
        </Step>
        <Step n={2} title={tt("desk.step2", "Download the extension.")}>
          {file.isPending ? (
            <Skeleton className="h-8 w-64" />
          ) : file.data ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <a href={file.data.href} download="kanban-craft.mcpb" className={cn(buttonVariants(), "pointer-coarse:h-11")} data-testid="desk-download">
                <DownloadIcon aria-hidden="true" />
                {tt("desk.download", "Download Claude Desktop Extension")}
              </a>
              <span className="text-xs text-muted-foreground">
                <span dir="ltr">kanban-craft.mcpb</span>
                {file.data.bytes ? ` · ${tt("desk.size", "{{kb}} KB", { kb: Math.round(file.data.bytes / 1024) })}` : ""}
              </span>
            </div>
          ) : (
            <p className="text-sm" role="status" data-testid="desk-missing">
              {tt("desk.missing", "This server has no copy of the extension yet. It is made when Kanban Craft is started with “Start Kanban Craft”.")}
            </p>
          )}
        </Step>
        <Step n={3} title={tt("desk.step3", "Open the downloaded file. Claude Desktop shows what it does; choose Install.")}>
          <p className="text-xs text-muted-foreground">{tt("desk.openHint", "Or drag the file into Claude Desktop under Settings → Plugins (Extensions in older versions). It may warn that the extension isn’t from its own directory; that is right, it comes from your Kanban Craft.")}</p>
        </Step>
        <Step n={4} title={usual ? tt("desk.step4", "Paste the token. The server address is already right.") : tt("desk.step4Address", "Enter this server address, paste the token, and save.")}>
          <Code shown={usual ? EXTENSION_ENDPOINT : endpoint} label={tt("desk.address", "server address")} testId="desk-address" />
          <p className="text-xs text-muted-foreground">{tt("desk.stored", "Claude Desktop keeps the token in the computer’s protected storage, not in a readable settings file.")}</p>
        </Step>
        <Step n={5} title={tt("desk.step5", "Make sure the extension is switched on, start a new chat, and ask:")}>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="desk-examples">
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
          <p className="text-xs text-muted-foreground">{tt("desk.approve", "Claude may ask before it uses a tool. You choose when, for reading and for changes, in Claude Desktop under Settings → Plugins → Kanban Craft → Tool permissions.")}</p>
        </Step>
      </ol>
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
        <p className="pt-1 text-xs text-muted-foreground">{tt("desk.remove", "To disconnect, revoke the token above, or remove the extension in Claude Desktop under Settings → Plugins.")}</p>
      </div>
    </Panel>
  );
}
