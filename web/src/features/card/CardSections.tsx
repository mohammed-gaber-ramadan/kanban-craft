// Card sections: checklists (multiple, with progress) and attachments (files
// with image previews, links, download and removal).
import "@/lib/i18n-extra";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { CheckSquareIcon, DownloadIcon, ExternalLinkIcon, FileIcon, LinkIcon, PaperclipIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Attachment, Checklist } from "@/lib/api";
import { formatDateTime } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const isImage = (a: Attachment) => a.kind === "file" && IMAGE_TYPES.includes(a.content_type ?? "");

function size(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// --------------------------------------------------------------- checklists

interface ChecklistProps {
  checklist: Checklist;
  editable: boolean;
  onRename: (title: string) => Promise<boolean>;
  onDelete: () => void;
  onAddItem: (text: string) => Promise<boolean>;
  onToggle: (itemId: string, done: boolean) => void;
  onEditItem: (itemId: string, text: string) => Promise<boolean>;
  onDeleteItem: (itemId: string) => void;
}

export function ChecklistSection({ checklist, editable, onRename, onDelete, onAddItem, onToggle, onEditItem, onDeleteItem }: ChecklistProps) {
  const { t } = useTranslation();
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [hideDone, setHideDone] = useState(false);
  const total = checklist.items.length;
  const done = checklist.items.filter((i) => i.done).length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const items = hideDone ? checklist.items.filter((i) => !i.done) : checklist.items;

  async function add(e: FormEvent) {
    e.preventDefault();
    const v = text.trim();
    if (!v) return;
    if (await onAddItem(v)) setText("");
  }

  return (
    <section className="grid gap-2" aria-label={checklist.title} data-testid="checklist" data-title={checklist.title}>
      <div className="flex items-center gap-2">
        <CheckSquareIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        {renaming !== null ? (
          <form
            className="flex flex-1 gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (renaming.trim() && (await onRename(renaming.trim()))) setRenaming(null);
            }}
          >
            <Input autoFocus aria-label={t("checklist.title")} maxLength={200} value={renaming} onChange={(e) => setRenaming(e.target.value)} className="h-8" />
            <Button type="submit" size="sm">
              {t("card.save")}
            </Button>
          </form>
        ) : (
          <h4 className="min-w-0 flex-1 truncate text-sm font-semibold" dir="auto">
            {checklist.title}
          </h4>
        )}
        {done > 0 && (
          <Button variant="ghost" size="sm" className="h-8" onClick={() => setHideDone((v) => !v)} aria-pressed={hideDone}>
            {hideDone ? t("checklist.showDone", { count: done }) : t("checklist.hideDone")}
          </Button>
        )}
        {editable && renaming === null && (
          <>
            <Button variant="ghost" size="icon-sm" aria-label={t("checklist.rename", { title: checklist.title })} onClick={() => setRenaming(checklist.title)}>
              <PencilIcon aria-hidden="true" />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={t("checklist.delete", { title: checklist.title })} onClick={onDelete}>
              <Trash2Icon aria-hidden="true" />
            </Button>
          </>
        )}
      </div>
      <div className="flex items-center gap-2">
        <span className="w-9 text-xs text-muted-foreground tabular-nums">{pct}%</span>
        <div
          className="h-2 flex-1 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
          aria-label={t("checklist.progress", { done, total })}
        >
          <div className={cn("h-full rounded-full transition-all", pct === 100 ? "bg-moss" : "bg-primary")} style={{ width: `${pct}%` }} />
        </div>
      </div>
      <ul className="grid gap-0.5">
        {items.map((item) => (
          <li key={item.id} className="group flex items-start gap-2 rounded-md px-1 py-1 hover:bg-muted/50" data-testid="checklist-item">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0"
              checked={item.done}
              disabled={!editable}
              onChange={() => onToggle(item.id, !item.done)}
              aria-label={item.text}
            />
            {editing?.id === item.id ? (
              <form
                className="flex flex-1 gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (editing.text.trim() && (await onEditItem(item.id, editing.text.trim()))) setEditing(null);
                }}
              >
                <Input autoFocus aria-label={t("checklist.itemText")} maxLength={500} value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} className="h-8" />
                <Button type="submit" size="sm">
                  {t("card.save")}
                </Button>
              </form>
            ) : (
              <span className={cn("min-w-0 flex-1 text-sm break-words", item.done && "text-muted-foreground line-through")} dir="auto">
                {item.text}
              </span>
            )}
            {editable && editing?.id !== item.id && (
              <span className="flex opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                <Button variant="ghost" size="icon-xs" aria-label={t("checklist.editItem", { text: item.text })} onClick={() => setEditing({ id: item.id, text: item.text })}>
                  <PencilIcon aria-hidden="true" />
                </Button>
                <Button variant="ghost" size="icon-xs" aria-label={t("checklist.deleteItem", { text: item.text })} onClick={() => onDeleteItem(item.id)}>
                  <Trash2Icon aria-hidden="true" />
                </Button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {editable &&
        (adding ? (
          <form className="grid gap-2" onSubmit={add}>
            <Input
              autoFocus
              aria-label={t("checklist.itemText")}
              placeholder={t("checklist.itemPlaceholder")}
              maxLength={500}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setAdding(false);
                }
              }}
              data-testid="checklist-item-input"
            />
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={!text.trim()}>
                {t("checklist.addItem")}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setAdding(false)}>
                {t("card.cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <Button variant="secondary" size="sm" className="justify-self-start" onClick={() => setAdding(true)} data-testid="checklist-add-item">
            <PlusIcon aria-hidden="true" />
            {t("checklist.addItem")}
          </Button>
        ))}
    </section>
  );
}

// -------------------------------------------------------------- attachments

export function AttachmentsSection({
  attachments,
  editable,
  fileUrl,
  onDelete,
}: {
  attachments: Attachment[];
  editable: boolean;
  fileUrl: (a: Attachment, download?: boolean) => string;
  onDelete: (a: Attachment) => void;
}) {
  const { t } = useTranslation();
  if (attachments.length === 0) return null;
  return (
    <section className="grid grid-cols-1 gap-2" aria-labelledby="attachments-h">
      <h3 id="attachments-h" className="flex items-center gap-2 text-sm font-semibold">
        <PaperclipIcon className="size-4 text-muted-foreground" aria-hidden="true" />
        {t("attachments.title")}
      </h3>
      <ul className="grid grid-cols-1 gap-2" data-testid="attachment-list">
        {attachments.map((a) => (
          <li key={a.id} className="flex items-center gap-3 rounded-lg border bg-card p-2" data-testid="attachment" data-name={a.name}>
            {isImage(a) ? (
              <a href={fileUrl(a)} target="_blank" rel="noopener" className="shrink-0">
                <img src={fileUrl(a)} alt={t("attachments.preview", { name: a.name })} className="h-14 w-20 rounded object-cover" loading="lazy" />
              </a>
            ) : (
              <span className="grid h-14 w-20 shrink-0 place-items-center rounded bg-muted text-muted-foreground" aria-hidden="true">
                {a.kind === "link" ? <LinkIcon className="size-5" /> : <FileIcon className="size-5" />}
              </span>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium" dir="auto">
                {a.name}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {[a.kind === "file" ? size(a.size_bytes) : (a.url ?? ""), a.uploader_name, formatDateTime(a.created_at)].filter(Boolean).join(" · ")}
              </p>
            </div>
            {a.kind === "link" && a.url ? (
              <a
                className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
                aria-label={t("attachments.open", { name: a.name })}
                href={a.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
              >
                <ExternalLinkIcon aria-hidden="true" />
              </a>
            ) : (
              <a className={buttonVariants({ variant: "ghost", size: "icon-sm" })} aria-label={t("attachments.download", { name: a.name })} href={fileUrl(a, true)} download={a.name}>
                <DownloadIcon aria-hidden="true" />
              </a>
            )}
            {editable && (
              <Button variant="ghost" size="icon-sm" aria-label={t("attachments.remove", { name: a.name })} onClick={() => onDelete(a)} data-testid="attachment-remove">
                <Trash2Icon aria-hidden="true" />
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
