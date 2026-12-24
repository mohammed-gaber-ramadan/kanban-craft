// Board filters (combine freely; results update live), the view-only sort and
// personal saved filters (apply, rename, update, delete, mark one as preferred
// for this board).
import "@/lib/i18n-extra";
import { useEffect, useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { BookmarkIcon, PencilIcon, SaveIcon, StarIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { type BoardDetail, type SavedFilter } from "@/lib/api";
import { pro } from "@/lib/api-productivity";
import { DUE_FILTERS, EMPTY_FILTERS, filterQuery, parseView, SORT_KEYS, type BoardViewState, type SortKey } from "@/lib/filters";
import { labelColor } from "@/lib/labels";
import { PRIORITY_KEY, PRIORITY_LEVELS, PriorityIcon } from "@/lib/priority";
import { errorMessage } from "@/app/errors";
import { keys, useMe } from "@/app/queries";
import { cn } from "@/lib/utils";
import { FieldFilters } from "@/features/v3/FieldFilters";
import { Section, selectClass, Toggle } from "./shared";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  state: BoardViewState;
  onChange: (next: Partial<BoardViewState>) => void;
  shown: number;
  onClose: () => void;
}

const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

export default function FilterSheet({ workspaceId, board, state, onChange, shown, onClose }: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const me = useMe().data?.id;
  const ids = useId();
  const rtl = document.documentElement.dir === "rtl";
  const [q, setQ] = useState(state.q);
  // Typing updates the board after a short pause.
  useEffect(() => {
    if (q === state.q) return;
    const id = window.setTimeout(() => onChange({ q }), 250);
    return () => window.clearTimeout(id);
  }, [q, state.q, onChange]);

  const savedKey = keys.savedFilters(workspaceId, board.id);
  const saved = useQuery({ queryKey: savedKey, queryFn: () => pro.savedFilters(workspaceId, board.id) });
  const current = filterQuery(state);
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameTo, setRenameTo] = useState("");

  async function run(action: () => Promise<unknown>, done: string) {
    try {
      await action();
      toast.success(done);
      void qc.invalidateQueries({ queryKey: savedKey });
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    void run(() => pro.createFilter(workspaceId, board.id, { name: name.trim(), query: current }), t("filters.saved", { name: name.trim() })).then(() => setName(""));
  }

  function apply(f: SavedFilter) {
    const p = parseView(f.query);
    // Filters only: the current view and view sort stay as they are.
    onChange({ q: p.q, members: p.members, unassigned: p.unassigned, labels: p.labels, priorities: p.priorities, due: p.due, mine: p.mine, status: p.status });
    setQ(p.q);
    toast.success(t("filters.applied", { name: f.name }));
  }

  const people = board.people ?? [];
  const labels = board.labels ?? [];

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side={rtl ? "left" : "right"}
        className="w-full gap-0 overflow-y-auto data-[side=left]:w-full data-[side=right]:w-full sm:max-w-md data-[side=left]:sm:max-w-md data-[side=right]:sm:max-w-md"
        data-testid="filter-sheet"
      >
        <SheetHeader className="border-b">
          <SheetTitle>{t("filters.title")}</SheetTitle>
          <SheetDescription role="status" aria-live="polite" data-testid="filter-count">
            {t("filters.showing", { count: board.cards.length, shown, total: board.cards.length })}
          </SheetDescription>
        </SheetHeader>
        <div className="grid gap-6 p-4">
          <Section title={t("filters.keyword")} id={`${ids}-q`}>
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t("filters.keywordPlaceholder")}
              aria-labelledby={`${ids}-q`}
              maxLength={100}
              data-testid="filter-keyword"
            />
          </Section>

          <Section title={t("filters.people")} id={`${ids}-m`}>
            <div className="flex flex-wrap gap-2">
              <Toggle pressed={state.mine} onClick={() => onChange({ mine: !state.mine })} testId="filter-mine">
                {t("toolbar.mine")}
              </Toggle>
              <Toggle pressed={state.unassigned} onClick={() => onChange({ unassigned: !state.unassigned })} testId="filter-unassigned">
                {t("toolbar.unassigned")}
              </Toggle>
              {people.map((p) => (
                <Toggle key={p.id} pressed={state.members.includes(p.id)} onClick={() => onChange({ members: toggle(state.members, p.id) })} testId="filter-member">
                  {p.display_name}
                  {p.id === me ? ` (${t("filters.you")})` : ""}
                </Toggle>
              ))}
            </div>
          </Section>

          {labels.length > 0 && (
            <Section title={t("filters.labels")} id={`${ids}-l`}>
              <div className="flex flex-wrap gap-2">
                {labels.map((l) => {
                  const c = labelColor(l.color);
                  return (
                    <Toggle key={l.id} pressed={state.labels.includes(l.id)} onClick={() => onChange({ labels: toggle(state.labels, l.id) })} testId="filter-label">
                      <span aria-hidden="true" className="size-3 rounded-full" style={{ background: c.bg }} />
                      {l.name || t(`labels.color.${c.id}`)}
                    </Toggle>
                  );
                })}
              </div>
            </Section>
          )}

          <Section title={t("filters.priority")} id={`${ids}-p`}>
            <div className="flex flex-wrap gap-2">
              {PRIORITY_LEVELS.map((p) => (
                <Toggle key={p} pressed={state.priorities.includes(p)} onClick={() => onChange({ priorities: toggle(state.priorities, p) })} testId={`filter-priority-${PRIORITY_KEY[p]}`}>
                  <PriorityIcon priority={p} />
                  {t(`priority.${PRIORITY_KEY[p]}`)}
                </Toggle>
              ))}
            </div>
          </Section>

          <Section title={t("filters.due")} id={`${ids}-d`}>
            <div className="flex flex-wrap gap-2">
              {DUE_FILTERS.map((d) => (
                <Toggle key={d} pressed={state.due.includes(d)} onClick={() => onChange({ due: toggle(state.due, d) })} testId={`filter-due-${d}`}>
                  {t(`dueFilter.${d}`)}
                </Toggle>
              ))}
            </div>
          </Section>

          <Section title={t("filters.status")} id={`${ids}-s`}>
            <div className="flex flex-wrap gap-2">
              {([null, "open", "done"] as const).map((s) => (
                <Toggle key={s ?? "all"} pressed={state.status === s} onClick={() => onChange({ status: s })} testId={`filter-status-${s ?? "all"}`}>
                  {s ? t(`toolbar.status.${s}`) : t("filters.all")}
                </Toggle>
              ))}
            </div>
          </Section>

          {(board.fields ?? []).length > 0 && (
            <Section title={t("v3.filters.fields", { defaultValue: "Custom fields" })} id={`${ids}-cf`}>
              <FieldFilters board={board} value={state.fields} onChange={(fields) => onChange({ fields })} />
            </Section>
          )}

          <Section title={t("filters.sort")} id={`${ids}-sort`}>
            <select
              className={cn(selectClass, "w-full")}
              aria-labelledby={`${ids}-sort`}
              value={state.sort}
              onChange={(e) => onChange({ sort: e.target.value as SortKey })}
              data-testid="filter-sort"
            >
              {SORT_KEYS.filter((k) => k !== "votes" || board.extensions?.voting).map((k) => (
                <option key={k} value={k}>
                  {k === "votes" ? t("v3.sort.votes", { defaultValue: "Votes" }) : t(`sort.${k}`)}
                </option>
              ))}
              {(board.fields ?? []).map((f) => (
                <option key={f.id} value={`field:${f.id}`}>
                  {f.name}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">{t("filters.sortHint")}</p>
          </Section>

          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => {
              onChange({ ...EMPTY_FILTERS });
              setQ("");
            }} data-testid="filter-clear">
              {t("toolbar.clearAll")}
            </Button>
            <Button size="sm" onClick={onClose} className="ms-auto">
              {t("filters.done")}
            </Button>
          </div>

          <Section title={t("filters.savedTitle")} id={`${ids}-saved`}>
            <p className="text-xs text-muted-foreground">{t("filters.savedHint")}</p>
            <form className="flex gap-2" onSubmit={save}>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("filters.namePlaceholder")}
                aria-label={t("filters.name")}
                maxLength={60}
                data-testid="saved-filter-name"
              />
              <Button type="submit" size="sm" disabled={!name.trim() || !current} data-testid="save-filter">
                <SaveIcon aria-hidden="true" />
                {t("filters.save")}
              </Button>
            </form>
            {saved.isPending && <p className="text-sm text-muted-foreground">{t("app.loading")}</p>}
            {saved.data?.length === 0 && <p className="text-sm text-muted-foreground">{t("filters.noneSaved")}</p>}
            <ul className="grid gap-1.5" data-testid="saved-filters">
              {saved.data?.map((f) => (
                <li key={f.id} className="flex items-center gap-1 rounded-lg border p-1.5" data-testid="saved-filter" data-name={f.name}>
                  {renaming === f.id ? (
                    <form
                      className="flex flex-1 gap-1"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void run(() => pro.updateFilter(workspaceId, board.id, f.id, { name: renameTo.trim() }), t("filters.renamed")).then(() => setRenaming(null));
                      }}
                    >
                      <Input value={renameTo} onChange={(e) => setRenameTo(e.target.value)} aria-label={t("filters.name")} maxLength={60} autoFocus className="h-8" />
                      <Button type="submit" size="sm" disabled={!renameTo.trim()}>
                        {t("filters.rename")}
                      </Button>
                    </form>
                  ) : (
                    <>
                      <Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start" onClick={() => apply(f)} data-testid="apply-saved-filter">
                        <BookmarkIcon aria-hidden="true" />
                        <span className="truncate">{f.name}</span>
                        {f.is_default && <span className="rounded-full bg-muted px-1.5 text-[11px] text-muted-foreground">{t("filters.preferred")}</span>}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-pressed={f.is_default}
                        aria-label={f.is_default ? t("filters.unsetPreferred", { name: f.name }) : t("filters.setPreferred", { name: f.name })}
                        onClick={() => void run(() => pro.updateFilter(workspaceId, board.id, f.id, { is_default: !f.is_default }), t("filters.updated"))}
                        data-testid="prefer-saved-filter"
                      >
                        <StarIcon className={cn(f.is_default && "fill-amber text-amber")} aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("filters.updateWith", { name: f.name })}
                        title={t("filters.updateWith", { name: f.name })}
                        disabled={!current || current === f.query}
                        onClick={() => void run(() => pro.updateFilter(workspaceId, board.id, f.id, { query: current }), t("filters.updated"))}
                      >
                        <SaveIcon aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("filters.renameNamed", { name: f.name })}
                        onClick={() => {
                          setRenaming(f.id);
                          setRenameTo(f.name);
                        }}
                      >
                        <PencilIcon aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("filters.deleteNamed", { name: f.name })}
                        onClick={() => void run(() => pro.deleteFilter(workspaceId, board.id, f.id), t("filters.deleted"))}
                      >
                        <Trash2Icon aria-hidden="true" />
                      </Button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </Section>
        </div>
      </SheetContent>
    </Sheet>
  );
}
