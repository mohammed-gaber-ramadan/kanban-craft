// Search and commands (Ctrl+K / ⌘K): find workspaces, boards and cards you can
// open (titles and descriptions, comments, attachment names and checklist
// items, searched on the server with your permissions),
// go anywhere, create cards and boards where you may, and run board commands.
// Arrow keys move, Enter runs, Escape closes.
import "@/lib/i18n-extra";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  CalendarDaysIcon,
  ChartGanttIcon,
  FormInputIcon,
  LayoutDashboardIcon,
  LinkIcon,
  PlugIcon,
  LayoutTemplateIcon,
  MapIcon,
  PuzzleIcon,
  ZapIcon,
  ChartColumnIcon,
  FolderIcon,
  HouseIcon,
  LifeBuoyIcon,
  LayoutGridIcon,
  ListChecksIcon,
  ListFilterIcon,
  ListTodoIcon,
  Loader2Icon,
  MoonIcon,
  PlusIcon,
  ScrollTextIcon,
  SearchIcon,
  SquareKanbanIcon,
  SquareIcon,
  SunIcon,
  Table2Icon,
  UsersIcon,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { api, type BoardData, type SearchResults } from "@/lib/api";
import { pro } from "@/lib/api-productivity";
import { copyText } from "@/lib/clipboard";
import { boardAddress, cardAddress } from "@/lib/links";
import { matchPath, navigate, usePath } from "@/lib/router";
import { useTheme } from "@/lib/theme";
import { errorMessage } from "@/app/errors";
import { keys, useWorkspaces } from "@/app/queries";
import type { BoardCommand } from "@/features/board/BoardToolbar";
import { Highlighted } from "@/features/views/shared";
import { useText } from "@/features/v3/text";
import { insideItems } from "./searchInside";
import { cn } from "@/lib/utils";

export interface Item {
  id: string;
  group: string;
  label: ReactNode;
  /** Text used to match what was typed (navigation and commands). */
  text: string;
  hint?: ReactNode;
  icon: ReactNode;
  run: () => void | Promise<void>;
}

const icon = (Icon: typeof HouseIcon) => (
  <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
);

function useDebounced(value: string, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return v;
}

const boardCommand = (detail: BoardCommand) =>
  window.dispatchEvent(new CustomEvent<BoardCommand>("kc:board", { detail }));

export default function CommandPalette({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { tt } = useText();
  const qc = useQueryClient();
  const path = usePath();
  const { resolved, setPreference } = useTheme();
  const ids = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const q = useDebounced(query.trim(), 180);
  const workspaces = useWorkspaces().data ?? [];

  const onBoard =
    matchPath("/w/:workspaceId/b/:boardId/c/:cardId", path) ??
    matchPath("/w/:workspaceId/b/:boardId", path);
  const wsId = (
    onBoard ??
    matchPath("/w/:workspaceId/members", path) ??
    matchPath("/w/:workspaceId", path)
  )?.workspaceId;
  const boardData = onBoard
    ? qc.getQueryData<BoardData>(
        keys.board(onBoard.workspaceId!, onBoard.boardId!),
      )
    : undefined;
  const canEditBoard = !!(
    boardData?.board.can_edit ?? boardData?.permissions.edit_content
  );

  const search = useQuery({
    queryKey: ["search", q],
    queryFn: () => pro.search(q),
    enabled: q.length >= 2,
    staleTime: 10_000,
  });

  const go = (to: string) => {
    onClose();
    navigate(to);
  };
  const cmd = (c: BoardCommand) => () => {
    onClose();
    boardCommand(c);
  };

  const items = useMemo(() => {
    const typed = query.trim();
    const needle = typed.toLowerCase();
    const out: Item[] = [];
    const nav: Item[] = [
      {
        id: "home",
        group: t("palette.goTo"),
        label: t("shell.home"),
        text: t("shell.home"),
        icon: icon(HouseIcon),
        run: () => go("/"),
      },
      {
        id: "mywork",
        group: t("palette.goTo"),
        label: t("shell.myWork"),
        text: t("shell.myWork"),
        icon: icon(ListTodoIcon),
        run: () => go("/my-work"),
      },
      {
        id: "integrations",
        group: t("palette.goTo"),
        label: t("v3.dev.title", { defaultValue: "Developer integrations" }),
        text: `${t("v3.dev.title", { defaultValue: "Developer integrations" })} MCP API token`,
        icon: icon(PlugIcon),
        run: () => go("/integrations"),
      },
      {
        id: "help",
        group: t("palette.goTo"),
        label: t("shell.help"),
        text: `${t("shell.help")} guide documentation support`,
        icon: icon(LifeBuoyIcon),
        run: () => go("/help"),
      },
      ...workspaces.map((w) => ({
        id: `ws-${w.id}`,
        group: t("palette.goTo"),
        label: w.name,
        text: w.name,
        hint: t("palette.workspace"),
        icon: icon(FolderIcon),
        run: () => go(`/w/${w.id}`),
      })),
      ...(wsId
        ? [
            {
              id: "members",
              group: t("palette.goTo"),
              label: t("palette.members"),
              text: t("palette.members"),
              icon: icon(UsersIcon),
              run: () => go(`/w/${wsId}/members`),
            },
          ]
        : []),
    ];
    const board: Item[] = onBoard
      ? [
          {
            id: "filters",
            group: t("palette.board"),
            label: t("palette.filters"),
            text: t("palette.filters"),
            icon: icon(ListFilterIcon),
            run: cmd({ action: "filters" }),
          },
          {
            id: "insights",
            group: t("palette.board"),
            label: t("toolbar.insights"),
            text: t("toolbar.insights"),
            icon: icon(ChartColumnIcon),
            run: cmd({ action: "insights" }),
          },
          {
            id: "activity",
            group: t("palette.board"),
            label: t("toolbar.activity"),
            text: t("toolbar.activity"),
            icon: icon(ScrollTextIcon),
            run: cmd({ action: "activity" }),
          },
          {
            id: "copy-link",
            group: t("palette.board"),
            label: onBoard.cardId ? t("v3.links.copyCard", { defaultValue: "Copy card link" }) : t("v3.links.copyBoard", { defaultValue: "Copy board link" }),
            text: "copy link share",
            icon: icon(LinkIcon),
            run: async () => {
              const { workspaceId: w, boardId: b, cardId: c } = onBoard;
              const ok = await copyText(c ? cardAddress(w!, b!, c) : boardAddress(w!, b!));
              onClose();
              if (!ok) toast.error(t("v3.links.copyFailed", { defaultValue: "The browser didn't allow copying. Copy the address from the address bar instead." }));
              else toast.success(c ? t("v3.links.cardCopied", { defaultValue: "Link to this card copied." }) : t("v3.links.boardCopied", { defaultValue: "Link to this board copied." }));
            },
          },
          ...(canEditBoard
            ? [
                {
                  id: "select",
                  group: t("palette.board"),
                  label: t("toolbar.select"),
                  text: t("toolbar.select"),
                  icon: icon(ListChecksIcon),
                  run: cmd({ action: "select" }),
                },
              ]
            : []),
          ...(["fields", "automation", "extensions", "templates"] as const).map((a) => ({
            id: `tool-${a}`,
            group: t("palette.board"),
            label: t(`v3.palette.${a}`, {
              defaultValue: { fields: "Custom fields", automation: "Automation", extensions: "Extensions", templates: "Card templates" }[a],
            }),
            text: `${a} ${t(`v3.palette.${a}`, { defaultValue: a })}`,
            icon: icon(a === "automation" ? ZapIcon : a === "extensions" ? PuzzleIcon : a === "templates" ? LayoutTemplateIcon : FormInputIcon),
            run: cmd({ action: a }),
          })),
          ...(["board", "table", "calendar", "timeline", "dashboard", "map"] as const).map((v) => ({
            id: `view-${v}`,
            group: t("palette.board"),
            label: t("palette.showView", { view: t(`view.${v}`) }),
            text: `${t("palette.showView", { view: t(`view.${v}`) })} ${v}`,
            icon: icon(
              v === "board"
                ? SquareKanbanIcon
                : v === "table"
                  ? Table2Icon
                  : v === "timeline"
                    ? ChartGanttIcon
                    : v === "dashboard"
                      ? LayoutDashboardIcon
                      : v === "map"
                        ? MapIcon
                        : CalendarDaysIcon,
            ),
            run: cmd({ action: "view", view: v }),
          })),
        ]
      : [];
    const prefs: Item[] = [
      {
        id: "theme",
        group: t("palette.preferences"),
        label:
          resolved === "dark"
            ? t("palette.lightTheme")
            : t("palette.darkTheme"),
        text: `${t("palette.lightTheme")} ${t("palette.darkTheme")} theme`,
        icon: icon(resolved === "dark" ? SunIcon : MoonIcon),
        run: () => {
          setPreference(resolved === "dark" ? "light" : "dark");
          onClose();
        },
      },
    ];
    const matches = (i: Item) =>
      !needle || i.text.toLowerCase().includes(needle);
    out.push(
      ...board.filter(matches),
      ...nav.filter(matches),
      ...prefs.filter(matches),
    );

    // Create with what was typed (offered after anything it already matches).
    const creates: Item[] = [];
    if (typed) {
      if (onBoard && canEditBoard && boardData) {
        for (const l of [...boardData.board.lists]
          .sort((a, b) => (a.position < b.position ? -1 : 1))
          .slice(0, 6)) {
          creates.push({
            id: `new-card-${l.id}`,
            group: t("palette.create"),
            label: t("palette.createCard", { title: typed, list: l.title }),
            text: typed,
            icon: icon(PlusIcon),
            run: async () => {
              try {
                const card = await api.createCard(
                  onBoard.workspaceId!,
                  onBoard.boardId!,
                  l.id,
                  typed.slice(0, 500),
                );
                void qc.invalidateQueries({
                  queryKey: keys.board(onBoard.workspaceId!, onBoard.boardId!),
                });
                onClose();
                toast.success(t("palette.cardCreated", { title: card.title }), {
                  action: {
                    label: t("palette.open"),
                    onClick: () =>
                      navigate(
                        `/w/${onBoard.workspaceId}/b/${onBoard.boardId}/c/${card.id}`,
                      ),
                  },
                });
              } catch (err) {
                toast.error(errorMessage(t, err));
              }
            },
          });
        }
      }
      if (wsId) {
        creates.push({
          id: "new-board",
          group: t("palette.create"),
          label: t("palette.createBoard", { title: typed }),
          text: typed,
          icon: icon(LayoutGridIcon),
          run: async () => {
            try {
              const b = await api.createBoard(wsId, typed.slice(0, 120));
              void qc.invalidateQueries({ queryKey: keys.boardsAll(wsId) });
              go(`/w/${wsId}/b/${b.id}`);
              toast.success(t("palette.boardCreated", { title: b.title }));
            } catch (err) {
              toast.error(errorMessage(t, err));
            }
          },
        });
      }
    }

    const r: SearchResults | undefined =
      q.length >= 2 ? search.data : undefined;
    if (r) {
      for (const w of r.workspaces)
        out.push({
          id: `sw-${w.id}`,
          group: t("palette.workspaces"),
          label: w.name,
          text: w.name,
          icon: icon(FolderIcon),
          run: () => go(`/w/${w.id}`),
        });
      for (const b of r.boards)
        out.push({
          id: `sb-${b.id}`,
          group: t("palette.boards"),
          label: b.title,
          text: b.title,
          hint: b.workspace_name,
          icon: icon(SquareKanbanIcon),
          run: () => go(`/w/${b.workspace_id}/b/${b.id}`),
        });
      for (const c of r.cards)
        out.push({
          id: `sc-${c.id}`,
          group: t("palette.cards"),
          label: (
            <span className="grid min-w-0">
              <span
                className={cn(
                  "truncate",
                  c.due_complete && "text-muted-foreground line-through",
                )}
              >
                {c.title}
              </span>
              {c.snippet && (
                <span className="truncate text-xs text-muted-foreground">
                  <Highlighted text={c.snippet} />
                </span>
              )}
            </span>
          ),
          text: c.title,
          hint: `${c.board_title} · ${c.list_title}`,
          icon: icon(SquareIcon),
          run: () => go(`/w/${c.workspace_id}/b/${c.board_id}/c/${c.id}`),
        });
    }
    if (r) out.push(...insideItems(r, tt, onClose));
    out.push(...creates);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    query,
    q,
    search.data,
    workspaces,
    onBoard?.boardId,
    onBoard?.cardId,
    wsId,
    canEditBoard,
    boardData,
    resolved,
    t,
  ]);

  useEffect(() => setActive(0), [query, search.data]);
  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!items.length) return;
      setActive(
        (i) =>
          (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length,
      );
    } else if (e.key === "Home" && e.ctrlKey) {
      setActive(0);
    } else if (e.key === "End" && e.ctrlKey) {
      setActive(Math.max(0, items.length - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      void items[active]?.run();
    }
  }

  const searching = q.length >= 2 && search.isFetching;
  let lastGroup = "";

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="top-[12vh] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
        showCloseButton={false}
        data-testid="command-palette"
      >
        <DialogTitle className="sr-only">{t("palette.title")}</DialogTitle>
        <div className="flex items-center gap-2 border-b px-3">
          {searching ? (
            <Loader2Icon
              className="size-4 animate-spin text-muted-foreground"
              aria-hidden="true"
            />
          ) : (
            <SearchIcon
              className="size-4 text-muted-foreground"
              aria-hidden="true"
            />
          )}
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls={`${ids}-list`}
            aria-activedescendant={
              items[active] ? `${ids}-${active}` : undefined
            }
            aria-autocomplete="list"
            aria-label={t("palette.title")}
            placeholder={t("palette.placeholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            maxLength={100}
            className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
            data-testid="palette-input"
          />
          <kbd className="rounded border bg-muted px-1.5 font-sans text-[11px] text-muted-foreground">
            Esc
          </kbd>
        </div>
        <ul
          id={`${ids}-list`}
          role="listbox"
          ref={listRef}
          aria-label={t("palette.results")}
          className="max-h-[60vh] overflow-y-auto p-1.5"
          data-testid="palette-results"
        >
          {items.length === 0 && (
            <li
              role="presentation"
              className="px-3 py-6 text-center text-sm text-muted-foreground"
            >
              {q.length >= 2 && !search.isFetching
                ? t("palette.nothing", { query: q })
                : t("palette.typeMore")}
            </li>
          )}
          {items.map((item, i) => {
            const header = item.group !== lastGroup;
            lastGroup = item.group;
            return [
              header ? (
                <li
                  key={`g-${item.group}-${i}`}
                  role="presentation"
                  className="px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase"
                >
                  {item.group}
                </li>
              ) : null,
              <li
                key={item.id}
                id={`${ids}-${i}`}
                role="option"
                aria-selected={i === active}
                data-index={i}
                data-testid="palette-item"
                data-item={item.id}
                onMouseMove={() => setActive(i)}
                onClick={() => void item.run()}
                className={cn(
                  "flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm",
                  i === active && "bg-muted",
                )}
              >
                {item.icon}
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.hint && (
                  <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
                    {item.hint}
                  </span>
                )}
              </li>,
            ];
          })}
        </ul>
        <p className="border-t px-3 py-2 text-xs text-muted-foreground">
          {t("palette.help")}
        </p>
      </DialogContent>
    </Dialog>
  );
}
