// "My work": every open card assigned to me, across all my workspaces and
// boards, grouped by when it is due. Sort and narrow it down; open any card.
import "@/lib/i18n-extra";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { type WorkCard } from "@/lib/api";
import { pro } from "@/lib/api-productivity";
import { PRIORITY_KEY, PRIORITY_LEVELS, priorityOf } from "@/lib/priority";
import { errorMessage } from "@/app/errors";
import { keys } from "@/app/queries";
import { cn } from "@/lib/utils";
import { useLiveRefresh, WORK_GROUPS, workGroup, WorkRow, type WorkGroup } from "./work";

type Sort = "due" | "priority" | "updated" | "title";

const sorters: Record<Sort, (a: WorkCard, b: WorkCard) => number> = {
  due: (a, b) => (a.due_at ? Date.parse(a.due_at) : Infinity) - (b.due_at ? Date.parse(b.due_at) : Infinity) || priorityOf(b.priority) - priorityOf(a.priority),
  priority: (a, b) => priorityOf(b.priority) - priorityOf(a.priority) || (a.due_at ? Date.parse(a.due_at) : Infinity) - (b.due_at ? Date.parse(b.due_at) : Infinity),
  updated: (a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at),
  title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true }),
};

const labelClass = "text-xs font-medium text-muted-foreground";

export default function MyWorkPage() {
  const { t } = useTranslation();
  const ids = useId();
  const query = useQuery({ queryKey: keys.myWork, queryFn: pro.myWork, staleTime: 10_000, refetchInterval: 60_000, refetchOnWindowFocus: true });
  useLiveRefresh([keys.myWork]);
  const [text, setText] = useState("");
  const [workspace, setWorkspace] = useState("");
  const [priority, setPriority] = useState("");
  const [sort, setSort] = useState<Sort>("due");
  const [showDone, setShowDone] = useState(false);

  useEffect(() => {
    document.title = t("page.myWork");
  }, [t]);

  const cards = query.data?.cards;
  const workspaces = useMemo(() => [...new Map((cards ?? []).map((c) => [c.workspace_id, c.workspace_name])).entries()], [cards]);
  const groups = useMemo(() => {
    const needle = text.trim().toLowerCase();
    const shown = (cards ?? []).filter(
      (c) =>
        (!needle || c.title.toLowerCase().includes(needle) || c.board_title.toLowerCase().includes(needle)) &&
        (!workspace || c.workspace_id === workspace) &&
        (priority === "" || priorityOf(c.priority) === Number(priority)),
    );
    const map = new Map<WorkGroup, WorkCard[]>(WORK_GROUPS.map((g) => [g, []]));
    for (const c of shown) map.get(workGroup(c))!.push(c);
    for (const list of map.values()) list.sort(sorters[sort]);
    return map;
  }, [cards, text, workspace, priority, sort]);
  const open = WORK_GROUPS.filter((g) => g !== "done").reduce((n, g) => n + groups.get(g)!.length, 0);

  return (
    <div className="mx-auto grid w-full max-w-4xl gap-5 p-4 sm:p-6" data-testid="my-work">
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("myWork.title")}</h1>
        <p className="text-sm text-muted-foreground">{query.data ? t("myWork.summary", { count: open }) : t("myWork.intro")}</p>
      </header>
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
      {cards && cards.length === 0 && (
        <div className="rounded-xl border border-dashed p-8 text-center">
          <p className="font-medium">{t("myWork.emptyTitle")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t("myWork.emptyBody")}</p>
        </div>
      )}
      {cards &&
        cards.length > 0 &&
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
                  {list.map((c) => (
                    <WorkRow key={c.id} card={c} showWorkspace={workspaces.length > 1} />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
    </div>
  );
}
