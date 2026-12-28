// The card's properties, each changed where it is shown: list, priority,
// members, start date, end date and labels. One row on a wide panel (the dates
// get a column wide enough for a date with its time), three columns on a
// tablet and stacked date controls on the narrowest phones.
import "@/lib/i18n-extra";
import { useId, useState, type ReactNode } from "react";
import { CalendarIcon, CircleAlertIcon, CircleCheckIcon, ClockAlertIcon, KanbanIcon, PlusIcon, TagIcon, UsersIcon } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";
import type { CardDates, CardExtras, Label, List, Person } from "@/lib/api";
import { dueState } from "@/lib/dates";
import { showDay, startDay } from "@/lib/calendar";
import { formatLocale } from "@/lib/dates";
import { formatDateTime } from "@/lib/i18n";
import { PRIORITY_KEY, PRIORITY_LEVELS, PriorityIcon, priorityOf } from "@/lib/priority";
import { cn } from "@/lib/utils";
import { useText } from "@/features/v3/text";
import { DatePopover, LabelChip, LabelsPopover, MembersPopover } from "./CardPopovers";
import { OverflowList } from "./OverflowList";

const DUE_STYLE = {
  complete: "border-moss/40 bg-moss/15 text-emerald-900 hover:bg-moss/25 dark:text-emerald-200",
  overdue: "border-red-300 bg-red-100 text-red-800 hover:bg-red-200 hover:text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-200",
  soon: "border-amber/50 bg-amber/20 hover:bg-amber/30",
  later: "",
} as const;
const DUE_ICON = { complete: CircleCheckIcon, overdue: CircleAlertIcon, soon: ClockAlertIcon, later: CalendarIcon } as const;

/** Icon and caption, then the control: beside it on a phone, under it elsewhere. */
function Property({ icon, title, wide, children, testId, className }: { icon: ReactNode; title: string; wide?: boolean; children: ReactNode; testId: string; className?: string }) {
  const id = useId();
  return (
    <div
      role="group"
      aria-labelledby={id}
      data-testid={testId}
      className={cn(
        "grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] gap-x-3 border-b py-2.5 last:border-b-0",
        wide
          ? "items-start @[44rem]:col-span-3 @[60rem]:col-span-5 @[60rem]:border-t @[60rem]:pt-4"
          : "items-center @[44rem]:grid-cols-1 @[44rem]:content-start @[44rem]:gap-y-1.5 @[60rem]:border-e @[60rem]:border-b-0 @[60rem]:pe-4 @[60rem]:nth-5:border-e-0 @[60rem]:nth-5:pe-0",
        className,
      )}
    >
      <span id={id} className={cn("flex min-w-0 items-center gap-2 text-sm font-medium text-muted-foreground [&_svg]:size-4 [&_svg]:shrink-0", wide && "min-h-8")}>
        {icon}
        {title}
      </span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

const ADD = "h-8 rounded-full px-2 text-muted-foreground pointer-coarse:h-11 pointer-coarse:min-w-11";
const DATE_PROPERTY = "@max-[24rem]:grid-cols-1 @max-[24rem]:gap-y-1.5";

interface Props {
  extras: CardExtras;
  people: Person[];
  lists: List[];
  listId: string;
  listTitle: string;
  priority: number | undefined;
  editable: boolean;
  /** Calendars start the week on Sunday. */
  sunday: boolean;
  onList: (id: string) => Promise<unknown>;
  onPriority: (level: number) => void;
  onMember: (p: Person, on: boolean) => void;
  onDates: (d: CardDates) => Promise<boolean>;
  onLabel: (l: Label, on: boolean) => void;
  onLabelSave: (id: string | null, name: string, color: string) => Promise<boolean>;
  onLabelDelete: (id: string) => Promise<boolean>;
}

export function CardProperties(props: Props) {
  const { extras, people, lists, listId, listTitle, priority, editable } = props;
  const { t, tt, i18n } = useText();
  const [membersOpen, setMembersOpen] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const level = priorityOf(priority);
  const { dates, assignees, labels } = extras;
  const none = <span className="text-sm text-muted-foreground">{tt("card.none", "None")}</span>;

  function date(which: "start" | "due") {
    const at = which === "start" ? dates.start_at : dates.due_at;
    const state = which === "due" ? dueState(dates.due_at, dates.due_complete) : null;
    const Icon = state ? DUE_ICON[state] : CalendarIcon;
    const style = state ? DUE_STYLE[state] : "";
    const value = at ? (
      <>
        <Icon aria-hidden="true" />
        {/* Move the status to its own line before wrapping a date that cannot fit. */}
        <span className="flex min-w-0 flex-wrap gap-x-1 text-start">
          <span className="min-w-0 max-w-full wrap-anywhere">{which === "start" && !dates.start_has_time ? showDay(startDay(at), formatLocale(i18n.language)!) : formatDateTime(at)}</span>
          {state && state !== "later" && <span className="min-w-0 max-w-full font-semibold wrap-anywhere">· {t(`due.${state}`)}</span>}
        </span>
      </>
    ) : null;
    const box = "h-auto min-h-9 max-w-full shrink py-1 font-normal whitespace-normal pointer-coarse:min-h-11 @[44rem]:@max-[52rem]:px-1.5";
    if (!editable)
      return at ? (
        <span className={cn("inline-flex items-center gap-1.5 rounded-lg border px-2.5 text-sm [&_svg]:size-4 [&_svg]:shrink-0", box, style)} data-testid={`card-${which}`}>
          {value}
        </span>
      ) : (
        none
      );
    return (
      <DatePopover
        which={which}
        dates={dates}
        sunday={props.sunday}
        onSave={props.onDates}
        trigger={
          <Button variant="outline" className={cn(box, style, !at && "text-muted-foreground")} data-testid={`card-${which}`}>
            {value ?? (
              <>
                <CalendarIcon aria-hidden="true" />
                {tt("card.setDate", "Set date")}
              </>
            )}
          </Button>
        }
      />
    );
  }

  const memberEdit = editable && (
    <MembersPopover
      open={membersOpen}
      onOpenChange={setMembersOpen}
      people={people}
      assigned={new Set(assignees.map((p) => p.id))}
      onToggle={props.onMember}
      trigger={
        <Button variant="outline" className={cn(ADD, "border-dashed", assignees.length > 0 && "w-8 px-0 pointer-coarse:w-11")} aria-label={t("cardx.addMember")} data-testid="members-edit">
          <PlusIcon aria-hidden="true" />
          {assignees.length === 0 && tt("card.assign", "Assign")}
        </Button>
      }
    />
  );
  const labelEdit = editable && (
    <LabelsPopover
      open={labelsOpen}
      onOpenChange={setLabelsOpen}
      labels={extras.board_labels}
      selected={new Set(labels.map((l) => l.id))}
      onToggle={props.onLabel}
      onSave={props.onLabelSave}
      onDelete={props.onLabelDelete}
      trigger={
        <Button variant="outline" className={cn(ADD, "border-dashed", labels.length > 0 && "w-8 px-0 pointer-coarse:w-11")} aria-label={t("cardx.addLabel")} data-testid="labels-edit">
          <PlusIcon aria-hidden="true" />
          {labels.length === 0 && t("cardx.addLabel")}
        </Button>
      }
    />
  );
  // Touch: a little more to hit than what is drawn.
  const value = "relative block max-w-full rounded-full text-start pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover";

  return (
    <div className="@container min-w-0">
      <div
        className="grid grid-cols-1 gap-x-4 @[44rem]:grid-cols-3 @[60rem]:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,0.9fr)_minmax(16rem,1.5fr)_minmax(20rem,1.8fr)]"
        data-testid="card-properties"
      >
        <Property icon={<KanbanIcon aria-hidden="true" />} title={tt("card.list", "List")} testId="card-list">
          {editable ? (
            <SelectField
              className="pointer-coarse:data-[size=default]:h-11"
              aria-label={tt("card.list", "List")}
              value={listId}
              placeholder={listTitle}
              readOnly={moving}
              onValueChange={async (id) => {
                if (id === listId) return;
                setMoving(true);
                try {
                  await props.onList(id);
                } finally {
                  setMoving(false);
                }
              }}
              options={lists.map((l) => ({ value: l.id, label: l.title }))}
              data-testid="card-list-select"
            />
          ) : (
            <span className="text-sm wrap-anywhere" dir="auto">
              {listTitle}
            </span>
          )}
        </Property>

        <Property icon={<PriorityIcon priority={level} />} title={t("priority.label")} testId="card-priority">
          {editable ? (
            <SelectField
              className="pointer-coarse:data-[size=default]:h-11"
              aria-label={t("priority.label")}
              value={String(level)}
              onValueChange={(v) => props.onPriority(Number(v))}
              options={PRIORITY_LEVELS.map((p) => ({ value: String(p), label: t(`priority.${PRIORITY_KEY[p]}`) }))}
              data-testid="card-priority-select"
            />
          ) : (
            <span className="text-sm">{t(`priority.${PRIORITY_KEY[level]}`)}</span>
          )}
        </Property>

        <Property icon={<UsersIcon aria-hidden="true" />} title={t("cardx.members")} testId="card-members">
          {assignees.length === 0 ? (
            memberEdit || none
          ) : (
            <OverflowList
              items={assignees}
              id={(p) => p.id}
              itemProps={(p) => ({ title: p.display_name, "data-email": p.email })}
              sizeKey={assignees.map((p) => p.id).join()}
              rows={1}
              gap={-6}
              moreWidth={54}
              brief
              label={t("cardx.members")}
              className="[&>li:not([data-item])]:ps-2.5 [&>li+li]:-ms-1.5"
              end={memberEdit || undefined}
              testId="card-assignees"
              render={(p) =>
                editable ? (
                  <button type="button" className={value} onClick={() => setMembersOpen(true)}>
                    <Avatar name={p.display_name} avatar={p.avatar} className="size-8 ring-2 ring-popover pointer-coarse:size-9" />
                    <span className="sr-only">{tt("card.changeMember", "{{name}}: change members", { name: p.display_name })}</span>
                  </button>
                ) : (
                  <>
                    <Avatar name={p.display_name} avatar={p.avatar} className="size-8 ring-2 ring-popover" />
                    <span className="sr-only">{p.display_name}</span>
                  </>
                )
              }
            />
          )}
        </Property>

        <Property icon={<CalendarIcon aria-hidden="true" />} title={t("dates.start")} testId="card-start-property" className={DATE_PROPERTY}>
          {date("start")}
        </Property>
        <Property icon={<CalendarIcon aria-hidden="true" />} title={tt("card.endDate", "End date")} testId="card-due-property" className={DATE_PROPERTY}>
          {date("due")}
        </Property>

        <Property wide icon={<TagIcon aria-hidden="true" />} title={t("cardx.labels")} testId="card-labels-property">
          {labels.length === 0 ? (
            labelEdit || none
          ) : (
            <OverflowList
              items={labels}
              id={(l) => l.id}
              sizeKey={labels.map((l) => `${l.id}:${l.name}`).join()}
              rows={2}
              gap={8}
              moreWidth={84}
              label={t("cardx.labels")}
              className="gap-2"
              end={labelEdit || undefined}
              testId="card-labels"
              render={(l) =>
                editable ? (
                  <button type="button" className={cn(value, "rounded-md")} onClick={() => setLabelsOpen(true)}>
                    <LabelChip label={l} />
                    <span className="sr-only">{tt("card.changeLabels", "(change labels)")}</span>
                  </button>
                ) : (
                  <LabelChip label={l} />
                )
              }
            />
          )}
        </Property>
      </div>
    </div>
  );
}
