// What a template would make, before anything is made (v0.6.0): a small picture
// of the board, or the outline of the card.
import type { ReactNode } from "react";
import { surfaceProps } from "@/lib/backgrounds";
import { labelColor } from "@/lib/labels";
import type { BoardPreview, TemplateCardPayload } from "@/lib/api-v3";
import { Markdown } from "@/lib/markdown";
import { useText } from "./text";

function Labels({ labels }: { labels: { name: string; color: string }[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {labels.map((l, i) => {
        const c = labelColor(l.color);
        return (
          <span key={i} className="min-w-6 rounded-md px-1.5 text-xs font-medium" style={{ background: c.bg, color: c.fg }}>
            {l.name || "\u00a0"}
          </span>
        );
      })}
    </span>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[auto_1fr]">
      {rows.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="max-sm:mb-1">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function BoardPicture({ preview }: { preview: BoardPreview }) {
  const { tt } = useText();
  return (
    <div
      className="board-surface overflow-x-auto rounded-xl p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      tabIndex={0}
      role="group"
      aria-label={tt("preview.lists", "The lists, in order")}
      data-testid="template-picture"
      {...surfaceProps(preview.background)}
    >
      <ol className="flex w-max items-start gap-2">
        {preview.lists.map((l, i) => (
          <li key={i} className="grid w-40 gap-1.5 rounded-lg bg-card p-2 text-xs text-card-foreground shadow-sm" data-testid="template-picture-list">
            <span className="truncate font-semibold" dir="auto">
              {l.title}
            </span>
            {l.titles.map((title, n) => (
              <span key={n} className="line-clamp-2 rounded-md border bg-background px-2 py-1.5" dir="auto">
                {title}
              </span>
            ))}
            {l.cards > l.titles.length && <span className="text-muted-foreground">{tt("preview.moreCards", "+{{count}} more", { count: l.cards - l.titles.length })}</span>}
            {l.cards === 0 && <span className="text-muted-foreground">{tt("preview.empty", "Empty")}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function BoardFacts({ preview: p }: { preview: BoardPreview }) {
  const { tt, i18n } = useText();
  const and = new Intl.ListFormat(i18n.language, { type: "conjunction" });
  const rows: [string, ReactNode][] = [];
  if (p.checklists) rows.push([tt("preview.checklists", "Checklists"), tt("preview.items", "{{count}} checklists, {{items}} items in all", { one: "{{count}} checklist, {{items}} items in all", count: p.checklists, items: p.items })]);
  if (p.labels.length) rows.push([tt("preview.labels", "Labels"), <Labels key="labels" labels={p.labels} />]);
  if (p.fields.length) rows.push([tt("preview.fields", "Custom fields"), and.format(p.fields.map((f) => f.name))]);
  if (p.extensions.length) rows.push([tt("preview.extensions", "Extensions"), and.format(p.extensions)]);
  if (p.relations) rows.push([tt("preview.relations", "Links between cards"), String(p.relations)]);
  const has = [
    p.assignees && tt("preview.assignees", "Assigned members"),
    p.dates && tt("preview.dates", "Dates"),
    p.attachments && tt("preview.attachments", "Attachments"),
  ].filter((x): x is string => !!x);
  if (has.length) rows.push([tt("preview.also", "Also in it"), has.join(", ")]);
  return (
    <>
      <p className="text-sm font-medium" data-testid="template-counts">
        {tt("preview.listCount", "{{count}} lists", { one: "{{count}} list", count: p.lists.length })} · {tt("preview.cardCount", "{{count}} cards", { one: "{{count}} card", count: p.cards })}
      </p>
      {rows.length > 0 && <Facts rows={rows} />}
      <p className="text-xs text-muted-foreground">{tt("preview.never", "The new board starts without comments, history and automations.")}</p>
    </>
  );
}

export function CardOutline({ card }: { card: TemplateCardPayload }) {
  const { t, tt } = useText();
  return (
    <div className="grid gap-2 rounded-xl border bg-muted/40 p-3 text-sm" data-testid="template-card-outline">
      <span className="font-semibold" dir="auto">
        {card.title}
      </span>
      {!!card.labels?.length && <Labels labels={card.labels} />}
      {!!card.priority && <span className="text-xs text-muted-foreground">{t(`priority.${["none", "low", "medium", "high", "urgent"][card.priority]}`)}</span>}
      {card.description && (
        <div className="max-h-40 overflow-hidden" dir="auto">
          <Markdown source={card.description} />
        </div>
      )}
      {(card.checklists ?? []).map((c, i) => (
        <div key={i} className="grid gap-0.5">
          <span className="font-medium" dir="auto">
            {c.title}
          </span>
          <ul className="list-disc ps-5 text-muted-foreground">
            {c.items.slice(0, 6).map((x, n) => (
              <li key={n} dir="auto">
                {x}
              </li>
            ))}
          </ul>
          {c.items.length > 6 && <span className="text-xs text-muted-foreground">{tt("preview.moreCards", "+{{count}} more", { count: c.items.length - 6 })}</span>}
        </div>
      ))}
      {!!card.fields?.length && <span className="text-xs text-muted-foreground">{tt("preview.withFields", "With custom field values")}</span>}
    </div>
  );
}
