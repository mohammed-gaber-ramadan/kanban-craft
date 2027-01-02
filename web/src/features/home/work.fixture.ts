// A small made-up overview for the unit tests of what is written from it.
import type { Overview, OverviewCard, Project, WorkFacts } from "@/lib/api-ai";

const facts = {
  workspaces: 2,
  boards: 2,
  open: 20,
  done: 4,
  overdue: 2,
  due_today: 1,
  due_next_7_days: 1,
  no_due_date: 3,
  blocked: 1,
  unassigned: 1,
  urgent_or_high_unassigned: 1,
  over_estimate: 0,
  without_estimate: 5,
  now: "2027-01-06 09:00",
  yesterday: "2027-01-05",
  week_start: "2027-01-04",
  week_ahead: "2027-01-13",
  mine: { checklist_items: 1 },
  completed: { today: 0, yesterday: 1, this_week: 2, last_7_days: 2, mine_today: 0, mine_yesterday: 1, mine_this_week: 1 },
  health: { needs_attention: 1, watch: 0, on_track: 1, no_open_work: 0 },
} as unknown as WorkFacts;

const project = (p: Partial<Project> & Pick<Project, "id" | "title">): Project => ({
  workspace_id: "w1",
  open: 10,
  done: 2,
  overdue: 0,
  due_today: 0,
  due_week: 0,
  blocked: 0,
  unassigned: 0,
  no_due: 0,
  estimated: 0,
  logged: 0,
  without_estimate: 0,
  quiet: 1,
  health: { state: "on_track", reasons: [] },
  ...p,
});

export const aCard = (c: Partial<OverviewCard> & Pick<OverviewCard, "id" | "title">): OverviewCard => ({
  workspace_id: "w1",
  board_id: "web",
  list: "Doing",
  priority: 0,
  done: false,
  due: null,
  due_in: null,
  overdue: false,
  mine: true,
  people: 1,
  blocked: false,
  conflict: false,
  estimate: null,
  logged: 0,
  waits_for: [],
  ...c,
});

export const anOverview = (o: Partial<Overview> = {}): Overview => ({
  user_id: "me",
  facts,
  places: [
    { id: "w1", name: "Product Development", archived: false, organization: true, boards: [{ id: "web", title: "Website Redesign", background: "slate", private: false }] },
    { id: "w2", name: "Marketing", archived: false, organization: false, boards: [{ id: "camp", title: "Marketing Campaign", background: "slate", private: true }] },
  ] as unknown as Overview["places"],
  missing: 0,
  projects: [
    project({
      id: "web",
      title: "Website Redesign",
      overdue: 2,
      health: {
        state: "needs_attention",
        reasons: [
          { code: "overdue_important", count: 1 },
          { code: "overdue", count: 2 },
        ],
      },
    }),
    project({ id: "camp", title: "Marketing Campaign", workspace_id: "w2" }),
  ],
  cards: [
    aCard({ id: "late", title: "Publish", due: "2027-01-04 17:00", due_in: -2, overdue: true, priority: 4 }),
    aCard({ id: "wait", title: "Translate", blocked: true, waits_for: ["Publish"], due: "2027-01-06 17:00", due_in: 0 }),
    aCard({ id: "free", title: "Fix the form", priority: 3, people: 0, mine: false }),
    aCard({ id: "soon", title: "Book the stand", board_id: "camp", workspace_id: "w2", due: "2027-01-08 10:30", due_in: 2 }),
  ],
  left_out: 16,
  over_estimate: [],
  items: [{ id: "i", workspace_id: "w1", board_id: "web", text: "Check the links", card_id: "late", card: "Publish", due: null, due_in: null, overdue: false }],
  completed: [
    { id: "d1", workspace_id: "w1", board_id: "web", title: "Draw the logo", at: "2027-01-05 11:00", days_ago: 1, this_week: true, mine: true, by: "Mona" },
    { id: "d2", workspace_id: "w1", board_id: "web", title: "Order chairs", at: "2027-01-05 12:00", days_ago: 1, this_week: true, mine: false, by: "Ben" },
  ],
  completed_items: [],
  holding: [{ id: "late", workspace_id: "w1", board_id: "web", title: "Publish", overdue: true, due: "2027-01-04 17:00", due_in: -2, mine: true, waiting: 1 }],
  changes: [],
  people: [{ id: "me", name: "Mona", open: 3, shared: 1, overdue: 1, due_week: 2, blocked: 1, items: 1, estimated: 120, without_estimate: 2, logged: 30 }],
  ...o,
});
