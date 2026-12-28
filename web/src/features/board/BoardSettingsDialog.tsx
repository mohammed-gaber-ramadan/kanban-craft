import "@/lib/i18n-extra";
// Board settings (FR-BRD-01/03): title, description, background, archive.
//
// A side panel with a clear backdrop, so the board itself shows the background
// being considered (live preview). Nothing is saved until Save; Cancel, Escape
// or clicking outside puts the saved background back.
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { AlertCircleIcon, ArchiveIcon, CheckIcon, Loader2Icon, RotateCcwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { FormField } from "@/components/FormField";
import { api, ApiError, type BoardData, type BoardDetail } from "@/lib/api";
import {
  BACKGROUND_CATEGORIES,
  BACKGROUNDS,
  backgroundOf,
  DEFAULT_BACKGROUND,
  isBackground,
  surfaceProps,
  type BackgroundCategory,
} from "@/lib/backgrounds";
import { navigate } from "@/lib/router";
import { keys } from "@/app/queries";
import { errorMessage, fieldOf } from "@/app/errors";
import { cn } from "@/lib/utils";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  /** Shows a background on the board without saving it (null: the saved one). */
  onPreview: (background: string | null) => void;
  onClose: () => void;
}

export default function BoardSettingsDialog({ workspaceId, board, onPreview, onClose }: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const saved = backgroundOf(board.background);
  const [title, setTitle] = useState(board.title);
  const [description, setDescription] = useState(board.description);
  const [background, setBackground] = useState(saved.id);
  const [category, setCategory] = useState<BackgroundCategory>(saved.category);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  // Guards against double submission before React re-renders the disabled button.
  const inFlight = useRef(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const descId = useId();
  const formId = useId();
  const rtl = document.documentElement.dir === "rtl";

  useEffect(() => {
    onPreview(background === board.background ? null : background);
  }, [background, board.background, onPreview]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateBoard(workspaceId, board.id, {
        title,
        description,
        background,
        expected_version: board.version,
      });
      qc.setQueryData<BoardData>(keys.board(workspaceId, board.id), (old) => (old ? { ...old, board: { ...old.board, ...updated } } : old));
      void qc.invalidateQueries({ queryKey: keys.boardsAll(workspaceId) });
      toast.success(t("board.saved"));
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === "version_conflict") void qc.invalidateQueries({ queryKey: keys.board(workspaceId, board.id) });
      // A background this app offers but the server refuses means the running
      // server is older than this web app (restart needed), not a bad choice.
      const unsupported = err instanceof ApiError && err.code === "invalid_background" && isBackground(background);
      setError({
        message: unsupported ? t("errors.background_unsupported") : errorMessage(t, err),
        field: fieldOf(err) === "title" ? "title" : undefined,
      });
      // The selection and the live preview stay as they were, so nothing is lost.
    } finally {
      inFlight.current = false;
      setBusy(false);
      setSaving(false);
    }
  }

  async function archive() {
    setBusy(true);
    try {
      await api.archiveBoard(workspaceId, board.id);
      void qc.invalidateQueries({ queryKey: keys.boardsAll(workspaceId) });
      qc.removeQueries({ queryKey: keys.board(workspaceId, board.id) });
      toast.success(t("board.archived"));
      onClose();
      navigate(`/w/${workspaceId}`);
    } catch (err) {
      setError({ message: errorMessage(t, err) });
    } finally {
      setBusy(false);
    }
  }

  function choose(id: string) {
    setBackground(id);
    setCategory(backgroundOf(id).category);
  }

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side={rtl ? "left" : "right"}
        overlayClassName="bg-transparent supports-backdrop-filter:backdrop-blur-none"
        className="w-full gap-0 data-[side=left]:w-full data-[side=right]:w-full sm:max-w-md data-[side=left]:sm:max-w-md data-[side=right]:sm:max-w-md"
        data-testid="board-settings"
      >
        <SheetHeader className="border-b pe-12">
          <SheetTitle>{t("board.settings")}</SheetTitle>
          <SheetDescription>{t("board.settingsIntro")}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <form id={formId} className="grid gap-5 p-4" onSubmit={save}>
            <FormField
              label={t("board.title")}
              value={title}
              maxLength={120}
              required
              onChange={(e) => setTitle(e.target.value)}
              error={error?.field === "title" ? error.message : undefined}
            />
            <div className="grid gap-1.5">
              <Label htmlFor={descId}>{t("board.description")}</Label>
              <Textarea
                id={descId}
                rows={3}
                maxLength={2000}
                dir="auto"
                placeholder={t("board.descriptionPlaceholder")}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <section className="grid gap-3" aria-labelledby={`${formId}-bg`}>
              <div className="flex items-baseline justify-between gap-2">
                <h3 id={`${formId}-bg`} className="text-sm font-medium">
                  {t("board.background")}
                </h3>
                <p className="truncate text-xs text-muted-foreground" aria-live="polite" data-testid="background-selected">
                  {t("board.bgSelected", { name: t(`board.bg.${background}`) })}
                </p>
              </div>
              <BackgroundPreview id={background} />
              <Tabs value={category} onValueChange={(v) => setCategory(v as BackgroundCategory)}>
                <TabsList className="w-full">
                  {BACKGROUND_CATEGORIES.map((c) => (
                    <TabsTrigger key={c} value={c} className="px-1.5 text-xs sm:text-sm">
                      {t(`board.bgCategory.${c}`)}
                    </TabsTrigger>
                  ))}
                </TabsList>
                {BACKGROUND_CATEGORIES.map((c) => (
                  <TabsContent key={c} value={c} className="pt-3">
                    <BackgroundGrid category={c} selected={background} onSelect={choose} rtl={rtl} />
                  </TabsContent>
                ))}
              </Tabs>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="justify-self-start"
                disabled={background === DEFAULT_BACKGROUND}
                onClick={() => choose(DEFAULT_BACKGROUND)}
                data-testid="background-reset"
              >
                <RotateCcwIcon aria-hidden="true" />
                {t("board.bgReset", { name: t(`board.bg.${DEFAULT_BACKGROUND}`) })}
              </Button>
            </section>

          </form>
          <div className="grid gap-2 px-4 pb-4">
            <Separator className="mb-2" />
            <p className="text-xs text-muted-foreground">{t("board.archiveHint")}</p>
            <Button variant="outline" className="justify-self-start" disabled={busy} onClick={() => void archive()}>
              <ArchiveIcon aria-hidden="true" />
              {t("board.archive")}
            </Button>
          </div>
        </div>
        <div className="grid gap-3 border-t bg-popover p-4">
          {error && !error.field && (
            <p
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              data-testid="board-settings-error"
            >
              <AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{error.message}</span>
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t("board.cancel")}
            </Button>
            <Button type="submit" form={formId} disabled={busy || title.trim() === ""} aria-busy={saving} data-testid="board-settings-save">
              {saving && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {saving ? t("board.saving") : t("board.save")}
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** A miniature board on the chosen background: lists and cards as they will look. */
function BackgroundPreview({ id }: { id: string }) {
  const { t } = useTranslation();
  return (
    <div
      className="board-surface flex h-32 gap-2 overflow-hidden rounded-lg p-3 ring-1 ring-foreground/10"
      role="img"
      aria-label={t("board.bgPreview", { name: t(`board.bg.${id}`) })}
      data-testid="background-preview"
      {...surfaceProps(id)}
    >
      {[3, 2, 1].map((cards, i) => (
        <div key={i} className="flex w-1/3 flex-col gap-1.5 self-start rounded-md bg-lane p-1.5 shadow-sm ring-1 ring-black/5 dark:ring-white/5">
          <div className="h-1.5 w-2/3 rounded-full bg-foreground/35" />
          {Array.from({ length: cards }, (_, j) => (
            <div key={j} className="h-4 rounded-sm bg-card shadow-xs" />
          ))}
        </div>
      ))}
    </div>
  );
}

interface GridProps {
  category: BackgroundCategory;
  selected: string;
  onSelect: (id: string) => void;
  rtl: boolean;
}

/** One category's presets as a radio group (arrow keys move and select). */
function BackgroundGrid({ category, selected, onSelect, rtl }: GridProps) {
  const { t } = useTranslation();
  const presets = BACKGROUNDS.filter((b) => b.category === category);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const focusable = Math.max(
    0,
    presets.findIndex((p) => p.id === selected),
  );

  function onKeyDown(e: KeyboardEvent, index: number) {
    const next = rtl ? "ArrowLeft" : "ArrowRight";
    const prev = rtl ? "ArrowRight" : "ArrowLeft";
    let to: number | null = null;
    if (e.key === next || e.key === "ArrowDown") to = (index + 1) % presets.length;
    else if (e.key === prev || e.key === "ArrowUp") to = (index - 1 + presets.length) % presets.length;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = presets.length - 1;
    if (to === null) return;
    e.preventDefault();
    onSelect(presets[to]!.id);
    refs.current[to]?.focus();
  }

  return (
    <div role="radiogroup" aria-label={t(`board.bgCategory.${category}`)} className="grid grid-cols-3 gap-2 sm:grid-cols-4">
      {presets.map((p, i) => {
        const checked = p.id === selected;
        const name = t(`board.bg.${p.id}`);
        return (
          <button
            key={p.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={name}
            tabIndex={i === focusable ? 0 : -1}
            data-background={p.id}
            onClick={() => onSelect(p.id)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className="group grid min-w-0 gap-1 rounded-lg p-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              className={cn(
                "board-surface relative grid h-14 place-items-center rounded-md ring-1 ring-foreground/10 transition-shadow group-hover:ring-foreground/30",
                checked && "ring-2 ring-primary ring-offset-2 ring-offset-popover group-hover:ring-primary",
              )}
              {...surfaceProps(p.id)}
            >
              {checked && (
                <span className="grid size-6 place-items-center rounded-full bg-primary text-primary-foreground shadow">
                  <CheckIcon className="size-4" aria-hidden="true" />
                </span>
              )}
            </span>
            <span className={cn("truncate px-0.5 text-xs", checked ? "font-medium text-foreground" : "text-muted-foreground")} aria-hidden="true">
              {name}
            </span>
          </button>
        );
      })}
    </div>
  );
}
