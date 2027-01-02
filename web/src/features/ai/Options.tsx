// How Crafty is set up for this person: who answers, and what is sent. The
// choices are kept on this device and can be changed at any time.
import { useId, type ReactNode } from "react";
import { ArrowLeftIcon, KeyRoundIcon, UserRoundCogIcon } from "lucide-react";
import { useMe } from "@/app/queries";
import { Button, buttonVariants } from "@/components/ui/button";
import { Tick } from "@/features/account/parts";
import { useText } from "@/features/v3/text";
import type { AgentState, AiWay, Extras, WaysData } from "@/lib/api-ai";
import { Link } from "@/lib/router";
import { COMPANY } from "./parts";

export interface Saved extends Partial<Extras> {
  way?: AiWay;
  wide?: boolean;
  /** They have sent a question about several boards, and saw what that sends. */
  across?: boolean;
}

const place = (user: string) => `kc-crafty:${user}`;

export function savedChoices(user: string | undefined): Saved {
  if (!user) return {};
  try {
    const v = JSON.parse(localStorage.getItem(place(user)) ?? "{}") as Saved;
    return typeof v === "object" && v ? v : {};
  } catch {
    return {};
  }
}

export function saveChoices(user: string | undefined, change: Saved) {
  if (!user) return;
  try {
    localStorage.setItem(place(user), JSON.stringify({ ...savedChoices(user), ...change }));
  } catch {
    // Without storage the choice lasts as long as the page.
  }
}

/** The head of what opens in place of the conversation. */
export function Back({ title, onBack, testId }: { title: string; onBack: () => void; testId: string }) {
  const { tt } = useText();
  return (
    <div className="flex items-center gap-1">
      <Button variant="ghost" size="icon" className="size-9 pointer-coarse:size-11" onClick={onBack} aria-label={tt("agent.back", "Back to the conversation")} data-testid={testId} autoFocus>
        <ArrowLeftIcon className="rtl:rotate-180" aria-hidden="true" />
      </Button>
      <h3 className="font-semibold">{title}</h3>
    </div>
  );
}

interface Props {
  data: WaysData;
  way: AiWay | null;
  disabled: boolean;
  onWay: (way: AiWay) => void;
  onBack: () => void;
  /** What is sent. */
  children?: ReactNode;
}

export function Options({ data, way, disabled, onWay, onBack, children }: Props) {
  const { tt } = useText();
  const me = useMe().data;
  const { personal, organization } = data;
  return (
    <div className="grid min-w-0 gap-5" data-testid="agent-options">
      <Back title={tt("agent.options", "Crafty’s settings")} onBack={onBack} testId="agent-options-back" />
      {(personal.available || organization) && <Ways data={data} way={way} onChoose={onWay} disabled={disabled} />}
      {way && children}
      <section className="grid gap-2">
        <h4 className="text-sm font-medium">{tt("agent.connections", "Connections")}</h4>
        <Go to="/account/ai" icon={<UserRoundCogIcon />} title={tt("agent.toPlan", "My ChatGPT plan")} about={tt("agent.toPlanAbout", "Connect, test or disconnect your own plan")} />
        {me?.is_instance_admin && <Go to="/admin/ai" icon={<KeyRoundIcon />} title={tt("agent.toOrg", "Organization Claude")} about={tt("agent.toOrgAbout", "Key, connection test, workspaces, limits and costs")} />}
      </section>
      <p className="text-xs text-muted-foreground">{tt("agent.savedHere", "Your choices are saved on this device, for you only.")}</p>
    </div>
  );
}

function Go({ to, icon, title, about }: { to: string; icon: ReactNode; title: string; about: string }) {
  return (
    <Link to={to} className={buttonVariants({ variant: "outline", className: "h-auto justify-start gap-3 rounded-xl px-3 py-2.5 text-start whitespace-normal" })}>
      <span aria-hidden="true">{icon}</span>
      <span className="grid min-w-0">
        {title}
        <span className="text-xs font-normal text-muted-foreground">{about}</span>
      </span>
    </Link>
  );
}

/** One's own plan or the organization's Claude: chosen, never swapped. */
export function Ways({ data, way, onChoose, disabled }: { data: WaysData; way: AiWay | null; onChoose: (way: AiWay) => void; disabled: boolean }) {
  const { tt } = useText();
  const name = useId();
  const { organization: org, personal } = data;
  const ways: { id: AiWay; title: string; about: string; off: boolean }[] = [
    {
      id: "claude_api",
      title: tt("agent.orgClaude", "Organization Claude"),
      about: org ? tt("agent.orgPays", "{{model}}. Your organization pays.", { model: org.model }) : tt("agent.orgGone", "Not available any more"),
      off: !org,
    },
    {
      id: "chatgpt_plan",
      title: tt("agent.ownPlan", "My ChatGPT plan"),
      about: personal.connected ? tt("agent.ownCounts", "Counts towards your own limits.") : tt("agent.ownNot", "Not connected yet"),
      off: false,
    },
  ];
  const shown = ways.filter((w) => (w.id === "claude_api" ? org || way === w.id : personal.available || way === w.id));
  return (
    <fieldset className="grid min-w-0 gap-1.5 text-sm" data-testid="agent-ways">
      <legend className="mb-1.5 font-medium">{tt("agent.who", "Who answers")}</legend>
      {shown.map((w) => (
        <label key={w.id} className="flex cursor-pointer items-start gap-2 rounded-xl border p-2.5 has-checked:border-[#7c3aed] has-checked:bg-[#7c3aed]/5 pointer-coarse:min-h-11">
          <input type="radio" name={name} className="mt-0.5 size-4 shrink-0 accent-primary" checked={way === w.id} disabled={disabled || w.off} onChange={() => onChoose(w.id)} data-testid={`agent-way-${w.id}`} />
          <span className="min-w-0">
            {w.title}
            <span className="block text-xs text-muted-foreground">{w.about}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** What a question about a board sends, to whom, before it is sent. */
export function Sent({ data, way, extras, onExtras, disabled, talking }: { data: AgentState; way: AiWay; extras: Extras; onExtras: (x: Extras) => void; disabled: boolean; talking: boolean }) {
  const { tt } = useText();
  const who = COMPANY[way];
  const title = tt("agent.scope", "What is sent");
  return (
    <section aria-label={title} className="grid min-w-0 gap-2 text-sm" data-testid="agent-scope">
      <h4 className="font-medium">{title}</h4>
      <p>
        {tt("agent.sends", "Each question sends {{count}} cards of this board to {{who}}: titles, lists, dates, priorities, labels, names of people on them, open checklist items and links.", {
          one: "Each question sends {{count}} card of this board to {{who}}: its title, list, dates, priority, labels, names of people on it, open checklist items and links.",
          count: data.sent,
          who,
        })}{" "}
        {tt("agent.names", "The names of the board’s lists, labels and people go along, so that Crafty can use them.")}
        {data.left_out > 0 && ` ${tt("agent.leftOut", "Cards that don’t fit and are left out: {{n}}.", { n: data.left_out })}`}
        {data.linked_boards > 0 && ` ${tt("agent.linked", "Of linked cards on other boards you can open, only the title, list and board go along.")}`}
      </p>
      <p className="text-xs text-muted-foreground">{tt("agent.never", "Never sent: files, members’ email addresses, custom fields, and what looks like a password or key.")}</p>
      <OrgTerms data={data} way={way} />
      <div role="group" aria-label={tt("agent.also", "Also send")} className="grid gap-1.5 rounded-xl border p-3">
        <Tick checked={extras.descriptions} disabled={disabled} onChange={(on) => onExtras({ ...extras, descriptions: on })} testId="agent-descriptions">
          {tt("agent.descriptions", "Also send descriptions")}
        </Tick>
        <Tick checked={extras.comments} disabled={disabled} onChange={(on) => onExtras({ ...extras, comments: on })} testId="agent-comments">
          {tt("agent.comments", "Also send the latest comments")}
        </Tick>
        <p className="text-xs text-muted-foreground">{tt("agent.alsoWhy", "Answers get better with them, and more of the board leaves this server.")}</p>
      </div>
      {talking && <p className="text-xs text-muted-foreground">{tt("agent.anew", "Changing this starts a new conversation.")}</p>}
      <Exactly text={data.text} />
    </section>
  );
}

export function OrgTerms({ data, way }: { data: WaysData; way: AiWay }) {
  const { tt } = useText();
  const org = data.organization;
  if (way !== "claude_api" || !org) return null;
  return (
    <p className="text-xs text-muted-foreground" data-testid="agent-org-terms">
      {tt("agent.orgTerms", "It goes through your organization’s Claude account ({{model}}). Your administrator sees how much you ask, not what.", { model: org.model })}
      {org.kept_days && ` ${tt("org.kept", "Anthropic keeps what is sent to this model for {{n}} days.", { n: org.kept_days })}`} {tt("agent.orgLeft", "Questions left for you today: {{left}} of {{all}}.", { left: org.left_today, all: org.per_day })}
    </p>
  );
}

export function Exactly({ text }: { text: string }) {
  const { tt } = useText();
  const exactly = tt("agent.exactly", "See exactly what is sent");
  return (
    <details className="min-w-0">
      <summary className="w-fit cursor-pointer rounded underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-2" data-testid="agent-exactly">
        {exactly}
      </summary>
      <pre
        dir="ltr"
        tabIndex={0}
        role="region"
        aria-label={exactly}
        className="mt-2 max-h-64 overflow-auto rounded border bg-background p-2 font-mono text-xs whitespace-pre-wrap outline-none wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="agent-text"
      >
        {text}
      </pre>
    </details>
  );
}
