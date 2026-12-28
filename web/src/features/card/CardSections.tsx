// The frame every content section of a card shares (icon, heading, actions, fold
// away) and the attachments: a compact list of files and links.
import "@/lib/i18n-extra";
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronUpIcon, DownloadIcon, EllipsisIcon, ExternalLinkIcon, ImageOffIcon, LinkIcon, Loader2Icon, PaperclipIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Attachment } from "@/lib/api";
import { formatDateTime } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { isImported } from "@/features/import/isImported";
import { useText } from "@/features/v3/text";
import { AttachmentForm } from "./CardPopovers";

// ------------------------------------------------------------------ section

const FOLDED_KEY = "kc-card-folded";
const FOLDED_MAX = 200;

function folded(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Remembers on this device whether a section is folded away. */
export function rememberFolded(id: string, on: boolean) {
  try {
    const rest = folded().filter((x) => x !== id);
    localStorage.setItem(FOLDED_KEY, JSON.stringify(on ? [...rest, id].slice(-FOLDED_MAX) : rest));
  } catch {
    /* not remembered without storage */
  }
}

/** Menu rows are tall enough for a finger on touch screens. */
export const MENU_ITEM = "min-h-8 gap-2 px-2 pointer-coarse:min-h-11";

export interface SectionProps {
  /** Identifies the section; it stays folded on this device under this name. */
  id: string;
  icon: ReactNode;
  title: string;
  /** Shown beside the title: a name, a count. */
  aside?: ReactNode;
  /** Buttons at the end of the heading. */
  actions?: ReactNode;
  /** Accessible name when the title alone doesn't say enough. */
  label?: string;
  testId: string;
  data?: Record<string, string>;
  children: ReactNode;
}

export function Section({ id, icon, title, aside, actions, label, testId, data, children }: SectionProps) {
  const { tt } = useText();
  const [open, setOpen] = useState(() => !folded().includes(id));
  // Once shown, the content stays in place, so folding never loses what is being typed.
  const [seen, setSeen] = useState(open);
  const ids = useId();
  const name = label ?? title;
  return (
    <section className="@container grid min-w-0 grid-cols-1 gap-2 border-t pt-4" aria-label={name} data-testid={testId} data-section={id} {...data}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="grid size-6 shrink-0 place-items-center text-muted-foreground [&_svg]:size-4.5" aria-hidden="true">
          {icon}
        </span>
        <div className="flex min-w-0 flex-1 basis-32 flex-wrap items-baseline gap-x-2">
          <h3 className="text-base font-semibold">{title}</h3>
          {aside}
        </div>
        <div className="ms-auto flex items-center gap-1">
          {actions}
          <Button
            variant="ghost"
            size="icon"
            className="aria-expanded:not-hover:bg-transparent pointer-coarse:size-11"
            aria-expanded={open}
            aria-controls={`${ids}-body`}
            aria-label={open ? tt("card.fold", "Hide {{section}}", { section: name }) : tt("card.unfold", "Show {{section}}", { section: name })}
            onClick={() => {
              rememberFolded(id, open);
              setSeen(true);
              setOpen(!open);
            }}
            data-testid={`${testId}-fold`}
          >
            <ChevronUpIcon className={cn("transition-transform motion-reduce:transition-none", !open && "rotate-180")} aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div id={`${ids}-body`} hidden={!open} className={cn("min-w-0 gap-2 @[34rem]:ps-8", open && "grid grid-cols-1")} data-section-body="">
        {seen && children}
      </div>
    </section>
  );
}

// -------------------------------------------------------------- attachments

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const isImage = (a: Attachment) => a.kind === "file" && !a.unavailable && IMAGE_TYPES.includes(a.content_type ?? "");

function size(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** "PDF", "DOCX"…: what the name ends with, when it is short enough to be a type. */
const extension = (name: string) => /\.([a-z0-9]{1,4})$/i.exec(name)?.[1]?.toUpperCase() ?? "";

/** A small picture, the file's type, or a link sign. */
function FileMark({ a, src, broken, onBroken }: { a: Attachment; src: string; broken: boolean; onBroken: () => void }) {
  return (
    <span className="grid h-9 w-11 shrink-0 place-items-center overflow-hidden rounded-md border bg-muted text-muted-foreground" aria-hidden="true">
      {isImage(a) && !broken ? (
        <img src={src} alt="" className="size-full object-cover" loading="lazy" onError={onBroken} />
      ) : broken ? (
        <ImageOffIcon className="size-4" />
      ) : a.kind === "link" ? (
        <LinkIcon className="size-4" />
      ) : extension(a.name) ? (
        <span className="text-[10px] font-bold tracking-tight text-foreground" dir="ltr">
          {extension(a.name)}
        </span>
      ) : (
        <PaperclipIcon className="size-4" />
      )}
    </span>
  );
}

function AttachmentRow({ a, editable, fileUrl, onDelete }: { a: Attachment; editable: boolean; fileUrl: (a: Attachment, download?: boolean) => string; onDelete: (a: Attachment) => void }) {
  const { t, tt } = useText();
  const [broken, setBroken] = useState(false);
  const link = a.kind === "link" ? a.url : null;
  const opens = !!link || (isImage(a) && !broken);
  const href = link || fileUrl(a, !opens);
  const by = a.uploader_name && isImported(a.uploader_id, a.uploader_name) ? `${a.uploader_name} (${tt("import.marker", "imported")})` : a.uploader_name;
  const about = [link, by, formatDateTime(a.created_at)].filter(Boolean).join(" · ");
  const row = (
    <>
      <FileMark a={a} src={fileUrl(a)} broken={broken || !!a.unavailable} onBroken={() => setBroken(true)} />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm font-medium wrap-anywhere group-hover/file:underline" dir="auto" title={a.name} aria-hidden={!a.unavailable}>
          {a.name}
        </span>
        <span className={cn("block text-xs text-muted-foreground", !a.unavailable && "truncate")}>
          {a.unavailable ? `${tt("card.fileNotImported", "The file wasn't in the import, so it can't be opened.")} ` : broken && `${tt("card.fileUnavailable", "The preview is unavailable.")} `}
          {about}
        </span>
      </span>
    </>
  );
  return (
    <li className="flex min-w-0 items-center gap-2 border-b py-1.5 last:border-b-0" data-testid="attachment" data-attachment-id={a.id} data-name={a.name}>
      {a.unavailable ? (
        <div className="flex min-h-11 min-w-0 flex-1 items-center gap-3" data-testid="attachment-unavailable">
          {row}
        </div>
      ) : (
        <a
          href={href}
          {...(opens ? { target: "_blank", rel: link ? "noopener noreferrer nofollow" : "noopener" } : { download: a.name })}
          className="group/file flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">{opens ? t("attachments.open", { name: a.name }) : t("attachments.download", { name: a.name })}</span>
          {row}
        </a>
      )}
      {a.kind === "file" && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{size(a.size_bytes)}</span>}
      {/* Without the file, removing its name is all there is to do. */}
      {(!a.unavailable || editable) && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="outline" size="icon" className="pointer-coarse:size-11" aria-label={tt("card.actionsFor", "Actions for {{name}}", { name: a.name })} data-testid="attachment-menu">
                <EllipsisIcon aria-hidden="true" />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="w-48">
            {opens && (
              <DropdownMenuItem className={MENU_ITEM} render={<a href={href} target="_blank" rel="noopener noreferrer nofollow" />}>
                <ExternalLinkIcon aria-hidden="true" />
                {tt("card.openFile", "Open")}
              </DropdownMenuItem>
            )}
            {a.kind === "file" && !a.unavailable && (
              <DropdownMenuItem className={MENU_ITEM} render={<a href={fileUrl(a, true)} download={a.name} />} data-testid="attachment-download">
                <DownloadIcon aria-hidden="true" />
                {tt("card.downloadFile", "Download")}
              </DropdownMenuItem>
            )}
            {editable && (
              <>
                {!a.unavailable && <DropdownMenuSeparator />}
                <DropdownMenuItem className={MENU_ITEM} variant="destructive" onClick={() => onDelete(a)} data-testid="attachment-remove">
                  <Trash2Icon aria-hidden="true" />
                  {tt("card.removeFile", "Remove")}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}

interface AttachmentsProps {
  attachments: Attachment[];
  /** Names of files on their way to the server. */
  uploading: string[];
  editable: boolean;
  maxMb: number;
  fileUrl: (a: Attachment, download?: boolean) => string;
  onDelete: (a: Attachment) => void;
  onUpload: (f: File) => Promise<boolean>;
  onLink: (url: string, name: string) => Promise<boolean>;
}

export function AttachmentsSection({ attachments, uploading, editable, maxMb, fileUrl, onDelete, onUpload, onLink }: AttachmentsProps) {
  const { t } = useTranslation();
  const { tt } = useText();
  const [adding, setAdding] = useState(false);
  if (attachments.length === 0 && uploading.length === 0) return null;
  return (
    <Section
      id="attachments"
      testId="card-attachments"
      icon={<PaperclipIcon />}
      title={t("attachments.title")}
      aside={<span className="text-sm text-muted-foreground tabular-nums">({attachments.length})</span>}
      actions={
        editable && (
          <Popover open={adding} onOpenChange={setAdding}>
            <PopoverTrigger
              render={
                <Button variant="ghost" size="sm" className="h-8 text-primary pointer-coarse:h-11" data-testid="attachment-new">
                  <PlusIcon aria-hidden="true" />
                  {tt("card.addAttachment", "Add attachment")}
                </Button>
              }
            />
            <PopoverContent align="end" title={t("cardx.attachment")} data-testid="attachment-popover">
              <AttachmentForm maxMb={maxMb} onUpload={onUpload} onLink={onLink} onDone={() => setAdding(false)} />
            </PopoverContent>
          </Popover>
        )
      }
    >
      <ul className="grid grid-cols-1" data-testid="attachment-list">
        {attachments.map((a) => (
          <AttachmentRow key={a.id} a={a} editable={editable} fileUrl={fileUrl} onDelete={onDelete} />
        ))}
        {uploading.map((name, i) => (
          <li key={`up-${i}`} className="flex min-w-0 items-center gap-3 py-2 text-sm text-muted-foreground" data-testid="attachment-uploading">
            <Loader2Icon className="size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <span className="truncate" role="status">
              {tt("card.uploading", "Uploading {{name}}…", { name })}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}
