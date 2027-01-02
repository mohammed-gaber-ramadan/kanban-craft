// "My work": every open card and checklist item assigned to me, across all my
// workspaces and boards, grouped by when it is due. Sort and narrow it down;
// open any card, or the card an item is on.
import "@/lib/i18n-extra";
import { lazy, Suspense, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import type { Scope } from "@/lib/api-ai";
import { pro } from "@/lib/api-productivity";
import { PRIORITY_KEY, PRIORITY_LEVELS, priorityOf } from "@/lib/priority";
import { errorMessage } from "@/app/errors";
import { keys } from "@/app/queries";
import { cn } from "@/lib/utils";
import { asWork, facts, useLiveRefresh, WORK_GROUPS, workGroup, WorkRow, type Work, type WorkGroup } from "./work";

const CraftyHere = lazy(() => import("./CraftyHere"));

type Sort = "due" | "priority" | "updated" | "title";
type Kind = "" | Work["kind"];

const due = (w: Work) => {
  const at = facts(w).due_at;
  return at ? Date.parse(at) : Number.MAX_SAFE_INTEGER;
};
// Checklist items have no priority or change date of their own: they come after the cards that do.
const priorityFor = (w: Work) => (w.kind === "card" ? priorityOf(w.card.priority) : 0);
const updated = (w: Work) => (w.kind === "card" ? Date.parse(w.card.updated_at) : 0);
const sorters: Record<Sort, (a: Work, b: Work) => number> = {
  due: (a, b) => due(a) - due(b) || priorityFor(b) - priorityFor(a),
  priority: (a, b) => priorityFor(b) - priorityFor(a) || due(a) - due(b),
  updated: (a, b) => updated(b) - updated(a) || due(a) - due(b),
  title: (a, b) => facts(a).title.localeCompare(facts(b).title, undefined, { sensitivity: "base", numeric: true }),
};

const labelClass = "text-xs font-medium text-muted-foreground";

export default function MyWorkPage() {
  const { t } = useTranslation();
  const ids = useId();
  const query = useQuery({ queryKey: keys.myWork, queryFn: pro.myWork, staleTime: 10_000, refetchInterval: 60_000, refetchOnMount: "always", refetchOnWindowFocus: true });
  useLiveRefresh([keys.myWork]);
  const [text, setText] = useState("");
  const [workspace, setWorkspace] = useState("");
  const [priority, setPriority] = useState("");
  const [sort, setSort] = useState<Sort>("due");
  const [kind, setKind] = useState<Kind>("");
  const [showDone, setShowDone] = useState(false);

  useEffect(() => {
    document.title = t("page.myWork");
  }, [t]);

  const data = query.data;
  const work = useMemo(() => data && asWork(data.cards, data.items), [data]);
  const workspaces = useMemo(() => [...new Map((work ?? []).map((w) => [facts(w).workspace_id, facts(w).workspace_name])).entries()], [work]);
  const groups = useMemo(() => {
    const needle = text.trim().toLowerCase();
    const shown = (work ?? []).filter(
      (w) =>
        (!kind || w.kind === kind) &&
        (!needle || facts(w).search.toLowerCase().includes(needle)) &&
        (!workspace || facts(w).workspace_id === workspace) &&
        (priority === "" || (w.kind === "card" && priorityOf(w.card.priority) === Number(priority))),
    );
    const map = new Map<WorkGroup, Work[]>(WORK_GROUPS.map((g) => [g, []]));
    for (const w of shown) map.get(workGroup(w))!.push(w);
    for (const list of map.values()) list.sort(sorters[sort]);
    return map;
  }, [work, text, workspace, priority, sort, kind]);
  // Crafty starts with what the page shows.
  const scope = useMemo<Scope>(() => ({ workspaces: workspace ? [workspace] : [], boards: [], mine: true, due: null, priority: priority === "" ? null : Number(priority), blocked: false }), [workspace, priority]);
  const open = (of: Work["kind"]) => WORK_GROUPS.filter((g) => g !== "done").reduce((n, g) => n + groups.get(g)!.filter((w) => w.kind === of).length, 0);

  return (
    <div className="mx-auto grid w-full max-w-4xl gap-5 p-4 sm:p-6" data-testid="my-work">
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("myWork.title")}</h1>
        <p className="text-sm text-muted-foreground" data-testid="my-work-summary">
          {data ? t("v3.myWork.summary", { defaultValue: "Open cards: {{cards}} · Checklist items: {{items}}", cards: open("card"), items: open("item") }) : t("myWork.intro")}
        </p>
      </header>
      <Suspense fallback={<Skeleton className="h-36" />}>
        <CraftyHere at="work" scope={scope} places={workspaces.map(([id, name]) => ({ id, name }))} />
      </Suspense>
      <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-3">
        <label className="grid min-w-48 flex-1 gap-1 text-xs font-medium text-muted-foreground">
          {t("myWork.find")}
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={t("myWork.findPlaceholder")} className="h-8" data-testid="my-work-find" />
        </label>
        {workspaces.length > 1 && (
          <div className="grid gap-1">
            <label className={labelClass} htmlFor={`${ids}-ws`}>
              {t("myWork.workspace")}
            </label>
            <SelectField
              id={`${ids}-ws`}
              size="sm"
              className="w-44"
              value={workspace}
              onValueChange={setWorkspace}
              options={[{ value: "", label: t("myWork.allWorkspaces") }, ...workspaces.map(([id, name]) => ({ value: id, label: name }))]}
              data-testid="my-work-workspace"
            />
          </div>
        )}
        <div className="grid gap-1">
          <label className={labelClass} htmlFor={`${ids}-kind`}>
            {t("v3.myWork.show", { defaultValue: "Show" })}
          </label>
          <SelectField
            id={`${ids}-kind`}
            size="sm"
            className="w-44"
            value={kind}
            onValueChange={(v) => setKind(v as Kind)}
            options={[
              { value: "", label: t("v3.myWork.everything", { defaultValue: "Cards and items" }) },
              { value: "card", label: t("v3.myWork.onlyCards", { defaultValue: "Only cards" }) },
              { value: "item", label: t("v3.myWork.onlyItems", { defaultValue: "Only checklist items" }) },
            ]}
            data-testid="my-work-kind"
          />
        </div>
        <div className="grid gap-1">
          <label className={labelClass} htmlFor={`${ids}-priority`}>
            {t("filters.priority")}
          </label>
          <SelectField
            id={`${ids}-priority`}
            size="sm"
            className="w-40"
            value={priority}
            onValueChange={setPriority}
            options={[{ value: "", label: t("filters.all") }, ...PRIORITY_LEVELS.map((p) => ({ value: String(p), label: t(`priority.${PRIORITY_KEY[p]}`) }))]}
            data-testid="my-work-priority"
          />
        </div>
        <div className="grid gap-1">
          <label className={labelClass} htmlFor={`${ids}-sort`}>
            {t("myWork.sortBy")}
          </label>
          <SelectField
            id={`${ids}-sort`}
            size="sm"
            className="w-40"
            value={sort}
            onValueChange={(v) => setSort(v as Sort)}
            options={(["due", "priority", "updated", "title"] as Sort[]).map((s) => ({ value: s, label: t(`sort.${s}`) }))}
            data-testid="my-work-sort"
          />
        </div>
        <label className="inline-flex h-8 items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-primary" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
          {t("myWork.showDone")}
        </label>
      </div>
      {query.isPending && (
        <div className="grid gap-2">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      )}
      {query.error && (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(t, query.error)}
        </p>
      )}
      {work && work.length === 0 && (
        <div className="rounded-xl border border-dashed p-8 text-center">
          <p className="font-medium">{t("myWork.emptyTitle")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t("myWork.emptyBody")}</p>
        </div>
      )}
      {work &&
        work.length > 0 &&
        WORK_GROUPS.filter((g) => g !== "done" || showDone).map((g) => {
          const list = groups.get(g)!;
          return (
            <section key={g} aria-labelledby={`${ids}-${g}`} className="grid gap-2" data-testid={`work-group-${g}`}>
              <h2 id={`${ids}-${g}`} className={cn("flex items-center gap-2 text-sm font-semibold", g === "overdue" && list.length > 0 && "text-red-700 dark:text-red-300")}>
                {t(`myWork.group.${g}`)}
                <span className="rounded-full bg-muted px-2 text-xs font-medium text-muted-foreground">{list.length}</span>
              </h2>
              {list.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("myWork.groupEmpty")}</p>
              ) : (
                <ul className="grid gap-1.5">
                  {list.map((w) => (
                    <WorkRow key={facts(w).id} work={w} showWorkspace={workspaces.length > 1} />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
    </div>
  );
}
