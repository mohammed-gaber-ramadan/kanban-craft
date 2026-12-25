// Card details additions (v0.3.0): custom fields, location, and the sections of
// turned-on extensions (time and estimate, dependencies, votes, repetition).
// Unused optional sections stay away until chosen under "Add".
import "@/lib/i18n-extra";
import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BanIcon, ExternalLinkIcon, MapPinIcon, MapPinnedIcon, PencilIcon, RepeatIcon, TextCursorInputIcon, ThumbsUpIcon, TimerIcon, Trash2Icon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import { DateField } from "@/components/DateField";
import type { BoardDetail, CustomField, FieldValue } from "@/lib/api";
import { v3, type CardMore as More } from "@/lib/api-v3";
import { readLocation } from "@/lib/map-links";
import { keys } from "@/app/queries";
import { Section } from "@/features/card/CardSections";
import { inFieldOrder, optionColors } from "./fieldFormat";
import { duration, useText } from "./text";
import { browserZone } from "@/lib/dates";

/** Sections that are only shown when used, or when chosen under "Add". */
export type OptionalSection = "location" | "time" | "dependencies" | "repeat";

export function useCardMore(workspaceId: string, boardId: string, cardId: string) {
  return useQuery({ queryKey: [...keys.card(workspaceId, boardId, cardId), "more"], queryFn: () => v3.cardMore(workspaceId, boardId, cardId), staleTime: 10_000 });
}

/** The optional sections this board offers, and whether the card uses them. */
export function optionalSections(more: More | undefined): { id: OptionalSection; used: boolean }[] {
  if (!more) return [];
  const ext = more.extensions;
  const out: { id: OptionalSection; used: boolean }[] = [{ id: "location", used: !!more.location }];
  if (ext["time-tracking"]) out.push({ id: "time", used: !!more.estimate_minutes || more.spent_minutes > 0 || more.time_entries.length > 0 });
  if (ext["dependencies"]) out.push({ id: "dependencies", used: more.blocked_by.length + more.blocking.length > 0 });
  if (ext["repeating-tasks"]) out.push({ id: "repeat", used: !!more.recurrence });
  return out;
}

type Change = (work: () => Promise<unknown>, done?: string) => Promise<boolean>;

interface Props {
  workspaceId: string;
  board: BoardDetail;
  cardId: string;
  more: More | undefined;
  editable: boolean;
  /** Unused sections the person has just chosen to fill in. */
  opened: OptionalSection[];
  /** Leaves a chosen section without filling it in. */
  onDismiss: (section: OptionalSection) => void;
  change: Change;
  onOpenMap: () => void;
}

export function CardMore({ workspaceId, board, cardId, more, editable, opened, onDismiss, change, onOpenMap }: Props) {
  const { tt } = useText();
  const ext = more?.extensions ?? {};
  const fields = inFieldOrder(board.fields);
  const shown = optionalSections(more)
    .filter((x) => x.used || (editable && opened.includes(x.id)))
    .map((x) => x.id);

  return (
    <>
      {fields.length > 0 && (
        <Section id="fields" testId="card-fields" icon={<TextCursorInputIcon />} title={tt("card.fields", "Custom fields")}>
          <div className="grid gap-3 @[30rem]:grid-cols-2">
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
        </Section>
      )}

      {more && shown.includes("location") && (
        <Section id="location" testId="card-location" icon={<MapPinIcon />} title={tt("card.location", "Location")}>
          <LocationBlock
            key={JSON.stringify(more.location)}
            location={more.location}
            editable={editable}
            onSave={(loc) =>
              change(
                () => v3.setLocation(workspaceId, board.id, cardId, loc),
                loc ? tt("card.locationSaved", "Location saved.") : tt("card.locationRemoved", "Location removed."),
              )
            }
            onCancelNew={() => onDismiss("location")}
            onOpenMap={onOpenMap}
          />
        </Section>
      )}

      {more && shown.includes("time") && (
        <Section id="time" testId="card-time" icon={<TimerIcon />} title={tt("card.time", "Time")}>
          <TimeBlock more={more} editable={editable} change={change} ids={{ ws: workspaceId, board: board.id, card: cardId }} />
        </Section>
      )}

      {more && shown.includes("dependencies") && (
        <Section id="dependencies" testId="card-dependencies" icon={<BanIcon />} title={tt("card.deps", "Dependencies")}>
          <p className="text-sm">{tt("card.blockedBy", "Blocked by")}</p>
          {more.blocked_by.length === 0 && <p className="text-xs text-muted-foreground">{tt("card.noBlockers", "Nothing blocks this card.")}</p>}
          <ul className="grid grid-cols-1 gap-1 empty:hidden">
            {more.blocked_by.map((c) => (
              <li key={c.id} className="flex min-w-0 items-center gap-2 text-sm" data-testid="card-blocker">
                <span className={c.due_complete ? "min-w-0 wrap-anywhere text-muted-foreground line-through" : "min-w-0 wrap-anywhere"}>{c.title}</span>
                <span className="text-xs text-muted-foreground">{c.list_title}</span>
                {editable && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="ms-auto pointer-coarse:size-11"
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
            <p className="text-xs wrap-anywhere text-muted-foreground">{tt("card.blocking", "This card blocks: {{cards}}", { cards: more.blocking.map((c) => c.title).join(", ") })}</p>
          )}
        </Section>
      )}

      {more && ext["voting"] && (
        <Section id="votes" testId="card-votes" icon={<ThumbsUpIcon />} title={tt("card.votes", "Votes")}>
          <div className="flex items-center gap-3">
            <Button
              variant={more.voted ? "secondary" : "outline"}
              className="pointer-coarse:h-11"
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
        </Section>
      )}

      {more && shown.includes("repeat") && (
        <Section id="repeat" testId="card-repeat" icon={<RepeatIcon />} title={tt("card.repeat", "Repeat")}>
          <p className="text-xs text-muted-foreground">{tt("card.repeatHelp", "When this card is completed, a new one is created with its dates moved on.")}</p>
          <SelectField
            className="w-44"
            aria-label={tt("card.repeat", "Repeat")}
            disabled={!editable}
            value={more.recurrence?.unit ?? ""}
            onValueChange={(v) =>
              void change(() => v3.setRecurrence(workspaceId, board.id, cardId, v ? { unit: v as "day" | "week" | "month", every: more.recurrence?.every ?? 1, timezone: browserZone() } : null))
            }
            options={[
              { value: "", label: tt("card.repeatNever", "Doesn’t repeat") },
              { value: "day", label: tt("card.repeatDay", "Every day") },
              { value: "week", label: tt("card.repeatWeek", "Every week") },
              { value: "month", label: tt("card.repeatMonth", "Every month") },
            ]}
            data-testid="card-repeat-unit"
          />
        </Section>
      )}
    </>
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
    <label htmlFor={id} className="text-xs font-medium wrap-anywhere text-muted-foreground" dir="auto">
      {field.name}
    </label>
  );
  if (field.kind === "checkbox")
    return (
      <label className="flex items-center gap-2 text-sm pointer-coarse:min-h-11" data-testid="card-field" data-field-name={field.name}>
        <input id={id} type="checkbox" checked={value === true} disabled={!editable} onChange={(e) => void onSave(e.target.checked)} />
        {field.name}
      </label>
    );
  if (field.kind === "dropdown") {
    const opt = field.options.find((o) => o.id === value);
    return (
      <div className="grid min-w-0 gap-1" data-testid="card-field" data-field-name={field.name}>
        {label}
        <SelectField
          id={id}
          size="sm"
          className="pointer-coarse:data-[size=sm]:h-11"
          disabled={!editable}
          value={typeof value === "string" ? value : ""}
          style={opt ? optionColors(opt.color) : undefined}
          onValueChange={(v) => void onSave(v || null)}
          options={[{ value: "", label: tt("card.fieldNone", "—") }, ...field.options.map((o) => ({ value: o.id, label: o.label }))]}
        />
      </div>
    );
  }
  if (field.kind === "date")
    return (
      <div className="grid min-w-0 content-start justify-items-start gap-1" data-testid="card-field" data-field-name={field.name}>
        {label}
        <DateField id={id} label={field.name} value={typeof value === "string" ? value : null} disabled={!editable} onSave={onSave} />
      </div>
    );
  const type = field.kind === "number" ? "number" : field.kind === "link" ? "url" : "text";
  return (
    <div className={field.kind === "long_text" ? "grid min-w-0 gap-1 @[30rem]:col-span-2" : "grid min-w-0 gap-1"} data-testid="card-field" data-field-name={field.name}>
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
          className="pointer-coarse:h-11"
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
  onCancelNew,
  onOpenMap,
}: {
  location: More["location"];
  editable: boolean;
  onSave: (loc: { name: string; lat: number; lng: number } | null) => Promise<boolean>;
  /** Leaves the form of a card that has no location yet. */
  onCancelNew: () => void;
  /** Shows the board's own Map view. */
  onOpenMap: () => void;
}) {
  const { t, tt } = useText();
  const [editing, setEditing] = useState(!location);
  const [name, setName] = useState(location?.name ?? "");
  const saved = location ? pair(location) : "";
  const [coords, setCoords] = useState(saved);
  const ids = useId();
  // Unchanged text stands for the saved spot itself, which may be more precise than shown.
  const input = location && coords === saved ? { at: { lat: location.lat, lng: location.lng } } : readLocation(coords);
  const parsed = input && "at" in input ? input.at : null;
  const problem = input && "problem" in input ? input.problem : null;

  if (location && !(editing && editable))
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border p-2.5" data-testid="card-location-box">
        <MapPinIcon className="size-5 shrink-0 text-primary" aria-hidden="true" />
        <p className="min-w-0 flex-1 basis-40 text-sm font-medium wrap-anywhere" dir="auto">
          {location.name || pair(location)}
          {location.name && (
            <span className="block text-xs font-normal text-muted-foreground tabular-nums" dir="ltr">
              {pair(location)}
            </span>
          )}
        </p>
        <div className="flex gap-1">
          {editable && (
            <Button variant="ghost" size="sm" className="h-8 text-primary pointer-coarse:h-11" onClick={() => setEditing(true)} data-testid="card-location-edit">
              <PencilIcon aria-hidden="true" />
              {tt("card.locationEdit", "Edit")}
              <span className="sr-only">{tt("card.location", "Location")}</span>
            </Button>
          )}
          <Button variant="ghost" size="sm" className="h-8 text-primary pointer-coarse:h-11" onClick={onOpenMap} data-testid="card-location-map">
            <MapPinnedIcon aria-hidden="true" />
            {tt("card.locationMap", "Open map")}
          </Button>
        </div>
      </div>
    );
  if (!editable) return null;
  return (
    <form
      className="grid gap-2 @[30rem]:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (parsed && (await onSave({ name: name.trim(), ...parsed }))) setEditing(false);
      }}
    >
      <Input
        aria-label={tt("card.locationName", "Place or address")}
        placeholder={tt("card.locationName", "Place or address")}
        value={name}
        maxLength={200}
        className="pointer-coarse:h-11"
        onChange={(e) => setName(e.target.value)}
        data-testid="card-location-name"
      />
      <Input
        aria-label={tt("card.coordinates", "Google Maps link or coordinates (latitude, longitude)")}
        placeholder={tt("card.coordinatesHint", "Google Maps link or 52.52, 13.405")}
        value={coords}
        className="pointer-coarse:h-11"
        onChange={(e) => setCoords(e.target.value)}
        aria-invalid={problem !== null}
        aria-describedby={`${ids}-review ${ids}-help`}
        data-testid="card-location-coords"
      />
      <div id={`${ids}-review`} role="status" className="empty:hidden @[30rem]:col-span-2" data-testid="card-location-review">
        {parsed && coords !== saved && (
          <p className="text-sm">{tt("card.locationReview", "Location to set: {{at}}. Check it, then choose “Set location”.", { at: pair(parsed) })}</p>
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
      <div className="flex flex-wrap gap-1 @[30rem]:col-span-2">
        <Button type="submit" size="sm" className="pointer-coarse:h-11" disabled={!parsed} data-testid="card-location-save">
          {tt("card.locationSet", "Set location")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="pointer-coarse:h-11"
          onClick={() => {
            setName(location?.name ?? "");
            setCoords(saved);
            if (location) setEditing(false);
            else onCancelNew();
          }}
        >
          {t("card.cancel")}
        </Button>
        {location && (
          <Button type="button" size="sm" variant="ghost" className="ms-auto text-destructive pointer-coarse:h-11" onClick={() => void onSave(null)} data-testid="card-location-clear">
            {tt("card.locationClear", "Clear")}
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 @[30rem]:col-span-2">
        {/* Always the plain start page: no place name, card text or referring address goes along. */}
        <a
          href="https://www.google.com/maps"
          target="_blank"
          rel="noopener noreferrer"
          referrerPolicy="no-referrer"
          className={buttonVariants({ variant: "outline", size: "sm", className: "pointer-coarse:h-11" })}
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
  );
}

function TimeBlock({ more, editable, change, ids }: { more: More; editable: boolean; change: Change; ids: { ws: string; board: string; card: string } }) {
  const { tt } = useText();
  const [estimate, setEstimate] = useState(more.estimate_minutes ? String(more.estimate_minutes / 60) : "");
  const [minutes, setMinutes] = useState("");
  const [note, setNote] = useState("");
  const over = !!more.estimate_minutes && more.spent_minutes > more.estimate_minutes;
  return (
    <>
      <p className={over ? "text-sm font-medium text-destructive" : "text-sm"} data-testid="card-time-summary">
        {more.estimate_minutes
          ? tt("card.timeSummary", "{{spent}} spent of {{estimate}} estimated", { spent: duration(more.spent_minutes), estimate: duration(more.estimate_minutes) })
          : tt("card.timeSpent", "{{spent}} spent", { spent: duration(more.spent_minutes) })}
      </p>
      {editable && (
        <div className="grid gap-2 @[34rem]:grid-cols-2">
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
            <label className="grid w-20 gap-1 text-xs">
              {tt("card.minutes", "Minutes")}
              <Input type="number" min="1" value={minutes} onChange={(e) => setMinutes(e.target.value)} data-testid="card-time-minutes" />
            </label>
            <label className="grid min-w-0 flex-1 gap-1 text-xs">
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
        <ul className="grid grid-cols-1 gap-1 text-sm" data-testid="card-time-entries">
          {more.time_entries.slice(0, 20).map((e) => (
            <li key={e.id} className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 tabular-nums">{duration(e.minutes)}</span>
              <span className="truncate text-muted-foreground">{e.user_name}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{e.note}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{e.spent_on}</span>
              {editable && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="pointer-coarse:size-11"
                  aria-label={tt("card.timeRemove", "Remove entry")}
                  onClick={() => void change(() => v3.deleteTime(ids.ws, ids.board, ids.card, e.id))}
                >
                  <Trash2Icon aria-hidden="true" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
