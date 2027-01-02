// How the boards somebody can open are doing, by fixed rules that are shown
// with their reasons (ADR-0046). Counted by the server, without any assistant.
import "@/lib/i18n-extra";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleCheckIcon, CircleDashedIcon, EyeIcon, TriangleAlertIcon } from "lucide-react";
import { useMe } from "@/app/queries";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { HelpLink } from "@/features/help/HelpLink";
import { useText } from "@/features/v3/text";
import { across, EVERYTHING, type HealthState } from "@/lib/api-ai";
import { userZone } from "@/lib/dates";
import { Link } from "@/lib/router";
import { reasonsText, stateText } from "./words";

const FEW = 5;
const LOOK: Record<HealthState, { icon: typeof EyeIcon; tone: string }> = {
  needs_attention: { icon: TriangleAlertIcon, tone: "text-red-700 dark:text-red-300" },
  watch: { icon: EyeIcon, tone: "text-amber-800 dark:text-amber-300" },
  on_track: { icon: CircleCheckIcon, tone: "text-emerald-700 dark:text-emerald-300" },
  no_open_work: { icon: CircleDashedIcon, tone: "text-muted-foreground" },
};

export default function Projects() {
  const { tt } = useText();
  const me = useMe().data?.id;
  const tz = userZone();
  const [all, setAll] = useState(false);
  const query = useQuery({ queryKey: ["overview", me, tz, EVERYTHING], queryFn: () => across.overview(tz, EVERYTHING), staleTime: 60_000, refetchOnMount: "always" });
  const data = query.data?.user_id === me ? query.data : undefined;
  const shown = all ? data?.projects : data?.projects.slice(0, FEW);
  const names = new Map(data?.places.map((p) => [p.id, p.name]));
  const f = data?.facts;
  return (
    <section className="grid gap-3" aria-labelledby="home-projects" data-testid="home-projects">
      <div className="flex items-center justify-between gap-2">
        <h2 id="home-projects" className="text-base font-semibold">
          {tt("projects.title", "How projects are doing")}
        </h2>
        <HelpLink to="my-work?at=projects" about={tt("projects.title", "How projects are doing")} />
      </div>
      {query.isPending ? (
        <Skeleton className="h-40" />
      ) : !data || !f ? (
        <p className="text-sm text-muted-foreground">{tt("projects.failed", "This couldn’t be loaded right now.")}</p>
      ) : data.projects.length === 0 ? (
        <p className="text-sm text-muted-foreground">{tt("projects.none", "There is no board you can open yet.")}</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground" data-testid="home-projects-sum">
            {tt("projects.sum", "{{open}} open cards on {{count}} boards: {{overdue}} overdue, {{blocked}} blocked, {{week}} due within 7 days.", {
              one: "{{open}} open cards on {{count}} board: {{overdue}} overdue, {{blocked}} blocked, {{week}} due within 7 days.",
              count: f.boards,
              open: f.open,
              overdue: f.overdue,
              blocked: f.blocked,
              week: f.due_today + f.due_next_7_days,
            })}
          </p>
          <ul className="grid divide-y rounded-xl border bg-card">
            {shown!.map((p) => {
              const { state, reasons } = p.health!;
              const { icon: Icon, tone } = LOOK[state];
              return (
                <li key={p.id} className="flex min-w-0 items-start gap-2.5 px-3 py-2.5" data-testid="project" data-state={state}>
                  <Icon className={`mt-0.5 size-4 shrink-0 ${tone}`} aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <Link to={`/w/${p.workspace_id}/b/${p.id}`} className="block rounded text-sm font-medium underline-offset-2 outline-none wrap-anywhere hover:underline focus-visible:ring-2 focus-visible:ring-ring" dir="auto">
                      {p.title}
                    </Link>
                    <p className="text-xs wrap-anywhere text-muted-foreground">
                      <span className={`font-medium ${tone}`}>{stateText(tt, state)}</span>
                      {reasons.length > 0 && `: ${reasonsText(tt, reasons)}`}
                      {names.size > 1 && ` · ${names.get(p.workspace_id)}`}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
          {data.projects.length > FEW && (
            <Button variant="ghost" size="sm" className="justify-self-start pointer-coarse:h-11" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? tt("projects.fewer", "Show fewer") : tt("projects.all", "Show all {{n}}", { n: data.projects.length })}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
