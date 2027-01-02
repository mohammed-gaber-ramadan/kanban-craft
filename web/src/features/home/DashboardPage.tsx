// Home: what needs me now (overdue and due soon), my workload, the boards I
// use (recent and starred) and what others recently changed on my cards. Every
// number and item leads somewhere.
import "@/lib/i18n-extra";
import { lazy, Suspense, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { ArrowRightIcon, ClockIcon, StarIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { type BoardLink } from "@/lib/api";
import { pro } from "@/lib/api-productivity";
import { backgroundOf } from "@/lib/backgrounds";
import { dueCategory } from "@/lib/filters";
import { Link, navigate } from "@/lib/router";
import { errorMessage } from "@/app/errors";
import { keys, useMe, useWorkspaces } from "@/app/queries";
import { CreateWorkspaceForm } from "@/features/workspaces/CreateWorkspaceForm";
import { FeedLine } from "@/features/views/ActivitySheet";
import { cn } from "@/lib/utils";
import { asWork, cardLink, facts, useLiveRefresh, workGroup, WorkRow } from "./work";

// After the page itself: asking Crafty, and how the boards are doing.
const CraftyHere = lazy(() => import("./CraftyHere"));
const Projects = lazy(() => import("./Projects"));

function BoardTiles({ boards, testId, empty }: { boards: BoardLink[]; testId: string; empty: string }) {
  if (boards.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="grid gap-2 sm:grid-cols-2" data-testid={testId}>
      {boards.map((b) => (
        <li key={b.id}>
          <Link to={`/w/${b.workspace_id}/b/${b.id}`} className="flex items-center gap-3 rounded-lg border bg-card p-2 outline-none hover:border-primary/40 focus-visible:ring-2 focus-visible:ring-ring" data-testid="board-link">
            <span aria-hidden="true" className="h-9 w-12 shrink-0 rounded-md" style={{ background: backgroundOf(b.background).swatch }} />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium" dir="auto">
                {b.title}
              </span>
              <span className="block truncate text-xs text-muted-foreground">{b.workspace_name}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function DashboardPage() {
  const { t } = useTranslation();
  const me = useMe().data;
  const workspaces = useWorkspaces();
  const query = useQuery({ queryKey: keys.dashboard, queryFn: pro.dashboard, staleTime: 10_000, refetchInterval: 60_000, refetchOnMount: "always", refetchOnWindowFocus: true });
  useLiveRefresh([keys.dashboard, keys.myWork]);
  useEffect(() => {
    document.title = t("page.home");
  }, [t]);

  const d = query.data?.dashboard;
  const items = query.data?.items;
  const summary = useMemo(() => {
    const now = new Date();
    const work = asWork(d?.work, items);
    const open = work.filter((w) => !facts(w).done);
    return {
      open: open.length,
      overdue: open.filter((w) => workGroup(w, now) === "overdue").length,
      today: open.filter((w) => workGroup(w, now) === "today").length,
      week: open.filter((w) => dueCategory(facts(w).due_at, false, now) === "week").length,
      done: work.length - open.length,
      attention: open
        .filter((w) => facts(w).due_at)
        .sort((a, b) => Date.parse(facts(a).due_at!) - Date.parse(facts(b).due_at!))
        .slice(0, 6),
      perWorkspace: [...open.reduce((m, w) => m.set(facts(w).workspace_name, (m.get(facts(w).workspace_name) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]),
    };
  }, [d, items]);

  if (workspaces.data && workspaces.data.length === 0) {
    return (
      <div className="board-canvas flex flex-1 items-center justify-center p-4">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>
              <h1 className="text-lg font-semibold">{t("workspace.welcomeTitle")}</h1>
            </CardTitle>
            <CardDescription>{t("workspace.welcomeBody")}</CardDescription>
          </CardHeader>
          <CardContent>
            <CreateWorkspaceForm />
          </CardContent>
        </Card>
      </div>
    );
  }

  const maxLoad = Math.max(1, ...summary.perWorkspace.map(([, n]) => n));
  const tiles = [
    { key: "open", value: summary.open, to: "/my-work" },
    { key: "overdue", value: summary.overdue, to: "/my-work", alert: summary.overdue > 0 },
    { key: "today", value: summary.today, to: "/my-work" },
    { key: "week", value: summary.week, to: "/my-work" },
  ];

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-6 p-4 sm:p-6" data-testid="dashboard">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{me ? t("home.greeting", { name: me.display_name.split(" ")[0] }) : t("shell.home")}</h1>
        <p className="text-sm text-muted-foreground">{t("home.intro")}</p>
      </header>
      <Suspense fallback={<Skeleton className="h-36" />}>
        <CraftyHere at="home" />
      </Suspense>
      {query.error && (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(t, query.error)}
        </p>
      )}
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="home-summary">
        {tiles.map((x) => (
          <li key={x.key}>
            <Link to={x.to} className="block rounded-xl border bg-card p-4 outline-none hover:border-primary/40 focus-visible:ring-2 focus-visible:ring-ring" data-testid={`home-${x.key}`}>
              <span className="block text-xs text-muted-foreground">{t(`home.tile.${x.key}`)}</span>
              {query.isPending ? <Skeleton className="mt-1 h-8 w-10" /> : <span className={cn("block text-3xl font-semibold tabular-nums", x.alert && "text-destructive")}>{x.value}</span>}
            </Link>
          </li>
        ))}
      </ul>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className="grid content-start gap-3" aria-labelledby="home-attention">
          <div className="flex items-center justify-between">
            <h2 id="home-attention" className="flex items-center gap-2 text-base font-semibold">
              <ClockIcon className="size-4 text-muted-foreground" aria-hidden="true" />
              {t("home.attention")}
            </h2>
            <Link to="/my-work" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "h-8")}>
              {t("home.allMyWork")}
              <ArrowRightIcon className="rtl:rotate-180" aria-hidden="true" />
            </Link>
          </div>
          {query.isPending ? (
            <Skeleton className="h-32" />
          ) : summary.attention.length === 0 ? (
            <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{t("home.nothingDue")}</p>
          ) : (
            <ul className="grid gap-1.5" data-testid="home-attention-list">
              {summary.attention.map((w) => (
                <WorkRow key={facts(w).id} work={w} />
              ))}
            </ul>
          )}
          <h2 className="mt-3 text-base font-semibold">{t("home.activity")}</h2>
          {query.isPending ? (
            <Skeleton className="h-32" />
          ) : (d?.activity ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("home.noActivity")}</p>
          ) : (
            <ol className="grid gap-4 rounded-xl border bg-card p-4" data-testid="home-activity">
              {d!.activity.map((e) => (
                <FeedLine key={e.id} entry={e} showBoard onOpenCard={(x) => x.card_id && navigate(cardLink({ workspace_id: x.workspace_id, board_id: x.board_id, id: x.card_id }))} />
              ))}
            </ol>
          )}
        </section>
        <div className="grid content-start gap-6">
          <Suspense fallback={<Skeleton className="h-40" />}>
            <Projects />
          </Suspense>
          <section className="grid gap-3" aria-labelledby="home-recent">
            <h2 id="home-recent" className="text-base font-semibold">
              {t("home.recent")}
            </h2>
            {query.isPending ? <Skeleton className="h-24" /> : <BoardTiles boards={d?.recent_boards ?? []} testId="home-recent-boards" empty={t("home.noRecent")} />}
          </section>
          <section className="grid gap-3" aria-labelledby="home-starred">
            <h2 id="home-starred" className="flex items-center gap-2 text-base font-semibold">
              <StarIcon className="size-4 fill-amber text-amber" aria-hidden="true" />
              {t("home.starred")}
            </h2>
            {query.isPending ? <Skeleton className="h-16" /> : <BoardTiles boards={d?.favorites ?? []} testId="home-starred-boards" empty={t("home.noStarred")} />}
          </section>
          <section className="grid gap-3" aria-labelledby="home-workload">
            <h2 id="home-workload" className="text-base font-semibold">
              {t("home.workload")}
            </h2>
            {summary.perWorkspace.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("home.noWork")}</p>
            ) : (
              <ul className="grid gap-2" data-testid="home-workload">
                {summary.perWorkspace.map(([name, n]) => (
                  <li key={name} className="grid grid-cols-[minmax(0,8rem)_1fr_2.5rem] items-center gap-3 text-sm">
                    <span className="truncate">{name}</span>
                    <span className="h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                      <span className="block h-full rounded-full bg-primary" style={{ width: `${(n / maxLoad) * 100}%` }} />
                    </span>
                    <span className="text-end tabular-nums">{n}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-muted-foreground">{t("home.completedCount", { count: summary.done })}</p>
          </section>
        </div>
      </div>
    </div>
  );
}
