// Choosing what Crafty looks at: everything, or some workspaces and boards, all
// work or only one's own, and which cards. It applies when confirmed, as it
// starts a new conversation. Only the page knows the choice; it isn't stored.
import { useId, useMemo, useState } from "react";
import { LockIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import { Tick } from "@/features/account/parts";
import { WorkspaceMark } from "@/features/home/WorkspaceMark";
import { dueChoices, priorityText } from "@/features/home/words";
import { useText } from "@/features/v3/text";
import { EVERYTHING, type Place, type Scope } from "@/lib/api-ai";
import { backgroundOf } from "@/lib/backgrounds";
import { PRIORITY_LEVELS } from "@/lib/priority";
import { Back } from "./Options";

const order = (s: Scope) => JSON.stringify([[...s.workspaces].sort(), [...s.boards].sort(), s.mine, s.due, s.priority, s.blocked]);
export const sameScope = (a: Scope, b: Scope) => order(a) === order(b);

interface Props {
  scope: Scope;
  places: Place[];
  /** Organization Claude answers: some workspaces may not be open to it. */
  organization: boolean;
  /** A conversation would end. */
  talking: boolean;
  onChoose: (s: Scope) => void;
  onBack: () => void;
}

export function ScopePicker({ scope: before, places, organization, talking, onChoose, onBack }: Props) {
  const { tt } = useText();
  const id = useId();
  const [scope, setScope] = useState(before);
  const [find, setFind] = useState("");
  const { workspaces: ws, boards } = scope;
  const set = (x: Partial<Scope>) => setScope((s) => ({ ...s, ...x }));
  const needle = find.trim().toLocaleLowerCase();
  const shown = useMemo(
    () =>
      places.flatMap((p) => {
        const whole = p.name.toLocaleLowerCase().includes(needle);
        const some = whole ? p.boards : p.boards.filter((b) => b.title.toLocaleLowerCase().includes(needle));
        return whole || some.length ? [{ ...p, shown: some }] : [];
      }),
    [places, needle],
  );

  const workspace = (p: Place, on: boolean) =>
    set({ workspaces: on ? [...ws, p.id] : ws.filter((x) => x !== p.id), boards: boards.filter((x) => !p.boards.some((b) => b.id === x)) });
  const board = (p: Place, b: string, on: boolean) => {
    // Without one of its boards it isn't the whole workspace any more.
    if (ws.includes(p.id)) set({ workspaces: ws.filter((x) => x !== p.id), boards: [...boards, ...p.boards.map((x) => x.id).filter((x) => x !== b)] });
    else set({ boards: on ? [...boards, b] : boards.filter((x) => x !== b) });
  };
  const chosen = places.flatMap((p) => [
    ...(ws.includes(p.id) ? [{ id: p.id, name: p.name, drop: () => workspace(p, false) }] : []),
    ...p.boards.filter((b) => boards.includes(b.id)).map((b) => ({ id: b.id, name: b.title, drop: () => board(p, b.id, false) })),
  ]);
  const changed = !sameScope(scope, before);

  return (
    <form
      className="grid min-w-0 gap-5 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        // What isn't there any more isn't chosen either.
        const there = new Set(places.flatMap((p) => [p.id, ...p.boards.map((b) => b.id)]));
        onChoose({ ...scope, workspaces: ws.filter((x) => there.has(x)), boards: boards.filter((x) => there.has(x)) });
      }}
      data-testid="scope-picker"
    >
      <Back title={tt("scope.title", "What is this about?")} onBack={onBack} testId="scope-back" />
      <fieldset className="grid gap-1.5">
        <legend className="mb-1.5 font-medium">{tt("scope.whose", "Whose work")}</legend>
        {[false, true].map((mine) => (
          <label key={String(mine)} className="flex cursor-pointer items-center gap-2 rounded-xl border p-2.5 has-checked:border-[#7c3aed] has-checked:bg-[#7c3aed]/5 pointer-coarse:min-h-11">
            <input type="radio" name={`${id}-mine`} className="size-4 shrink-0 accent-primary" checked={scope.mine === mine} onChange={() => set({ mine })} data-testid={mine ? "scope-mine" : "scope-all"} />
            {mine ? tt("scope.onlyMine", "Only what is assigned to me") : tt("scope.all", "Everybody’s work")}
          </label>
        ))}
      </fieldset>

      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-1.5 font-medium">{tt("scope.where", "Workspaces and boards")}</legend>
        <p className="text-muted-foreground" role="status" data-testid="scope-chosen">
          {chosen.length === 0 ? tt("scope.noneChosen", "Nothing chosen: everything you can open.") : tt("scope.someChosen", "{{count}} chosen", { count: chosen.length })}
        </p>
        {chosen.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label={tt("scope.chosen", "Chosen")}>
            {chosen.map((c) => (
              <li key={c.id} className="flex max-w-full items-center rounded-full border bg-card ps-3">
                <span className="truncate text-xs font-medium" dir="auto">
                  {c.name}
                </span>
                <Button type="button" variant="ghost" size="icon" className="size-7 rounded-full pointer-coarse:size-11" aria-label={tt("scope.drop", "Remove {{name}}", { name: c.name })} onClick={c.drop}>
                  <XIcon aria-hidden="true" />
                </Button>
              </li>
            ))}
            <li>
              <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={() => set({ workspaces: [], boards: [] })} data-testid="scope-clear">
                {tt("scope.clear", "Clear")}
              </Button>
            </li>
          </ul>
        )}
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            type="search"
            className="h-9 ps-8 pointer-coarse:h-11"
            value={find}
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
            placeholder={tt("scope.find", "Find a workspace or board")}
            aria-label={tt("scope.find", "Find a workspace or board")}
            data-testid="scope-find"
          />
        </div>
        <ul className="grid gap-2" data-testid="scope-list">
          {shown.map((p) => {
            const whole = ws.includes(p.id);
            const closed = organization && !p.organization;
            return (
              <li key={p.id} className="grid min-w-0 gap-0.5 rounded-xl border bg-card p-1.5">
                <Choice checked={whole} onChange={(on) => workspace(p, on)} testId="scope-workspace">
                  <WorkspaceMark place={p} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium" dir="auto">
                      {p.name}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {tt("scope.boardCount", "{{count}} boards", { one: "{{count}} board", count: p.boards.length })}
                      {p.archived && ` · ${tt("scope.archived", "Archived")}`}
                      {closed && ` · ${tt("scope.closed", "Organization Claude isn’t allowed here")}`}
                    </span>
                  </span>
                </Choice>
                {p.shown.length > 0 && (
                  <ul className="grid ps-6">
                    {p.shown.map((b) => (
                      <li key={b.id}>
                        <Choice checked={whole || boards.includes(b.id)} onChange={(on) => board(p, b.id, on)} testId="scope-board">
                          <span className="size-5 shrink-0 rounded" style={{ background: backgroundOf(b.background).swatch }} aria-hidden="true" />
                          <span className="min-w-0 flex-1 truncate" dir="auto">
                            {b.title}
                          </span>
                          {b.private && (
                            <>
                              <LockIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                              <span className="sr-only">{tt("scope.private", "Private board")}</span>
                            </>
                          )}
                        </Choice>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
        {shown.length === 0 && <p className="text-muted-foreground">{tt("scope.notFound", "No workspace or board of yours is called that.")}</p>}
      </fieldset>

      <fieldset className="grid gap-2">
        <legend className="mb-1.5 font-medium">{tt("scope.which", "Which cards")}</legend>
        <div className="grid gap-2 @sm:grid-cols-2">
          <SelectField
            className="w-full pointer-coarse:h-11"
            aria-label={tt("scope.due", "Due date")}
            value={scope.due ?? ""}
            onValueChange={(v) => set({ due: (v || null) as Scope["due"] })}
            options={[{ value: "", label: tt("scope.anyDate", "Any due date") }, ...dueChoices(tt)]}
            data-testid="scope-due"
          />
          <SelectField
            className="w-full pointer-coarse:h-11"
            aria-label={tt("scope.priority", "Priority")}
            value={scope.priority === null ? "" : String(scope.priority)}
            onValueChange={(v) => set({ priority: v === "" ? null : Number(v) })}
            options={[{ value: "", label: tt("scope.anyPriority", "Any priority") }, ...PRIORITY_LEVELS.map((p) => ({ value: String(p), label: priorityText(tt, p) }))]}
            data-testid="scope-priority"
          />
        </div>
        <Tick checked={scope.blocked} onChange={(blocked) => set({ blocked })} testId="scope-blocked">
          {tt("scope.onlyBlocked", "Only blocked cards")}
        </Tick>
      </fieldset>

      <div className="sticky -bottom-4 -mx-4 -mb-4 grid gap-2 border-t bg-background p-4">
        {talking && changed && (
          <p className="text-muted-foreground" data-testid="scope-anew">
            {tt("scope.anew", "This starts a new conversation. What was said about the old choice doesn’t go along.")}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="pointer-coarse:h-11" data-testid="scope-apply">
            {tt("scope.apply", "Use this")}
          </Button>
          {!sameScope(scope, EVERYTHING) && (
            <Button type="button" variant="ghost" className="pointer-coarse:h-11" onClick={() => setScope(EVERYTHING)} data-testid="scope-reset">
              {tt("scope.reset", "Everything I can open")}
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}

function Choice({ checked, onChange, children, testId }: { checked: boolean; onChange: (on: boolean) => void; children: React.ReactNode; testId: string }) {
  return (
    <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-muted/60 has-focus-visible:ring-2 has-focus-visible:ring-ring pointer-coarse:min-h-11">
      <input type="checkbox" className="size-4 shrink-0 accent-primary outline-none" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      {children}
    </label>
  );
}
