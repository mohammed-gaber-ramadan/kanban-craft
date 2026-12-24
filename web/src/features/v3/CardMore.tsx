// Card details additions (v0.3.0): card buttons, custom fields, location, and
// the sections of turned-on extensions (time and estimate, dependencies,
// votes, repetition), plus "Save as template".
import "@/lib/i18n-extra";
import { useId, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { BanIcon, BookmarkPlusIcon, ExternalLinkIcon, MapPinIcon, PlayIcon, RepeatIcon, ThumbsUpIcon, TimerIcon, Trash2Icon, ZapIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import type { BoardDetail, CustomField, FieldValue } from "@/lib/api";
import { v3, type CardMore as More } from "@/lib/api-v3";
import { readLocation } from "@/lib/map-links";
import { keys } from "@/app/queries";
import { errorMessage } from "@/app/errors";
import type { BoardCommand } from "@/features/board/BoardToolbar";
import { inFieldOrder, optionColors } from "./fieldFormat";
import { duration, useText } from "./text";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  cardId: string;
  cardTitle: string;
  editable: boolean;
}

function Block({ id, icon, title, children, testId }: { id: string; icon: ReactNode; title: string; children: ReactNode; testId: string }) {
  return (
    <section className="grid gap-2" aria-labelledby={id} data-testid={testId}>
      <h3 id={id} className="flex items-center gap-2 text-sm font-semibold">
        {icon}
        {title}
      </h3>
      {children}
    </section>
  );
}

export default function CardMore({ workspaceId, board, cardId, cardTitle, editable }: Props) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const key = [...keys.card(workspaceId, board.id, cardId), "more"];
  const query = useQuery({ queryKey: key, queryFn: () => v3.cardMore(workspaceId, board.id, cardId), staleTime: 10_000 });
  const more = query.data;
  const ext = more?.extensions ?? board.extensions ?? {};
  const fields = inFieldOrder(board.fields);
  const cardButtons = (board.buttons ?? []).filter((b) => b.kind === "card_button");

  async function change(work: () => Promise<unknown>, done?: string) {
    try {
      await work();
      if (done) toast.success(done);
      void qc.invalidateQueries({ queryKey: keys.card(workspaceId, board.id, cardId) });
      void qc.invalidateQueries({ queryKey: keys.board(workspaceId, board.id) });
      return true;
    } catch (err) {
      toast.error(errorMessage(t, err));
      return false;
    }
  }

  const board$ = (detail: BoardCommand) => window.dispatchEvent(new CustomEvent<BoardCommand>("kc:board", { detail }));

  return (
    <div className="grid gap-5" data-testid="card-more">
      {(cardButtons.length > 0 || editable) && (
        <Block id="buttons-h" icon={<ZapIcon className="size-4" aria-hidden="true" />} title={tt("card.buttons", "Card buttons")} testId="card-buttons">
          <div className="flex flex-wrap gap-2">
            {cardButtons.map((b) => (
              <Button
                key={b.id}
                variant="outline"
                size="sm"
                disabled={!editable}
                data-testid="card-button"
                onClick={() =>
                  void change(async () => {
                    const out = await v3.runAutomation(workspaceId, board.id, b.id, cardId);
                    toast.success(
                      out.steps.length
                        ? tt("card.buttonDone", "“{{name}}”: {{steps}}", { name: b.name, steps: out.steps.join("; ") })
                        : tt("card.buttonNothing", "“{{name}}” had nothing to change.", { name: b.name }),
                    );
                  })
                }
              >
                <PlayIcon aria-hidden="true" />
                {b.name}
              </Button>
            ))}
            {editable && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  board$({
                    action: "automation",
                    draft: { name: "", kind: "card_button", trigger: { type: "button" }, conditions: { op: "and", items: [] }, actions: [] },
                  })
                }
                data-testid="card-button-new"
              >
                {tt("card.newButton", "Create a card button…")}
              </Button>
            )}
          </div>
        </Block>
      )}

      {fields.length > 0 && (
        <Block id="fields-h" icon={<span aria-hidden="true">▤</span>} title={tt("card.fields", "Custom fields")} testId="card-fields">
          <div className="grid gap-3 sm:grid-cols-2">
            {fields.map((f) => (
              <FieldEditor
                // Typed values start afresh when saved; a dropdown stays, so it keeps keyboard focus.
                key={f.kind === "dropdown" ? f.id : `${f.id}:${String(more?.fields?.[f.id] ?? "")}`}
                field={f}
                value={more?.fields?.[f.id]}
                editable={editable}
                onSave={(v) => change(() => v3.setFieldValue(workspaceId, board.id, cardId, f.id, v))}
              />
            ))}
          </div>
        </Block>
      )}

      <LocationBlock
        key={JSON.stringify(more?.location ?? null)}
        location={more?.location ?? null}
        editable={editable}
        onSave={(loc) => change(() => v3.setLocation(workspaceId, board.id, cardId, loc), tt("card.locationSaved", "Location saved."))}
      />

      {ext["time-tracking"] && more && (
        <Block id="time-h" icon={<TimerIcon className="size-4" aria-hidden="true" />} title={tt("card.time", "Time")} testId="card-time">
          <TimeBlock more={more} editable={editable} change={change} ids={{ ws: workspaceId, board: board.id, card: cardId }} />
        </Block>
      )}

      {ext["dependencies"] && more && (
        <Block id="deps-h" icon={<BanIcon className="size-4" aria-hidden="true" />} title={tt("card.deps", "Dependencies")} testId="card-dependencies">
          <p className="text-sm">{tt("card.blockedBy", "Blocked by")}</p>
          {more.blocked_by.length === 0 && <p className="text-xs text-muted-foreground">{tt("card.noBlockers", "Nothing blocks this card.")}</p>}
          <ul className="grid gap-1">
            {more.blocked_by.map((c) => (
              <li key={c.id} className="flex items-center gap-2 text-sm" data-testid="card-blocker">
                <span className={c.due_complete ? "text-muted-foreground line-through" : ""}>{c.title}</span>
                <span className="text-xs text-muted-foreground">{c.list_title}</span>
                {editable && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="ms-auto"
                    aria-label={tt("card.removeBlocker", "Remove blocker {{card}}", { card: c.title })}
                    onClick={() => void change(() => v3.setBlocker(workspaceId, board.id, cardId, c.id, false))}
                  >
                    <Trash2Icon aria-hidden="true" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {editable && (
            <SelectField
              size="sm"
              aria-label={tt("card.addBlocker", "Add a card that blocks this one")}
              placeholder={tt("card.addBlocker", "Add a card that blocks this one")}
              value=""
              onValueChange={(v) => void change(() => v3.setBlocker(workspaceId, board.id, cardId, v, true))}
              options={board.cards.filter((c) => c.id !== cardId && !more.blocked_by.some((b) => b.id === c.id)).map((c) => ({ value: c.id, label: c.title }))}
              data-testid="card-add-blocker"
            />
          )}
          {more.blocking.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {tt("card.blocking", "This card blocks: {{cards}}", { cards: more.blocking.map((c) => c.title).join(", ") })}
            </p>
          )}
        </Block>
      )}

      {ext["voting"] && more && (
        <Block id="votes-h" icon={<ThumbsUpIcon className="size-4" aria-hidden="true" />} title={tt("card.votes", "Votes")} testId="card-votes">
          <div className="flex items-center gap-3">
            <Button
              variant={more.voted ? "secondary" : "outline"}
              size="sm"
              aria-pressed={more.voted}
              disabled={!editable}
              onClick={() => void change(() => v3.setVote(workspaceId, board.id, cardId, !more.voted))}
              data-testid="card-vote"
            >
              <ThumbsUpIcon aria-hidden="true" />
              {more.voted ? tt("card.unvote", "Remove my vote") : tt("card.vote", "Vote")}
            </Button>
            <span className="text-sm tabular-nums" data-testid="card-vote-count">
              {tt("card.voteCount", "{{n}} vote(s)", { n: more.votes })}
            </span>
          </div>
        </Block>
      )}

      {ext["repeating-tasks"] && more && (
        <Block id="repeat-h" icon={<RepeatIcon className="size-4" aria-hidden="true" />} title={tt("card.repeat", "Repeat")} testId="card-repeat">
          <p className="text-xs text-muted-foreground">{tt("card.repeatHelp", "When this card is completed, a new one is created with its dates moved on.")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <SelectField
              size="sm"
              className="w-44"
              aria-label={tt("card.repeat", "Repeat")}
              disabled={!editable}
              value={more.recurrence?.unit ?? ""}
              onValueChange={(v) =>
                void change(() => v3.setRecurrence(workspaceId, board.id, cardId, v ? { unit: v as "day" | "week" | "month", every: more.recurrence?.every ?? 1 } : null))
              }
              options={[
                { value: "", label: tt("card.repeatNever", "Doesn’t repeat") },
                { value: "day", label: tt("card.repeatDay", "Every day") },
                { value: "week", label: tt("card.repeatWeek", "Every week") },
                { value: "month", label: tt("card.repeatMonth", "Every month") },
              ]}
              data-testid="card-repeat-unit"
            />
          </div>
        </Block>
      )}

      {editable && <SaveTemplate workspaceId={workspaceId} boardId={board.id} cardId={cardId} title={cardTitle} />}
    </div>
  );
}

function FieldEditor({ field, value, editable, onSave }: { field: CustomField; value: FieldValue | undefined; editable: boolean; onSave: (v: FieldValue | null) => Promise<boolean> }) {
  const { tt } = useText();
  const [draft, setDraft] = useState<string>(value === undefined || value === null ? "" : String(value));
  const id = `cf-${field.id}`;
  const commit = (v: FieldValue | null) => {
    const same = (v === null ? "" : String(v)) === (value === undefined || value === null ? "" : String(value));
    if (!same) void onSave(v);
  };
  const label = (
    <label htmlFor={id} className="text-xs font-medium text-muted-foreground" dir="auto">
      {field.name}
    </label>
  );
  if (field.kind === "checkbox")
    return (
      <label className="flex items-center gap-2 text-sm" data-testid="card-field" data-field-name={field.name}>
        <input id={id} type="checkbox" checked={value === true} disabled={!editable} onChange={(e) => void onSave(e.target.checked)} />
        {field.name}
      </label>
    );
  if (field.kind === "dropdown") {
    const opt = field.options.find((o) => o.id === value);
    return (
      <div className="grid gap-1" data-testid="card-field" data-field-name={field.name}>
        {label}
        <SelectField
          id={id}
          size="sm"
          disabled={!editable}
          value={typeof value === "string" ? value : ""}
          style={opt ? optionColors(opt.color) : undefined}
          onValueChange={(v) => void onSave(v || null)}
          options={[{ value: "", label: tt("card.fieldNone", "—") }, ...field.options.map((o) => ({ value: o.id, label: o.label }))]}
        />
      </div>
    );
  }
  const type = field.kind === "number" ? "number" : field.kind === "date" ? "date" : field.kind === "link" ? "url" : "text";
  return (
    <div className={field.kind === "long_text" ? "grid gap-1 sm:col-span-2" : "grid gap-1"} data-testid="card-field" data-field-name={field.name}>
      {label}
      {field.kind === "long_text" ? (
        <textarea
          id={id}
          className="min-h-16 rounded-md border border-input bg-background p-2 text-sm disabled:opacity-60"
          disabled={!editable}
          value={draft}
          dir="auto"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => commit(draft.trim() ? draft : null)}
        />
      ) : (
        <Input
          id={id}
          type={type}
          disabled={!editable}
          value={draft}
          dir="auto"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => commit(draft.trim() === "" ? null : field.kind === "number" ? Number(draft) : draft.trim())}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
      )}
      {field.kind === "link" && typeof value === "string" && value && (
        <a href={value} target="_blank" rel="noopener noreferrer nofollow" className="truncate text-xs text-primary underline">
          {value}
        </a>
      )}
    </div>
  );
}

const pair = (at: { lat: number; lng: number }) => `${at.lat.toFixed(5)}, ${at.lng.toFixed(5)}`;

function LocationBlock({
  location,
  editable,
  onSave,
}: {
  location: More["location"];
  editable: boolean;
  onSave: (loc: { name: string; lat: number; lng: number } | null) => Promise<boolean>;
}) {
  const { tt } = useText();
  const [name, setName] = useState(location?.name ?? "");
  const saved = location ? pair(location) : "";
  const [coords, setCoords] = useState(saved);
  const ids = useId();
  // Unchanged text stands for the saved spot itself, which may be more precise than shown.
  const input = location && coords === saved ? { at: { lat: location.lat, lng: location.lng } } : readLocation(coords);
  const parsed = input && "at" in input ? input.at : null;
  const problem = input && "problem" in input ? input.problem : null;
  if (!editable && !location) return null;
  return (
    <section className="grid gap-2" aria-labelledby="loc-h" data-testid="card-location">
      <h3 id="loc-h" className="flex items-center gap-2 text-sm font-semibold">
        <MapPinIcon className="size-4" aria-hidden="true" />
        {tt("card.location", "Location")}
      </h3>
      {editable ? (
        <form
          className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            if (parsed) void onSave({ name: name.trim(), ...parsed });
          }}
        >
          <Input aria-label={tt("card.locationName", "Place or address")} placeholder={tt("card.locationName", "Place or address")} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} data-testid="card-location-name" />
          <Input
            aria-label={tt("card.coordinates", "Google Maps link or coordinates (latitude, longitude)")}
            placeholder={tt("card.coordinatesHint", "Google Maps link or 52.52, 13.405")}
            value={coords}
            onChange={(e) => setCoords(e.target.value)}
            aria-invalid={problem !== null}
            aria-describedby={`${ids}-review ${ids}-help`}
            data-testid="card-location-coords"
          />
          <div className="flex gap-1">
            <Button type="submit" size="sm" variant="secondary" disabled={!parsed} data-testid="card-location-save">
              {tt("card.locationSet", "Set location")}
            </Button>
            {location && (
              <Button type="button" size="sm" variant="ghost" onClick={() => void onSave(null)}>
                {tt("card.locationClear", "Clear")}
              </Button>
            )}
          </div>
          <div id={`${ids}-review`} role="status" className="empty:hidden sm:col-span-3" data-testid="card-location-review">
            {parsed && coords !== saved && (
              <p className="text-sm">
                {tt("card.locationReview", "Location to set: {{at}}. Check it, then choose “Set location”.", { at: pair(parsed) })}
              </p>
            )}
            {problem && (
              <p className="text-sm text-destructive">
                {problem === "short"
                  ? tt(
                      "card.locationShort",
                      "This short link does not contain the location. Open it in Google Maps, then copy the full link from the address bar, or copy the latitude and longitude, and paste that here.",
                    )
                  : problem === "no_pin"
                    ? tt(
                        "card.locationNoPin",
                        "This link does not identify a specific pin. In Google Maps, select a place or drop a pin and copy its link, or paste the latitude and longitude.",
                      )
                    : tt("card.locationInvalid", "This is not a location. Enter a latitude from -90 to 90 and a longitude from -180 to 180, such as 52.52, 13.405, or paste a Google Maps link.")}
                {location && ` ${tt("card.locationKept", "The saved location has not changed.")}`}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:col-span-3">
            {/* Always the plain start page: no place name, card text or referring address goes along. */}
            <a
              href="https://www.google.com/maps"
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
              className={buttonVariants({ variant: "outline", size: "sm" })}
              data-testid="open-google-maps"
            >
              <ExternalLinkIcon aria-hidden="true" />
              {tt("card.openGoogleMaps", "Open Google Maps")}
              <span className="sr-only">{tt("card.newTab", "(opens in a new tab)")}</span>
            </a>
            <p id={`${ids}-help`} className="min-w-48 flex-1 text-xs text-muted-foreground">
              {tt("card.locationHelp", "Find a place there, copy its link and paste it above. You can also paste coordinates or place the card on the Map view. The link is read on this page; nothing is sent to Google.")}
            </p>
          </div>
        </form>
      ) : (
        <p className="text-sm">
          {location?.name || ""} {location && `(${location.lat.toFixed(4)}, ${location.lng.toFixed(4)})`}
        </p>
      )}
    </section>
  );
}

function TimeBlock({
  more,
  editable,
  change,
  ids,
}: {
  more: More;
  editable: boolean;
  change: (w: () => Promise<unknown>, done?: string) => Promise<boolean>;
  ids: { ws: string; board: string; card: string };
}) {
  const { tt } = useText();
  const [estimate, setEstimate] = useState(more.estimate_minutes ? String(more.estimate_minutes / 60) : "");
  const [minutes, setMinutes] = useState("");
  const [note, setNote] = useState("");
  const over = !!more.estimate_minutes && more.spent_minutes > more.estimate_minutes;
  return (
    <div className="grid gap-2">
      <p className={over ? "text-sm font-medium text-destructive" : "text-sm"} data-testid="card-time-summary">
        {more.estimate_minutes
          ? tt("card.timeSummary", "{{spent}} spent of {{estimate}} estimated", { spent: duration(more.spent_minutes), estimate: duration(more.estimate_minutes) })
          : tt("card.timeSpent", "{{spent}} spent", { spent: duration(more.spent_minutes) })}
      </p>
      {editable && (
        <div className="grid gap-2 sm:grid-cols-2">
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const h = estimate.trim() === "" ? null : Math.round(Number(estimate) * 60);
              if (h === null || (Number.isFinite(h) && h >= 0)) void change(() => v3.setEstimate(ids.ws, ids.board, ids.card, h), tt("card.estimateSaved", "Estimate saved."));
            }}
          >
            <label className="grid flex-1 gap-1 text-xs">
              {tt("card.estimate", "Estimate (hours)")}
              <Input type="number" min="0" step="0.25" value={estimate} onChange={(e) => setEstimate(e.target.value)} data-testid="card-estimate" />
            </label>
            <Button type="submit" size="sm" variant="secondary">
              {tt("card.set", "Set")}
            </Button>
          </form>
          <form
            className="flex items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              const m = Math.round(Number(minutes));
              if (!(m > 0)) return;
              if (await change(() => v3.addTime(ids.ws, ids.board, ids.card, m, note), tt("card.timeLogged", "Time logged."))) {
                setMinutes("");
                setNote("");
              }
            }}
          >
            <label className="grid w-24 gap-1 text-xs">
              {tt("card.minutes", "Minutes")}
              <Input type="number" min="1" value={minutes} onChange={(e) => setMinutes(e.target.value)} data-testid="card-time-minutes" />
            </label>
            <label className="grid flex-1 gap-1 text-xs">
              {tt("card.note", "Note")}
              <Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
            </label>
            <Button type="submit" size="sm" variant="secondary" data-testid="card-time-log">
              {tt("card.log", "Log")}
            </Button>
          </form>
        </div>
      )}
      {more.time_entries.length > 0 && (
        <ul className="grid gap-1 text-sm" data-testid="card-time-entries">
          {more.time_entries.slice(0, 20).map((e) => (
            <li key={e.id} className="flex items-center gap-2">
              <span className="tabular-nums">{duration(e.minutes)}</span>
              <span className="text-muted-foreground">{e.user_name}</span>
              <span className="truncate text-muted-foreground">{e.note}</span>
              <span className="ms-auto text-xs text-muted-foreground">{e.spent_on}</span>
              {editable && (
                <Button variant="ghost" size="icon-sm" aria-label={tt("card.timeRemove", "Remove entry")} onClick={() => void change(() => v3.deleteTime(ids.ws, ids.board, ids.card, e.id))}>
                  <Trash2Icon aria-hidden="true" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SaveTemplate({ workspaceId, boardId, cardId, title }: { workspaceId: string; boardId: string; cardId: string; title: string }) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(title);
  const [category, setCategory] = useState("General");
  const [shared, setShared] = useState(false);
  if (!open)
    return (
      <Button variant="outline" size="sm" className="justify-self-start" onClick={() => setOpen(true)} data-testid="card-make-template">
        <BookmarkPlusIcon aria-hidden="true" />
        {tt("card.makeTemplate", "Make template")}
      </Button>
    );
  return (
    <form
      className="grid gap-2 rounded-lg border p-3"
      data-testid="card-template-form"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await v3.createTemplate(workspaceId, {
            name,
            category,
            scope: shared ? "workspace" : "personal",
            from_card: { board_id: boardId, card_id: cardId },
          });
          toast.success(tt("card.templateSaved", "Template saved. Find it under Templates."));
          void qc.invalidateQueries({ queryKey: ["templates", workspaceId] });
          setOpen(false);
        } catch (err) {
          toast.error(errorMessage(t, err));
        }
      }}
    >
      <h3 className="text-sm font-semibold">{tt("card.makeTemplate", "Make template")}</h3>
      <label className="grid gap-1 text-xs">
        {tt("templates.name", "Name")}
        <Input value={name} maxLength={100} required onChange={(e) => setName(e.target.value)} data-testid="template-name" />
      </label>
      <label className="grid gap-1 text-xs">
        {tt("templates.category", "Category")}
        <Input value={category} maxLength={40} required onChange={(e) => setCategory(e.target.value)} />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} data-testid="template-shared" />
        {tt("templates.shareWorkspace", "Share with the workspace (otherwise only you see it)")}
      </label>
      <p className="text-xs text-muted-foreground">{tt("templates.keeps", "Keeps the description, labels, priority, custom fields and checklists. Members, dates and attachments can be copied when it is used.")}</p>
      <div className="flex gap-2">
        <Button type="submit" size="sm" data-testid="template-save">
          {tt("templates.create", "Create template")}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          {tt("common.cancel", "Cancel")}
        </Button>
      </div>
    </form>
  );
}
