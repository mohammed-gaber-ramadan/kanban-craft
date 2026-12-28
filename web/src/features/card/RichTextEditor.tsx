// Lightweight rich-text editor (no editor library): a contentEditable area with
// a toolbar for headings, bold, italic, underline, lists, links, code blocks,
// images and undo/redo, plus @mentions. Content is seeded from the stored
// Markdown (escaped by lib/markdown.tsx) and saved back as Markdown
// (lib/richtext.ts), so nothing unsafe is ever stored or rendered. Pasting
// inserts plain text only.
import "@/lib/i18n-extra";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  BoldIcon,
  CodeIcon,
  ImageIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  ListOrderedIcon,
  Loader2Icon,
  Redo2Icon,
  UnderlineIcon,
  Undo2Icon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Avatar } from "@/components/Avatar";
import type { Person } from "@/lib/api";
import { markdownToHtml, safeHref } from "@/lib/markdown";
import { htmlToMarkdown } from "@/lib/richtext";
import { cn } from "@/lib/utils";

export interface EditorImage {
  name: string;
  src: string;
}

interface Props {
  initial: string;
  label: string;
  placeholder?: string;
  saveLabel: string;
  cancelLabel: string;
  onSave: (markdown: string) => Promise<boolean> | boolean;
  onCancel?: () => void;
  /** People who can be @mentioned. */
  people?: Person[];
  /** Images already attached to the card. */
  images?: EditorImage[];
  /** Uploads an image to the card and returns it. */
  uploadImage?: (file: File) => Promise<EditorImage | null>;
  compact?: boolean;
  maxLength?: number;
  testId?: string;
}

const exec = (cmd: string, value?: string) => document.execCommand(cmd, false, value);

export function RichTextEditor({
  initial,
  label,
  placeholder,
  saveLabel,
  cancelLabel,
  onSave,
  onCancel,
  people = [],
  images = [],
  uploadImage,
  compact,
  maxLength = 20000,
  testId,
}: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [empty, setEmpty] = useState(initial.trim() === "");
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [imageOpen, setImageOpen] = useState(false);
  const [mention, setMention] = useState<{ query: string; index: number } | null>(null);
  const [tooLong, setTooLong] = useState(false);
  const savedRange = useRef<Range | null>(null);
  const nextStyle = useRef<string | null>(null);
  const styleChosen = useRef(false);
  const labelId = useId();
  const listId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.innerHTML = markdownToHtml(initial);
    // A space at the end of a line isn't shown, and typing would replace it.
    const line = el.lastElementChild;
    const tail = line?.lastChild;
    if (tail?.nodeType === Node.TEXT_NODE) tail.textContent = (tail.textContent ?? "").replace(/ $/, "\u00a0");
    el.focus();
    // Caret at the end, inside the last paragraph.
    const range = document.createRange();
    range.selectNodeContents(line?.tagName === "P" ? line : el);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    try {
      exec("styleWithCSS", "false");
      exec("defaultParagraphSeparator", "p");
    } catch {
      /* not supported everywhere */
    }
    // Seeded once; later edits belong to the person.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const matches = mention
    ? people.filter((p) => `${p.display_name} ${p.email}`.toLowerCase().includes(mention.query.toLowerCase())).slice(0, 6)
    : [];

  /**
   * Firefox puts the caret inside a mention when it is clicked, or when the
   * click is past the end of its line, and then drops what is typed. This puts
   * it after the mention.
   */
  function leaveMention() {
    const sel = window.getSelection();
    const node = sel?.isCollapsed ? sel.anchorNode : null;
    const chip = node && ref.current?.contains(node) ? (node instanceof Element ? node : node.parentElement)?.closest("[data-mention]") : null;
    if (!sel || !chip) return;
    const next = chip.nextSibling;
    if (next?.nodeType === Node.TEXT_NODE) sel.collapse(next, /^[\s\u00a0]/.test(next.textContent ?? "") ? 1 : 0);
    else sel.collapse(chip.parentNode, [...chip.parentNode!.childNodes].indexOf(chip) + 1);
  }

  function remember() {
    leaveMention();
    const sel = window.getSelection();
    if (sel && sel.rangeCount && ref.current?.contains(sel.anchorNode)) savedRange.current = sel.getRangeAt(0).cloneRange();
  }

  function restore() {
    ref.current?.focus();
    const r = savedRange.current;
    if (r) {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
    }
  }

  function command(cmd: string, value?: string) {
    restore();
    exec(cmd, value);
    onInput();
  }

  function blockFormat(tag: string) {
    restore();
    exec("formatBlock", `<${tag}>`);
    onInput();
  }

  function onInput() {
    const el = ref.current;
    if (!el) return;
    const text = el.textContent ?? "";
    setEmpty(text.trim() === "" && !el.querySelector("img"));
    setTooLong(text.length > maxLength);
    // @mention suggestions: the word before the caret starts with "@".
    const sel = window.getSelection();
    if (!people.length || !sel || !sel.rangeCount || !sel.isCollapsed) return setMention(null);
    const node = sel.anchorNode;
    if (!node || node.nodeType !== Node.TEXT_NODE || !el.contains(node)) return setMention(null);
    const before = (node.textContent ?? "").slice(0, sel.anchorOffset);
    const m = /(^|\s)@([\p{L}\p{N}._-]{0,30})$/u.exec(before);
    setMention(m ? { query: m[2]!, index: 0 } : null);
  }

  function insertMention(p: Person) {
    const sel = window.getSelection();
    const node = sel?.anchorNode;
    if (!sel || !node || node.nodeType !== Node.TEXT_NODE) return;
    const offset = sel.anchorOffset;
    const before = (node.textContent ?? "").slice(0, offset);
    const at = before.lastIndexOf("@");
    if (at < 0) return;
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, offset);
    range.deleteContents();
    const chip = document.createElement("span");
    chip.setAttribute("data-mention", p.id);
    chip.setAttribute("contenteditable", "false");
    chip.className = "rounded bg-primary/12 px-1 font-medium text-primary";
    chip.textContent = `@${p.display_name}`;
    const space = document.createTextNode("\u00a0");
    range.insertNode(space);
    range.insertNode(chip);
    const after = document.createRange();
    after.setStartAfter(space);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
    setMention(null);
    onInput();
  }

  async function save() {
    const el = ref.current;
    if (!el || busy || tooLong) return;
    setBusy(true);
    try {
      await onSave(htmlToMarkdown(el));
    } finally {
      setBusy(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    leaveMention();
    if (mention && matches.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setMention({ ...mention, index: (mention.index + step + matches.length) % matches.length });
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        insertMention(matches[mention.index]!);
        return;
      }
    }
    if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      if (mention) setMention(null);
      else onCancel?.();
      return;
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void save();
    }
  }

  function addLink() {
    const href = safeHref(linkUrl);
    if (!href) return;
    restore();
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) exec("createLink", href);
    else exec("insertHTML", `<a href="${href.replace(/"/g, "&quot;")}">${href.replace(/[<>&]/g, "")}</a>&nbsp;`);
    setLinkOpen(false);
    setLinkUrl("");
    onInput();
  }

  function insertImage(img: EditorImage) {
    restore();
    const img2 = document.createElement("img");
    img2.src = img.src;
    img2.alt = img.name;
    const sel = window.getSelection();
    if (sel && sel.rangeCount && ref.current?.contains(sel.anchorNode)) {
      const r = sel.getRangeAt(0);
      r.deleteContents();
      r.insertNode(img2);
      r.setStartAfter(img2);
      r.collapse(true);
    } else ref.current?.appendChild(img2);
    setImageOpen(false);
    onInput();
  }

  const tool = (labelKey: string, icon: ReactNode, run: () => void, testid?: string) => (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={t(labelKey)}
      title={t(labelKey)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
      data-testid={testid}
    >
      {icon}
    </Button>
  );

  return (
    <div className="grid gap-2">
      <div className="rounded-lg border bg-background focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30">
        <div role="toolbar" aria-label={t("editor.toolbar")} className="flex flex-wrap items-center gap-0.5 border-b px-1 py-1">
          {!compact && (
            // The style is applied once the menu has closed, so the text selection
            // and the caret go back to the editor instead of the button.
            <Select<string>
              value={null}
              onValueChange={(v) => {
                nextStyle.current = v;
                styleChosen.current = true;
              }}
              onOpenChange={(open) => {
                if (!open) return;
                styleChosen.current = false;
                remember();
              }}
              onOpenChangeComplete={(open) => {
                const v = nextStyle.current;
                if (open || !v) return;
                nextStyle.current = null;
                blockFormat(v);
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label={t("editor.textStyle")}
                className="w-28 border-transparent bg-transparent text-xs hover:bg-muted dark:bg-transparent"
                onMouseDown={remember}
                data-testid="editor-text-style"
              >
                <SelectValue>{t("editor.textStyle")}</SelectValue>
              </SelectTrigger>
              <SelectContent finalFocus={() => !styleChosen.current}>
                <SelectItem value="p">{t("editor.normal")}</SelectItem>
                <SelectItem value="h1">{t("editor.h1")}</SelectItem>
                <SelectItem value="h2">{t("editor.h2")}</SelectItem>
                <SelectItem value="h3">{t("editor.h3")}</SelectItem>
              </SelectContent>
            </Select>
          )}
          {tool("editor.bold", <BoldIcon aria-hidden="true" />, () => command("bold"), "editor-bold")}
          {tool("editor.italic", <ItalicIcon aria-hidden="true" />, () => command("italic"))}
          {tool("editor.underline", <UnderlineIcon aria-hidden="true" />, () => command("underline"))}
          {tool("editor.bullets", <ListIcon aria-hidden="true" />, () => command("insertUnorderedList"))}
          {tool("editor.numbers", <ListOrderedIcon aria-hidden="true" />, () => command("insertOrderedList"))}
          {tool("editor.link", <LinkIcon aria-hidden="true" />, () => {
            remember();
            setImageOpen(false);
            setLinkOpen((v) => !v);
          })}
          {!compact && tool("editor.code", <CodeIcon aria-hidden="true" />, () => blockFormat("pre"))}
          {(images.length > 0 || uploadImage) &&
            tool("editor.image", <ImageIcon aria-hidden="true" />, () => {
              remember();
              setLinkOpen(false);
              setImageOpen((v) => !v);
            })}
          <span className="mx-0.5 h-5 w-px bg-border" aria-hidden="true" />
          {tool("editor.undo", <Undo2Icon aria-hidden="true" />, () => command("undo"))}
          {tool("editor.redo", <Redo2Icon aria-hidden="true" />, () => command("redo"))}
        </div>
        {linkOpen && (
          <form
            className="flex gap-2 border-b p-2"
            onSubmit={(e) => {
              e.preventDefault();
              addLink();
            }}
          >
            <Input
              autoFocus
              type="url"
              dir="ltr"
              aria-label={t("editor.linkUrl")}
              placeholder="https://"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              className="h-8"
            />
            <Button type="submit" size="sm" disabled={!safeHref(linkUrl)}>
              {t("editor.addLink")}
            </Button>
          </form>
        )}
        {imageOpen && (
          <div className="grid gap-2 border-b p-2">
            {images.length > 0 && (
              <ul className="grid grid-cols-3 gap-2" aria-label={t("editor.chooseImage")}>
                {images.map((img) => (
                  <li key={img.src}>
                    <button
                      type="button"
                      className="grid w-full gap-1 rounded-md p-1 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => insertImage(img)}
                    >
                      <img src={img.src} alt="" className="h-14 w-full rounded object-cover" />
                      <span className="truncate text-xs">{img.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {uploadImage && (
              <>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/gif,image/webp"
                  className="sr-only"
                  tabIndex={-1}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (!f) return;
                    const img = await uploadImage(f);
                    if (img) insertImage(img);
                  }}
                />
                <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => fileRef.current?.click()}>
                  {t("editor.uploadImage")}
                </Button>
              </>
            )}
          </div>
        )}
        <div className="relative">
          <span id={labelId} className="sr-only">
            {label}
          </span>
          {empty && placeholder && (
            <span className="pointer-events-none absolute start-3 top-2 text-sm text-muted-foreground" aria-hidden="true">
              {placeholder}
            </span>
          )}
          <div
            ref={ref}
            role="textbox"
            aria-multiline="true"
            aria-labelledby={labelId}
            aria-autocomplete={people.length ? "list" : undefined}
            aria-controls={mention && matches.length ? listId : undefined}
            aria-invalid={tooLong || undefined}
            contentEditable={!busy}
            suppressContentEditableWarning
            tabIndex={0}
            dir="auto"
            data-testid={testId}
            className={cn(
              "rich-text max-w-none overflow-y-auto px-3 py-2 text-sm leading-relaxed outline-none",
              compact ? "min-h-16 max-h-60" : "min-h-32 max-h-[60vh]",
            )}
            onInput={onInput}
            onKeyDown={onKeyDown}
            onKeyUp={remember}
            onMouseUp={remember}
            onClick={leaveMention}
            onBlur={remember}
            onPaste={(e) => {
              e.preventDefault();
              exec("insertText", e.clipboardData.getData("text/plain"));
            }}
            onDrop={(e) => e.preventDefault()}
          />
          {mention && matches.length > 0 && (
            <ul id={listId} role="listbox" aria-label={t("editor.mentions")} className="absolute inset-x-2 top-full z-20 mt-1 grid gap-0.5 rounded-lg bg-popover p-1 shadow-lifted ring-1 ring-foreground/10" data-testid="mention-list">
              {matches.map((p, i) => (
                <li
                  key={p.id}
                  role="option"
                  aria-selected={i === mention.index}
                  className={cn("flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm", i === mention.index && "bg-accent")}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertMention(p);
                  }}
                >
                  <Avatar name={p.display_name} avatar={p.avatar} className="size-6 text-[10px]" />
                  <span className="truncate">{p.display_name}</span>
                  <span className="truncate text-xs text-muted-foreground" dir="ltr">
                    {p.email}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {tooLong && (
        <p role="alert" className="text-xs text-destructive">
          {t("errors.too_long")}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={busy || tooLong} onClick={() => void save()} data-testid={testId ? `${testId}-save` : undefined}>
          {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
          {saveLabel}
        </Button>
        {onCancel && (
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
        )}
        <span className="ms-auto hidden text-xs text-muted-foreground sm:inline">{t("editor.shortcut")}</span>
      </div>
    </div>
  );
}
