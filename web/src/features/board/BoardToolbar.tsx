// The bar under the board header: view switcher (Board, Table, Calendar),
// filters with a live match count and removable chips, the view-only sort, and
// entry points for selecting cards, insights and the board's history.
import "@/lib/i18n-extra";
import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  CalendarDaysIcon,
  ChartColumnIcon,
  ChartGanttIcon,
  FormInputIcon,
  LayoutDashboardIcon,
  MapIcon,
  PlayIcon,
  PuzzleIcon,
  ZapIcon,
  ListChecksIcon,
  ListFilterIcon,
  ScrollTextIcon,
  SquareKanbanIcon,
  Table2Icon,
  XIcon,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { ButtonRef, CustomField } from "@/lib/api";
import { errorMessage } from "@/app/errors";
import { pro } from "@/lib/api-productivity";
import {
  activeFilterCount,
  EMPTY_FILTERS,
  parseView,
  type BoardViewState,
  type ViewKind,
  VIEWS,
} from "@/lib/view-state";
import { PRIORITY_KEY, PriorityIcon } from "@/lib/priority";
import { cn } from "@/lib/utils";
import { RELATION_TEXT } from "@/features/views/relationText";
import { useText } from "@/features/v3/text";
import { useBoardMeta } from "./boardMeta";

interface Props {
  state: BoardViewState;
  onChange: (next: Partial<BoardViewState>) => void;
  shown: number;
  total: number;
  selecting: boolean;
  canEdit: boolean;
  onFilters: () => void;
  onSelect: () => void;
  onInsights: () => void;
  onActivity: () => void;
  workspaceId: string;
  boardId: string;
  /** The board opened without a view in its address: use the person's preferred filter. */
  applyPreferred: boolean;
  onStartSelecting: () => void;
  onFields: () => void;
  onAutomation: (draft?: unknown) => void;
  onExtensions: () => void;
  onTemplates: (listId?: string) => void;
  /** Board buttons (automations run with one click). */
  buttons: ButtonRef[];
  onRefresh: () => void;
  fields?: CustomField[];
}

/** Board commands sent by the command palette (it lives outside the board page). */
export interface BoardCommand {
  action: "filters" | "insights" | "activity" | "select" | "view" | "automation" | "extensions" | "fields" | "templates";
  view?: ViewKind;
  /** automation: a prepared automation to open in the builder. */
  draft?: unknown;
  /** templates: the list a new card from a template goes to. */
  listId?: string;
}

const VIEW_ICONS: Record<ViewKind, typeof SquareKanbanIcon> = {
  board: SquareKanbanIcon,
  table: Table2Icon,
  calendar: CalendarDaysIcon,
  timeline: ChartGanttIcon,
  dashboard: LayoutDashboardIcon,
  map: MapIcon,
};

function Chip({
  label,
  onRemove,
  removeLabel,
}: {
  label: ReactNode;
  onRemove: () => void;
  removeLabel: string;
}) {
  return (
    <span
      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-primary/10 ps-2.5 pe-1 text-xs font-medium text-foreground"
      data-testid="filter-chip"
    >
      {label}
      <button
        type="button"
        className="grid size-5 place-items-center rounded-full hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        aria-label={removeLabel}
        onClick={onRemove}
      >
        <XIcon className="size-3" aria-hidden="true" />
      </button>
    </span>
  );
}

export default function BoardToolbar(props: Props) {
  const {
    state,
    onChange,
    shown,
    total,
    selecting,
    canEdit,
    onFilters,
    onSelect,
    onInsights,
    onActivity,
    workspaceId,
    boardId,
    applyPreferred,
    onFields,
    onAutomation,
    onExtensions,
    buttons,
    fields = [],
  } = props;
  const { t } = useTranslation();
  const { tt } = useText();

  async function runButton(x: ButtonRef) {
    try {
      const { v3 } = await import("@/lib/api-v3");
      const out = await v3.runAutomation(workspaceId, boardId, x.id);
      if (out.steps.length)
        toast.success(t("v3.toolbar.buttonDone", { defaultValue: "“{{name}}” made {{n}} change(s).", name: x.name, n: out.steps.length }));
      else toast(t("v3.toolbar.buttonNothing", { defaultValue: "“{{name}}” had nothing to change.", name: x.name }));
      props.onRefresh();
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  // Preferred saved filter, once, when the address names no view.
  const preferredChecked = useRef(false);
  useEffect(() => {
    if (preferredChecked.current) return;
    preferredChecked.current = true;
    if (!applyPreferred) return;
    pro
      .savedFilters(workspaceId, boardId)
      .then((filters) => {
        const preferred = filters.find((f) => f.is_default);
        if (preferred && !window.location.hash.includes("?"))
          onChange(parseView(preferred.query));
      })
      .catch(() => {});
  }, [applyPreferred, workspaceId, boardId, onChange]);

  // Commands from the command palette.
  const handlers = useRef(props);
  handlers.current = props;
  useEffect(() => {
    const onCommand = (e: Event) => {
      const cmd = (e as CustomEvent<BoardCommand>).detail;
      const h = handlers.current;
      if (cmd.action === "view" && cmd.view) h.onChange({ view: cmd.view });
      else if (cmd.action === "select") h.onStartSelecting();
      else if (cmd.action === "filters") h.onFilters();
      else if (cmd.action === "insights") h.onInsights();
      else if (cmd.action === "activity") h.onActivity();
      else if (cmd.action === "automation") h.onAutomation(cmd.draft);
      else if (cmd.action === "extensions") h.onExtensions();
      else if (cmd.action === "fields") h.onFields();
      else if (cmd.action === "templates") h.onTemplates(cmd.listId);
    };
    window.addEventListener("kc:board", onCommand);
    return () => window.removeEventListener("kc:board", onCommand);
  }, []);
  const { labels, people } = useBoardMeta();
  const count = activeFilterCount(state);
  const remove = (label: string) => t("toolbar.remove", { filter: label });
  const chips: {
    key: string;
    label: ReactNode;
    text: string;
    clear: () => void;
  }[] = [];
  if (state.q.trim())
    chips.push({
      key: "q",
      text: `“${state.q.trim()}”`,
      label: `“${state.q.trim()}”`,
      clear: () => onChange({ q: "" }),
    });
  for (const id of state.members) {
    const name = people.get(id)?.display_name ?? t("toolbar.someone");
    chips.push({
      key: `m${id}`,
      text: name,
      label: name,
      clear: () => onChange({ members: state.members.filter((m) => m !== id) }),
    });
  }
  if (state.unassigned)
    chips.push({
      key: "u",
      text: t("toolbar.unassigned"),
      label: t("toolbar.unassigned"),
      clear: () => onChange({ unassigned: false }),
    });
  if (state.mine)
    chips.push({
      key: "mine",
      text: t("toolbar.mine"),
      label: t("toolbar.mine"),
      clear: () => onChange({ mine: false }),
    });
  for (const id of state.labels) {
    const l = labels.get(id);
    const name = l?.name || t("toolbar.label");
    chips.push({
      key: `l${id}`,
      text: name,
      label: name,
      clear: () => onChange({ labels: state.labels.filter((x) => x !== id) }),
    });
  }
  for (const p of state.priorities) {
    const name = t(`priority.${PRIORITY_KEY[p]}`);
    chips.push({
      key: `p${p}`,
      text: name,
      label: (
        <>
          <PriorityIcon priority={p} />
          {name}
        </>
      ),
      clear: () =>
        onChange({ priorities: state.priorities.filter((x) => x !== p) }),
    });
  }
  for (const d of state.due) {
    const name = t(`dueFilter.${d}`);
    chips.push({
      key: `d${d}`,
      text: name,
      label: name,
      clear: () => onChange({ due: state.due.filter((x) => x !== d) }),
    });
  }
  if (state.status) {
    const name = t(`toolbar.status.${state.status}`);
    chips.push({
      key: "s",
      text: name,
      label: name,
      clear: () => onChange({ status: null }),
    });
  }
  for (const r of state.relations) {
    const name = RELATION_TEXT[r](tt);
    chips.push({ key: `r${r}`, text: name, label: name, clear: () => onChange({ relations: state.relations.filter((x) => x !== r) }) });
  }
  for (const ff of state.fields ?? []) {
    const f = fields.find((x) => x.id === ff.id);
    if (!f) continue;
    const shown =
      ff.op === "has"
        ? t("v3.chip.has", { defaultValue: "{{field}}: has a value", field: f.name })
        : ff.op === "none"
          ? t("v3.chip.none", { defaultValue: "{{field}}: empty", field: f.name })
          : `${f.name} ${ff.op === "gt" ? ">" : ff.op === "lt" ? "<" : ":"} ${f.kind === "dropdown" ? (f.options.find((o) => o.id === ff.value)?.label ?? "") : f.kind === "checkbox" ? (ff.value === "true" ? "✓" : "—") : (ff.value ?? "")}`;
    chips.push({
      key: `f${ff.id}`,
      text: shown,
      label: shown,
      clear: () => onChange({ fields: (state.fields ?? []).filter((x) => x.id !== ff.id) }),
    });
  }

  return (
    <div
      className="relative flex flex-wrap items-center gap-2 border-b bg-background/95 px-3 py-1.5 sm:px-5"
      data-testid="board-toolbar"
    >
      {/* Desktop: compact, a hint on hover and keyboard focus. Touch and narrow
          screens have no hover, so all six names show, in rows that fit. */}
      <div
        role="group"
        aria-label={t("toolbar.views")}
        className="flex shrink-0 items-center rounded-lg bg-muted p-0.5 max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:min-[350px]:grid-cols-3 pointer-coarse:shrink pointer-coarse:flex-wrap"
        data-testid="view-switcher"
      >
        <TooltipProvider delay={300}>
          {VIEWS.map((v) => {
            const Icon = VIEW_ICONS[v];
            const active = state.view === v;
            return (
              <Tooltip key={v}>
                <TooltipTrigger
                  aria-pressed={active}
                  onClick={() => onChange({ view: v })}
                  data-testid={`view-${v}`}
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-11 max-sm:justify-center max-sm:px-1 pointer-coarse:h-11",
                    active
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  <span className={cn(!active && "sr-only 2xl:not-sr-only max-sm:not-sr-only pointer-coarse:not-sr-only")}>
                    {t(`view.${v}`)}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom" data-testid="view-hint">
                  <span>
                    <span className="block font-semibold">{t(`view.${v}`)}</span>
                    {t(`viewHint.${v}`)}
                  </span>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </TooltipProvider>
      </div>
      <Button
        variant={count ? "secondary" : "ghost"}
        size="sm"
        className="h-8 shrink-0"
        onClick={onFilters}
        data-testid="open-filters"
        aria-haspopup="dialog"
      >
        <ListFilterIcon aria-hidden="true" />
        {t("toolbar.filter")}
        {count > 0 && (
          <span className="rounded-full bg-primary px-1.5 text-[11px] leading-5 text-primary-foreground">
            {count}
          </span>
        )}
      </Button>
      {(count > 0 || state.sort !== "manual") && (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {chips.map((c) => (
            <Chip
              key={c.key}
              label={c.label}
              onRemove={c.clear}
              removeLabel={remove(c.text)}
            />
          ))}
          {state.sort !== "manual" && (
            <Chip
              label={
                <span title={t("toolbar.sortedNote")} data-testid="sorted-note">
                  {t("toolbar.sortedBy", {
                    sort: state.sort.startsWith("field:")
                      ? (fields.find((f) => `field:${f.id}` === state.sort)?.name ?? "")
                      : t(`sort.${state.sort}`),
                  })}
                </span>
              }
              onRemove={() => onChange({ sort: "manual" })}
              removeLabel={t("toolbar.manualOrder")}
            />
          )}
          {count > 0 && (
            <>
              <span
                className="shrink-0 text-xs text-muted-foreground"
                role="status"
                aria-live="polite"
                data-testid="match-count"
              >
                {t("toolbar.matching", { count: total, shown, total })}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 shrink-0 px-2 text-xs"
                onClick={() => onChange({ ...EMPTY_FILTERS })}
                data-testid="clear-filters"
              >
                {t("toolbar.clearAll")}
              </Button>
            </>
          )}
        </div>
      )}
      {count > 0 && shown === 0 && (
        <span
          className="shrink-0 text-xs font-medium text-red-700 dark:text-red-300"
          role="status"
          data-testid="no-matches"
        >
          {t("toolbar.noMatches")}
        </span>
      )}
      <div className="ms-auto flex min-w-0 flex-wrap items-center gap-1">
        {canEdit &&
          buttons
            .filter((x) => x.kind === "board_button")
            .map((x) => (
              <Button key={x.id} variant="outline" size="sm" className="h-8" onClick={() => void runButton(x)} data-testid="board-button">
                <PlayIcon aria-hidden="true" />
                <span className="max-w-32 truncate">{x.name}</span>
              </Button>
            ))}
        {canEdit && ["board", "table"].includes(state.view) && (
          <Button
            variant={selecting ? "secondary" : "ghost"}
            size="sm"
            className="h-8"
            aria-pressed={selecting}
            onClick={onSelect}
            data-testid="select-cards"
          >
            <ListChecksIcon aria-hidden="true" />
            <span className="hidden lg:inline">{t("toolbar.select")}</span>
            <span className="sr-only lg:hidden">{t("toolbar.select")}</span>
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="h-8"
          onClick={onInsights}
          data-testid="open-insights"
        >
          <ChartColumnIcon aria-hidden="true" />
          <span className="hidden lg:inline">{t("toolbar.insights")}</span>
          <span className="sr-only lg:hidden">{t("toolbar.insights")}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-8"
          onClick={onActivity}
          data-testid="open-activity"
        >
          <ScrollTextIcon aria-hidden="true" />
          <span className="hidden lg:inline">{t("toolbar.activity")}</span>
          <span className="sr-only lg:hidden">{t("toolbar.activity")}</span>
        </Button>
        {[
          { key: "fields", Icon: FormInputIcon, text: t("v3.toolbar.fields", { defaultValue: "Fields" }), onClick: onFields },
          { key: "automation", Icon: ZapIcon, text: t("v3.toolbar.automation", { defaultValue: "Automation" }), onClick: () => onAutomation() },
          { key: "extensions", Icon: PuzzleIcon, text: t("v3.toolbar.extensions", { defaultValue: "Extensions" }), onClick: onExtensions },
        ].map(({ key, Icon, text, onClick }) => (
          <Button key={key} variant="ghost" size="sm" className="h-8" onClick={onClick} data-testid={`open-${key}`}>
            <Icon aria-hidden="true" />
            <span className="hidden xl:inline">{text}</span>
            <span className="sr-only xl:hidden">{text}</span>
          </Button>
        ))}
      </div>
    </div>
  );
}
