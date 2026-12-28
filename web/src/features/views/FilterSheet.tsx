// Board filters (combine freely; results update live), the view-only sort and
// saved filters (apply, rename, update, delete, mark one as preferred for this
// board, share one with the board or copy a shared one).
import "@/lib/i18n-extra";
import { useEffect, useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { BookmarkIcon, CopyIcon, LockIcon, MoreHorizontalIcon, PencilIcon, SaveIcon, StarIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { type BoardDetail, type SavedFilter } from "@/lib/api";
import { pro } from "@/lib/api-productivity";
import { DUE_FILTERS, EMPTY_FILTERS, filterQuery, hasRelation, parseView, RELATION_FILTERS, SORT_KEYS, type BoardViewState, type SortKey } from "@/lib/filters";
import { labelColor } from "@/lib/labels";
import { PRIORITY_KEY, PRIORITY_LEVELS, PriorityIcon } from "@/lib/priority";
import { errorMessage } from "@/app/errors";
import { keys, useMe } from "@/app/queries";
import { cn } from "@/lib/utils";
import { FieldFilters } from "@/features/v3/FieldFilters";
import { inFieldOrder } from "@/features/v3/fieldFormat";
import { useText } from "@/features/v3/text";
import { RELATION_TEXT } from "./relationText";
import { Section, Toggle } from "./shared";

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
  const { tt } = useText();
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

  /** `name`, or "name 2", "name 3"… when the person has one called that. */
  function freeName(name: string) {
    const taken = new Set(saved.data?.filter((x) => x.mine).map((x) => x.name));
    for (let n = 1; ; n++) {
      const tail = n > 1 ? ` ${n}` : "";
      const next = name.slice(0, 60 - tail.length) + tail;
      if (!taken.has(next)) return next;
    }
  }

  function apply(f: SavedFilter) {
    const p = parseView(f.query);
    // Filters only: the current view and view sort stay as they are.
    onChange({ ...p, sort: state.sort, view: state.view });
    setQ(p.q);
    toast.success(t("filters.applied", { name: f.name }));
  }

  // Only for boards whose cards are linked, so other boards keep a short list.
  const dependencies = !!board.extensions?.dependencies;
  const relations =
    state.relations.length || board.cards.some((c) => hasRelation(c, "any", dependencies))
      ? RELATION_FILTERS.filter((r) => dependencies || (r !== "blocked" && r !== "blocking"))
      : [];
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

          {relations.length > 0 && (
            <Section title={tt("filters.relations", "Relationships")} id={`${ids}-r`}>
              <div className="flex flex-wrap gap-2">
                {relations.map((r) => (
                  <Toggle key={r} pressed={state.relations.includes(r)} onClick={() => onChange({ relations: toggle(state.relations, r) })} testId={`filter-relation-${r}`}>
                    {RELATION_TEXT[r](tt)}
                  </Toggle>
                ))}
              </div>
            </Section>
          )}

          {(board.fields ?? []).length > 0 && (
            <Section title={t("v3.filters.fields", { defaultValue: "Custom fields" })} id={`${ids}-cf`}>
              <FieldFilters board={board} value={state.fields} onChange={(fields) => onChange({ fields })} />
            </Section>
          )}

          <Section title={t("filters.sort")} id={`${ids}-sort`}>
            <SelectField
              size="sm"
              aria-labelledby={`${ids}-sort`}
              value={state.sort}
              onValueChange={(v) => onChange({ sort: v as SortKey })}
              options={[
                ...SORT_KEYS.filter((k) => k !== "votes" || board.extensions?.voting).map((k) => ({ value: k as string, label: k === "votes" ? t("v3.sort.votes", { defaultValue: "Votes" }) : t(`sort.${k}`) })),
                ...inFieldOrder(board.fields).map((f) => ({ value: `field:${f.id}`, label: f.name })),
              ]}
              data-testid="filter-sort"
            />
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
            <p className="text-xs text-muted-foreground">{tt("filters.savedHint", "Only you see a filter you save, until you share it. Star one to open this board with it.")}</p>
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
                      <Button variant="ghost" size="sm" className="h-auto min-h-8 min-w-0 flex-1 justify-start py-1" onClick={() => apply(f)} data-testid="apply-saved-filter">
                        {f.shared ? <UsersIcon aria-hidden="true" /> : <BookmarkIcon aria-hidden="true" />}
                        <span className="grid min-w-0 text-start">
                          <span className="truncate">{f.name}</span>
                          {f.shared && (
                            <span className="truncate text-xs font-normal text-muted-foreground" data-testid="filter-shared">
                              {f.mine ? tt("filters.sharedByYou", "Shared with everyone on this board") : tt("filters.sharedBy", "Shared by {{name}}", { name: f.owner_name })}
                            </span>
                          )}
                        </span>
                        {f.is_default && <span className="rounded-full bg-muted px-1.5 text-[11px] text-muted-foreground">{t("filters.preferred")}</span>}
                      </Button>
                      {f.mine && <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-pressed={f.is_default}
                        aria-label={f.is_default ? t("filters.unsetPreferred", { name: f.name }) : t("filters.setPreferred", { name: f.name })}
                        onClick={() => void run(() => pro.updateFilter(workspaceId, board.id, f.id, { is_default: !f.is_default }), t("filters.updated"))}
                        data-testid="prefer-saved-filter"
                      >
                        <StarIcon className={cn(f.is_default && "fill-amber text-amber")} aria-hidden="true" />
                      </Button>}
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button variant="ghost" size="icon-sm" aria-label={tt("filters.more", "More for “{{name}}”", { name: f.name })} data-testid="saved-filter-menu">
                              <MoreHorizontalIcon aria-hidden="true" />
                            </Button>
                          }
                        />
                        <DropdownMenuContent align="end" className="w-64">
                          {f.can_change && (
                            <DropdownMenuItem
                              disabled={!current || current === f.query}
                              onClick={() => void run(() => pro.updateFilter(workspaceId, board.id, f.id, { query: current }), t("filters.updated"))}
                            >
                              <SaveIcon aria-hidden="true" />
                              {tt("filters.updateNow", "Update to the filters shown now")}
                            </DropdownMenuItem>
                          )}
                          {f.can_change && (
                            <DropdownMenuItem
                              onClick={() => {
                                setRenaming(f.id);
                                setRenameTo(f.name);
                              }}
                            >
                              <PencilIcon aria-hidden="true" />
                              {t("filters.rename")}
                            </DropdownMenuItem>
                          )}
                          {f.mine && !f.shared && board.can_edit && (
                            <DropdownMenuItem
                              onClick={() => void run(() => pro.updateFilter(workspaceId, board.id, f.id, { shared: true }), tt("filters.nowShared", "Everyone on this board can use “{{name}}” now.", { name: f.name }))}
                              data-testid="share-filter"
                            >
                              <UsersIcon aria-hidden="true" />
                              {tt("filters.share", "Share with this board")}
                            </DropdownMenuItem>
                          )}
                          {f.shared && f.can_change && (
                            <DropdownMenuItem
                              onClick={() =>
                                void run(
                                  () => pro.updateFilter(workspaceId, board.id, f.id, { shared: false }),
                                  f.mine ? tt("filters.privateAgain", "Only you see “{{name}}” now.", { name: f.name }) : tt("filters.takenOff", "“{{name}}” is no longer shared. {{who}} still has it.", { name: f.name, who: f.owner_name }),
                                )
                              }
                              data-testid="unshare-filter"
                            >
                              <LockIcon aria-hidden="true" />
                              {tt("filters.unshare", "Stop sharing")}
                            </DropdownMenuItem>
                          )}
                          {!f.mine && (
                            <DropdownMenuItem onClick={() => void run(() => pro.createFilter(workspaceId, board.id, { name: freeName(f.name), query: f.query }), tt("filters.copied", "You have your own copy now."))} data-testid="copy-filter">
                              <CopyIcon aria-hidden="true" />
                              {tt("filters.copyToMine", "Save a copy for me")}
                            </DropdownMenuItem>
                          )}
                          {f.can_change && (
                            <DropdownMenuItem variant="destructive" onClick={() => void run(() => pro.deleteFilter(workspaceId, board.id, f.id), t("filters.deleted"))} data-testid="remove-filter">
                              <Trash2Icon aria-hidden="true" />
                              {f.shared ? tt("filters.deleteShared", "Delete for everyone") : tt("filters.remove", "Delete")}
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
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
