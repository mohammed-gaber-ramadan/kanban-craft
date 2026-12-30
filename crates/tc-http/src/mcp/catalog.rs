//! The tools AI clients see: names, descriptions, argument schemas and the
//! right (scope) each one needs. The schemas are also what arguments are checked
//! against (`schema.rs`). `docs/guides/mcp-tools.md` lists the same tools; a test
//! keeps the two together.

use serde_json::{json, Map, Value};
use std::sync::OnceLock;
use tc_core::validation::{LABEL_COLORS, REMINDER_MINUTES};
use tc_store::agents::TokenIdentity;

use super::tools::{
    comparisons, due_states, filter_names, ACTIONS, BOARD_PARTS, CARD_PARTS, CONDITIONS, EVENTS,
};

/// Cards in one bulk call.
pub const MAX_CARDS: usize = 50;
/// Checklist items in one call.
pub const MAX_ITEMS: usize = 100;
/// Bytes of a file attached through a tool.
pub const MAX_FILE: usize = 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Changes nothing.
    Read,
    /// Creates something: repeating the call would create it again (unless it
    /// carries an idempotency key).
    Create,
    /// Sets things to given values; repeating the call changes nothing more.
    Set,
    /// Removes something for good.
    Delete,
}

pub struct Tool {
    pub name: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    pub scope: &'static str,
    pub kind: Kind,
    /// Works on several things, remembered one by one for repeats.
    pub bulk: bool,
    pub input: Value,
}

/// The tools a token may use, as `tools/list` returns them.
pub fn listed(identity: &TokenIdentity) -> Vec<Value> {
    tools()
        .iter()
        // ChatGPT is shown everything, with the right each tool needs: it can
        // then ask the person to connect again with more.
        .filter(|t| identity.oauth || identity.allows(t.scope))
        .map(|t| {
            let mut tool = json!({
                "name": t.name,
                "title": t.title,
                "description": t.description,
                "inputSchema": t.input,
                "annotations": {
                    "title": t.title,
                    "readOnlyHint": t.kind == Kind::Read,
                    "destructiveHint": t.kind == Kind::Delete,
                    "idempotentHint": matches!(t.kind, Kind::Read | Kind::Set),
                    "openWorldHint": false,
                },
            });
            if identity.oauth {
                tool["_meta"] =
                    json!({ "securitySchemes": [{ "type": "oauth2", "scopes": [t.scope] }] });
            }
            tool
        })
        .collect()
}

// ------------------------------------------------------------ schema pieces

fn text(description: &str, max: usize) -> Value {
    json!({ "type": "string", "description": description, "minLength": 1, "maxLength": max })
}

/// Text that may be empty (which clears it).
fn long(description: &str, max: usize) -> Value {
    json!({ "type": "string", "description": description, "maxLength": max })
}

fn flag(description: &str) -> Value {
    json!({ "type": "boolean", "description": description })
}

fn choice(description: &str, options: &[&str]) -> Value {
    json!({ "type": "string", "description": description, "enum": options })
}

fn number(description: &str, min: i64, max: i64) -> Value {
    json!({ "type": "integer", "description": description, "minimum": min, "maximum": max })
}

fn many(description: &str, items: Value, max: usize) -> Value {
    json!({ "type": "array", "description": description, "items": items, "minItems": 1, "maxItems": max })
}

fn object(required: &[&str], props: Vec<(&str, Value)>) -> Value {
    let props: Map<String, Value> = props.into_iter().map(|(k, v)| (k.into(), v)).collect();
    let mut s = json!({ "type": "object", "properties": props, "additionalProperties": false });
    if !required.is_empty() {
        s["required"] = json!(required);
    }
    s
}

fn workspace() -> (&'static str, Value) {
    (
        "workspace",
        text("The workspace: its id, exact name or web address. Only needed when several workspaces could be meant.", 300),
    )
}

fn board() -> (&'static str, Value) {
    (
        "board",
        text("The board: its id, exact name or web address.", 300),
    )
}

fn card() -> (&'static str, Value) {
    (
        "card",
        text(
            "The card: its id, its web address, or its exact title together with `board`.",
            600,
        ),
    )
}

/// `board`, where it only serves to find a card by title.
fn board_of_card() -> (&'static str, Value) {
    (
        "board",
        text(
            "The card's board (id, exact name or web address). Only needed when `card` is a title.",
            300,
        ),
    )
}

fn timezone() -> (&'static str, Value) {
    (
        "timezone",
        text("IANA time zone of local times in this call, e.g. Africa/Cairo. Not needed when every time has an offset.", 60),
    )
}

fn moment(what: &str) -> Value {
    text(
        &format!("{what}: an exact time with offset (2027-01-15T17:00:00+02:00 or …Z), or a local time (2027-01-15T17:00) with `timezone`. A date alone isn't enough."),
        40,
    )
}

fn key() -> (&'static str, Value) {
    (
        "idempotency_key",
        text("Any text unique to this request, e.g. a UUID. Sending the same call with the same key again (within 7 days) returns the first result instead of creating things twice.", 200),
    )
}

fn confirm(what: &str) -> (&'static str, Value) {
    (
        "confirm",
        flag(&format!("Must be true: {what} Ask the person first.")),
    )
}

/// For what a person approves themselves, on a page of Kanban Craft.
fn approval() -> (&'static str, Value) {
    (
        "approval_id",
        text("Leave it out first: the answer then has an `approval_url` where the person approves this themselves. Afterwards send the very same call again with the `approval_id` from that answer.", 36),
    )
}

/// The orders filter_cards knows: the website's, and one by a custom field.
fn sort_names() -> Vec<&'static str> {
    let mut all = crate::board_filter::SORTS.to_vec();
    all.push("custom_field");
    all
}

fn list_of_board(what: &str) -> Value {
    text(&format!("{what}: id or exact title."), 200)
}

fn include(all: &[&str], what: &str) -> (&'static str, Value) {
    (
        "include",
        many(what, json!({ "type": "string", "enum": all }), all.len()),
    )
}

fn leave_out(all: &[&str]) -> (&'static str, Value) {
    (
        "leave_out",
        many(
            "Parts that would normally come along but shouldn't.",
            json!({ "type": "string", "enum": all }),
            all.len(),
        ),
    )
}

/// Which cards of a board: the website's filters.
fn conditions() -> Value {
    let [due, relations, compare] = filter_names();
    let mut c = object(
        &[],
        vec![
            ("text", text("Words in the title or description.", 100)),
            ("members", many("Assigned to any of these people.", member("A person"), 20)),
            ("unassigned", flag("true: cards nobody is assigned to.")),
            ("assigned_to_me", flag("true: cards assigned to whoever looks. In a shared filter that is each person for themselves.")),
            ("labels", many("With any of these labels.", label("A label"), 20)),
            ("priorities", many("With any of these priorities.", json!({ "type": "string", "enum": ["none", "low", "medium", "high", "urgent"] }), 5)),
            ("due", many("Due in any of these ways.", json!({ "type": "string", "enum": due }), 5)),
            ("completed", flag("true: only complete cards; false: only open ones.")),
            ("relations", many("Related to other cards in any of these ways. blocked and blocking need the Dependencies extension.", json!({ "type": "string", "enum": relations }), 6)),
            ("custom_fields", many("Every one of these must fit.", object(&["field", "is"], vec![
                ("field", text("The custom field: id or exact name.", 100)),
                ("is", choice("How it compares.", &compare)),
                ("value", text("What to compare with: an option's name, a number, a date (2027-01-15), or true and false for a tick box.", 200)),
            ]), 10)),
        ],
    );
    c["description"] =
        json!("Which cards. Different conditions must all fit; within one, any of its values.");
    c
}

/// What starts an automation.
fn starts() -> Value {
    let mut w = object(
        &["event"],
        vec![
            ("event", choice("What starts it.", &EVENTS)),
            (
                "list",
                list_of_board("card_created, card_moved: only in or to this list"),
            ),
            (
                "member",
                member(
                    "member_assigned, member_unassigned, checklist_item_assigned: only this person",
                ),
            ),
            (
                "label",
                label("label_added, label_removed: only this label"),
            ),
            (
                "priority",
                choice(
                    "priority_changed: only to this priority.",
                    &["none", "low", "medium", "high", "urgent"],
                ),
            ),
            (
                "field",
                text(
                    "custom_field_changed: only this field (id or exact name).",
                    100,
                ),
            ),
            (
                "text",
                text("comment_added: only comments containing this.", 200),
            ),
            (
                "minutes",
                number(
                    "around_due_date: how many minutes (1440 is a day).",
                    0,
                    129_600,
                ),
            ),
            (
                "before_or_after",
                choice("around_due_date (normally before).", &["before", "after"]),
            ),
            (
                "schedule",
                object(
                    &["every", "at"],
                    vec![
                        (
                            "every",
                            choice("How often.", &["day", "weekday", "week", "month"]),
                        ),
                        ("at", text("The local time, e.g. 09:00.", 5)),
                        (
                            "on_days",
                            many(
                                "For every week: the days.",
                                json!({ "type": "string", "enum": ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] }),
                                7,
                            ),
                        ),
                        ("day_of_month", number("For every month: the day.", 1, 31)),
                        (
                            "timezone",
                            text("IANA time zone of `at` (normally the person's own).", 60),
                        ),
                    ],
                ),
            ),
        ],
    );
    w["description"] = json!("What starts it.");
    w
}

fn one_condition(group: Option<Value>) -> Value {
    let known: Vec<&str> = CONDITIONS
        .iter()
        .filter(|c| **c != "group" || group.is_some())
        .copied()
        .collect();
    let mut props = vec![
        ("is", choice("What to look at.", &known)),
        (
            "lists",
            many(
                "in_list, not_in_list: the lists.",
                list_of_board("A list"),
                20,
            ),
        ),
        ("member", member("has_member: who (left out: anyone)")),
        ("label", label("has_label, without_label: which one")),
        (
            "priority",
            choice(
                "priority: which one.",
                &["none", "low", "medium", "high", "urgent"],
            ),
        ),
        (
            "priority_is",
            choice(
                "priority: how it compares (normally exactly).",
                &["exactly", "at_least", "at_most"],
            ),
        ),
        ("due", choice("due: when.", &due_states())),
        (
            "text",
            text("text_contains: in the title or description.", 200),
        ),
        ("field", text("custom_field: id or exact name.", 100)),
        (
            "field_is",
            choice("custom_field: how it compares.", &comparisons()),
        ),
        ("value", text("custom_field: what to compare with.", 200)),
    ];
    if let Some(g) = group {
        props.push(("group", g));
    }
    object(&["is"], props)
}

/// When an automation goes on: all or any of some conditions, nested once.
fn only_if() -> Value {
    let group = |inner: Value, what: &str| {
        let mut g = object(
            &["conditions"],
            vec![
                (
                    "match",
                    choice(
                        "Whether all or any must fit (normally all).",
                        &["all", "any"],
                    ),
                ),
                ("conditions", many("The conditions.", inner, 10)),
            ],
        );
        g["description"] = json!(what);
        g
    };
    let inner = group(one_condition(None), "group: conditions that count as one.");
    group(one_condition(Some(inner)), "It goes on only if this fits.")
}

fn steps() -> Value {
    many(
        "What it does, in order.",
        object(
            &["action"],
            vec![
                ("action", choice("What to do.", &ACTIONS)),
                ("list", list_of_board("create_card, copy_card, move_card, sort_list: the list")),
                ("title", text("create_card, rename_card, add_checklist: the title. {card}, {list}, {board}, {date} and {member} are filled in.", 500)),
                ("template", text("create_card: a card template (id or exact name) to make it from.", 200)),
                ("position", choice("move_card: where in the list (normally bottom).", &["top", "bottom"])),
                ("text", text("append_description, comment, notify: the text.", 5_000)),
                ("member", member("assign, unassign (left out: everyone): who; or person_in_the_change")),
                ("label", label("add_label, remove_label: which one")),
                ("priority", choice("set_priority: which one.", &["none", "low", "medium", "high", "urgent"])),
                ("field", text("set_custom_field: id or exact name.", 100)),
                ("value", long("set_custom_field: the value; empty clears it.", 500)),
                ("date", choice("set_due_date, set_start_date: set it to some days from then, shift it by some days, or clear it.", &["set", "shift", "clear"])),
                ("days", number("With set and shift: how many days.", -365, 365)),
                ("hour", number("With set: the hour of the day.", 0, 23)),
                ("items", many("add_checklist: its items.", text("What to do", 500), 50)),
                ("to", choice("notify, board_report: who is told.", &["me", "assignees", "watchers", "board"])),
                ("by", choice("sort_list: by what.", &["title", "newest", "oldest", "due"])),
            ],
        ),
        10,
    )
}

fn priority() -> Value {
    choice(
        "Priority; none removes it.",
        &["none", "low", "medium", "high", "urgent"],
    )
}

fn member(what: &str) -> Value {
    text(
        &format!("{what}: an id, email address, exact name, or \"me\"."),
        254,
    )
}

fn label(what: &str) -> Value {
    text(&format!("{what}: its id or exact name on this board."), 100)
}

fn color(what: &str) -> Value {
    choice(what, LABEL_COLORS)
}

fn reminder() -> Value {
    json!({ "type": "integer", "enum": REMINDER_MINUTES,
            "description": "Remind the card's members this many minutes before it is due." })
}

fn new_item() -> Value {
    object(
        &["text"],
        vec![
            ("text", text("What to do.", 500)),
            ("assignee", member("Who is responsible for this item")),
            ("due", moment("The item's own deadline")),
            ("done", flag("Add it already ticked off.")),
        ],
    )
}

fn new_checklists() -> Value {
    many(
        "Checklists to add, each with its items.",
        object(
            &["title"],
            vec![
                ("title", text("The checklist's title.", 200)),
                ("items", many("Its items, in order.", new_item(), MAX_ITEMS)),
            ],
        ),
        10,
    )
}

fn new_links() -> Value {
    many(
        "Web links to attach, e.g. a pull request, commit or design.",
        object(
            &["url"],
            vec![
                ("url", text("An http or https address.", 2048)),
                (
                    "name",
                    text("Shown instead of the address, e.g. \"PR #42\".", 255),
                ),
            ],
        ),
        20,
    )
}

/// What a new card can start with (besides its board).
fn new_card_props() -> Vec<(&'static str, Value)> {
    vec![
        ("title", text("The card's title.", 500)),
        (
            "description",
            long("Markdown text shown on the card.", 20_000),
        ),
        (
            "list",
            text("The list to put it in: id or exact title.", 200),
        ),
        ("labels", many("Labels to put on it.", label("A label"), 20)),
        (
            "members",
            many(
                "People to assign.",
                member("Someone who can see the board"),
                20,
            ),
        ),
        ("priority", priority()),
        ("start", moment("When work starts")),
        ("due", moment("When it is due")),
        ("reminder_minutes", reminder()),
        ("checklists", new_checklists()),
        ("links", new_links()),
    ]
}

/// What can change on an existing card.
fn change_props() -> Vec<(&'static str, Value)> {
    vec![
        ("title", text("A new title.", 500)),
        (
            "description",
            long(
                "A new description (Markdown) replacing the old one; an empty text clears it.",
                20_000,
            ),
        ),
        (
            "append_description",
            text(
                "Text added at the end of the description, keeping what is there.",
                20_000,
            ),
        ),
        ("priority", priority()),
        (
            "completed",
            flag("true marks the card complete, false reopens it."),
        ),
        ("add_labels", many("Labels to add.", label("A label"), 20)),
        (
            "remove_labels",
            many("Labels to take off.", label("A label"), 20),
        ),
        (
            "add_members",
            many(
                "People to assign.",
                member("Someone who can see the board"),
                20,
            ),
        ),
        (
            "remove_members",
            many("People to unassign.", member("A person"), 20),
        ),
        ("start", moment("A new start")),
        ("due", moment("A new due date and time")),
        ("clear_start", flag("true removes the start.")),
        ("clear_due", flag("true removes the due date.")),
        ("reminder_minutes", reminder()),
        (
            "expected_version",
            number("The card's `version` you last read: the change is refused if someone edited the card since.", 0, i64::from(i32::MAX)),
        ),
    ]
}

fn with(
    mut a: Vec<(&'static str, Value)>,
    b: Vec<(&'static str, Value)>,
) -> Vec<(&'static str, Value)> {
    a.extend(b);
    a
}

fn cards(max: usize) -> Value {
    many(
        "The cards: ids, web addresses, or exact titles together with `board`.",
        text("A card", 600),
        max,
    )
}

fn limit(default: i64, max: i64) -> Value {
    number(&format!("How many to return (normally {default})."), 1, max)
}

fn tool(
    name: &'static str,
    title: &'static str,
    scope: &'static str,
    kind: Kind,
    description: &'static str,
    input: Value,
) -> Tool {
    Tool {
        name,
        title,
        description,
        scope,
        kind,
        bulk: false,
        input,
    }
}

fn bulk(mut t: Tool) -> Tool {
    t.bulk = true;
    t
}

/// Every tool, in the order clients list them.
pub fn tools() -> &'static [Tool] {
    static TOOLS: OnceLock<Vec<Tool>> = OnceLock::new();
    TOOLS.get_or_init(build)
}

fn build() -> Vec<Tool> {
    use Kind::{Create, Delete, Read, Set};
    vec![
        // ------------------------------------------------------- find and read
        tool("get_connection_info", "Connection info", "read", Read,
            "Who this connection acts for, what its access token allows and doesn't allow, which workspaces it can reach, the server's time and its limits. Call this first.",
            object(&[], vec![])),
        tool("list_workspaces", "List workspaces", "read", Read,
            "The workspaces you can use, with your role in each.",
            object(&[], vec![("include_archived", flag("Also list archived (read-only) workspaces."))])),
        tool("get_workspace", "Workspace details", "read", Read,
            "One workspace: description, your role and permissions, and its boards.",
            object(&[], vec![workspace()])),
        tool("list_workspace_members", "List workspace members", "read", Read,
            "The people of a workspace with their roles, ids and email addresses.",
            object(&[], vec![workspace()])),
        tool("list_boards", "List boards", "read", Read,
            "The boards you can see, in one workspace or in all of them.",
            object(&[], vec![
                workspace(),
                ("query", text("Only boards whose name contains this.", 120)),
                ("archived", flag("List archived boards instead of active ones.")),
            ])),
        tool("get_board", "Board structure", "read", Read,
            "A board's lists with their cards, its labels and the people who can be assigned. Cards are short here; get_card has the details.",
            object(&["board"], vec![
                board(), workspace(),
                ("cards_per_list", number("How many cards to show per list (normally 25; 0 for the structure only).", 0, 200)),
            ])),
        tool("get_board_summary", "Board progress summary", "read", Read,
            "Numbers for a status report: cards per list, completed, overdue and due soon, work per person, priorities, checklist progress, and the overdue cards and checklist items themselves.",
            object(&["board"], vec![
                board(), workspace(),
                ("days", number("How many days ahead count as \"due soon\", and back as \"recently\" (normally 7).", 1, 90)),
            ])),
        tool("get_board_activity", "Board history", "read", Read,
            "What changed on a board, newest first: who did what, on which card, and when.",
            object(&["board"], vec![
                board(), workspace(),
                ("filter", choice("Only one kind of change.", &["cards", "moves", "members", "labels", "dates", "comments", "attachments", "checklists", "lists", "archive"])),
                ("limit", limit(30, 100)),
                ("cursor", text("`next_cursor` of the previous answer, for older entries.", 100)),
            ])),
        tool("search_cards", "Search cards", "read", Read,
            "Find cards by text, board, list, label, person, priority, completion or due date, in one workspace or in all you can use. All given filters must match. Use it to check whether a card already exists.",
            object(&[], vec![
                ("query", text("Words in the title, description or custom fields.", 100)),
                workspace(),
                ("board", text("Only this board: id, exact name or web address.", 300)),
                ("list", text("Only this list of `board`: id or exact title.", 200)),
                ("label", text("Only cards with a label of this name.", 60)),
                ("member", member("Only cards assigned to this person")),
                ("unassigned", flag("true: only cards nobody is assigned to.")),
                ("priority", priority()),
                ("completed", flag("true: only complete cards; false: only open ones.")),
                ("due_before", moment("Only cards due before")),
                ("due_after", moment("Only cards due at or after")),
                ("archived", flag("true: search archived cards instead of active ones.")),
                timezone(),
                ("limit", limit(25, 100)),
                ("offset", number("Skip this many matches (for the next page).", 0, 1000)),
            ])),
        tool("get_card", "Card details", "read", Read,
            "Everything about one card: description, members, labels, dates, custom fields, checklists with item ids, related and duplicate cards, what it waits for, attachments, the newest comments, and its web address.",
            object(&["card"], vec![
                card(), board_of_card(), workspace(),
                ("comments", number("How many of the newest comments to include (normally 20).", 0, 100)),
            ])),
        tool("list_card_activity", "Card history", "read", Read,
            "What changed on one card, newest first.",
            object(&["card"], vec![card(), board_of_card(), workspace(), ("limit", limit(30, 200))])),
        tool("list_deadlines", "Deadlines", "read", Read,
            "Overdue and upcoming deadlines of open cards and checklist items, soonest first.",
            object(&[], vec![
                workspace(),
                ("board", text("Only this board: id, exact name or web address.", 300)),
                ("member", member("Only what this person is responsible for")),
                ("days", number("How many days ahead to look (normally 7).", 0, 365)),
                ("overdue", flag("false leaves out what is already overdue.")),
                timezone(),
                ("limit", limit(50, 200)),
            ])),
        tool("get_my_work", "My work", "read", Read,
            "Open cards and checklist items assigned to the person this token belongs to, soonest deadline first.",
            object(&[], vec![workspace(), ("limit", limit(50, 200))])),
        tool("list_card_buttons", "List automation buttons", "read", Read,
            "The automation buttons of a board: what each one does and its conditions. Run one with run_card_button.",
            object(&["board"], vec![board(), workspace()])),
        tool("list_templates", "List templates", "read", Read,
            "Card and board templates: built-in ones, the workspace's, and the person's own. Use one with create_from_template.",
            object(&[], vec![workspace(), ("kind", choice("Only card or only board templates.", &["card", "board"]))])),
        tool("get_template", "Template details", "read", Read,
            "One template: who may use it and what is in it.",
            object(&["template"], vec![("template", text("The template: id or exact name from list_templates.", 200)), workspace()])),
        tool("search_content", "Search everywhere", "read", Read,
            "Looks for words in board names, cards, comments, names of attachments and checklist items, in everything the person can see. For cards by their properties use search_cards or filter_cards.",
            object(&["query"], vec![("query", text("The words to look for.", 100)), workspace(), ("limit", limit(20, 50))])),
        tool("list_saved_filters", "List saved filters", "read", Read,
            "The saved filters of a board: the person's own and the shared ones, with their conditions.",
            object(&["board"], vec![board(), workspace()])),
        tool("filter_cards", "Filter cards", "read", Read,
            "The cards of a board that fit a saved filter, or conditions you give: the same filters and sorting as on the website, with pages.",
            object(&["board"], vec![
                board(), workspace(),
                ("saved_filter", text("A saved filter: id or exact name. Instead of `conditions`.", 100)),
                ("conditions", conditions()),
                ("sort", choice("The order (normally manual: as on the board).", &sort_names())),
                ("sort_field", text("With sort custom_field: which one (id or exact name).", 100)),
                timezone(),
                ("limit", limit(50, 200)),
                ("offset", number("Skip this many matches (for the next page).", 0, 100_000)),
            ])),
        tool("list_automations", "List automations", "read", Read,
            "The automations of a board in words: what starts each one, its conditions, what it does, and whether it is on.",
            object(&["board"], vec![board(), workspace()])),
        tool("list_automation_runs", "Automation history", "read", Read,
            "When the automations of a board ran and what came of it, newest first.",
            object(&["board"], vec![board(), workspace(), ("automation", text("Only this automation: id or exact name.", 100)), ("limit", limit(30, 200))])),
        tool("list_archived", "List archived", "read", Read,
            "The archived lists and cards of a board. restore_list and restore_card bring them back.",
            object(&["board"], vec![board(), workspace(), ("limit", limit(50, 200))])),
        tool("get_import_status", "Import status", "read", Read,
            "How an import started with start_card_import or start_workspace_import is doing: waiting for a file or for the person, done, declined, or what is wrong with the file.",
            object(&["import_id"], vec![("import_id", text("The `import_id` from starting it.", 36))])),

        // ------------------------------------------------- workspaces and boards
        tool("create_workspace", "Create workspace", "boards", Create,
            "Creates a workspace owned by the person this token belongs to.",
            object(&["name"], vec![("name", text("Its name.", 80)), ("description", long("What it is for.", 1000)), key()])),
        tool("update_workspace", "Update workspace", "boards", Set,
            "Changes a workspace's name or description.",
            object(&[], vec![workspace(), ("name", text("A new name.", 80)), ("description", long("A new description; empty clears it.", 1000))])),
        tool("create_board", "Create board", "boards", Create,
            "Creates a board, optionally with its first lists and labels, ready for create_cards.",
            object(&["title"], vec![
                ("title", text("The board's name.", 120)),
                workspace(),
                ("description", long("What the board is for.", 2000)),
                ("lists", many("Titles of its lists, in order, e.g. Backlog, In progress, Review, Done.", text("A list title", 120), 30)),
                ("labels", many("Labels to create.", object(&["name"], vec![("name", text("The label's name.", 60)), ("color", color("Its colour (normally picked for you)."))]), 30)),
                ("private", flag("true: only people added to the board see it.")),
                key(),
            ])),
        tool("update_board", "Update board", "boards", Set,
            "Changes a board's name or description.",
            object(&["board"], vec![board(), workspace(), ("title", text("A new name.", 120)), ("description", long("A new description; empty clears it.", 2000))])),
        tool("archive_board", "Archive board", "boards", Set,
            "Archives a board with everything on it. It disappears for everyone and can be brought back with restore_board.",
            object(&["board", "confirm"], vec![board(), workspace(), confirm("the board disappears for everyone until it is restored.")])),
        tool("restore_board", "Restore board", "boards", Set,
            "Brings an archived board back.",
            object(&["board"], vec![board(), workspace()])),
        tool("copy_board", "Copy board", "boards", Create,
            "Makes a new board from an existing one in the same workspace: its lists, labels, custom fields, looks and settings, and what else you include. Up to 500 cards. Automations, comments, history and people of the board don't come along. The answer says what couldn't be copied.",
            object(&["board"], vec![
                board(), workspace(),
                ("title", text("The new board's name (normally the same with \"(copy)\").", 120)),
                ("private", flag("true: only people added to the new board see it.")),
                include(&BOARD_PARTS, "What else to copy. cards brings the open cards with their descriptions, checklists, labels, priorities, field values and relations among each other; assignees, dates (moved so that the first one is today) and attachments only when named here."),
                leave_out(&BOARD_PARTS),
                timezone(), key(),
            ])),
        tool("create_custom_field", "Create custom field", "boards", Create,
            "Adds a custom field to a board. Fill it in with set_card_fields.",
            object(&["board", "name", "kind"], vec![
                board(), workspace(),
                ("name", text("Its name.", 60)),
                ("kind", choice("What goes in it.", &["text", "long_text", "number", "date", "checkbox", "dropdown", "link"])),
                ("options", many("For a dropdown: its options, in order.", object(&["name"], vec![("name", text("The option.", 40)), ("color", color("Its colour (normally picked for you)."))]), 50)),
                ("normally", text("What new cards start with.", 500)),
                ("show_on_cards", flag("true: also show it on the front of cards.")),
                key(),
            ])),
        tool("update_custom_field", "Update custom field", "boards", Set,
            "Renames a custom field, adds or renames dropdown options, or changes what new cards start with. Taking an option away is done on the website, because cards may use it.",
            object(&["board", "field"], vec![
                board(), workspace(),
                ("field", text("The custom field: id or exact name.", 100)),
                ("name", text("A new name.", 60)),
                ("add_options", many("Options to add at the end.", object(&["name"], vec![("name", text("The option.", 40)), ("color", color("Its colour (normally picked for you)."))]), 50)),
                ("rename_options", many("Options to rename.", object(&["option", "name"], vec![("option", text("The option now: id or exact name.", 40)), ("name", text("Its new name.", 40))]), 50)),
                ("normally", long("What new cards start with; empty for nothing.", 500)),
                ("show_on_cards", flag("Whether it is shown on the front of cards.")),
            ])),
        tool("start_workspace_import", "Import a workspace", "boards", Set,
            "Prepares the import of a Kanban Craft export file (.zip or .json) as a new workspace. You get a page for the person, who sees what the file holds and starts the import there, and an address you may send the file to if they gave it to you. Nothing is merged into existing workspaces, and imported automations are off. Never give a path or web address of a file.",
            object(&[], vec![])),

        // -------------------------------------------------------------- lists
        bulk(tool("create_lists", "Create lists", "write", Create,
            "Adds one or more lists at the end of a board, in the given order.",
            object(&["board", "titles"], vec![board(), workspace(), ("titles", many("The list titles.", text("A list title", 120), 30)), key()]))),
        tool("rename_list", "Rename list", "write", Set,
            "Gives a list a new title.",
            object(&["board", "list", "title"], vec![board(), workspace(), ("list", text("The list: id or exact title.", 200)), ("title", text("The new title.", 120))])),
        tool("move_list", "Move list", "write", Set,
            "Moves a list on its board, or with its cards to the end of another board of the same workspace. On another board, labels are matched by name, people who can't see it are unassigned, and values of the old board's custom fields are removed for good.",
            object(&["board", "list", "position"], vec![
                board(), workspace(),
                ("list", text("The list: id or exact title.", 200)),
                ("position", choice("Where it goes; before and after need `other_list`.", &["first", "last", "before", "after"])),
                ("other_list", text("The list to put it before or after.", 200)),
                ("to_board", text("Another board to move it to, with position last: id, exact name or web address.", 300)),
            ])),
        tool("copy_list", "Copy list", "write", Create,
            "Copies a list with its open cards (texts, dates, labels, checklists and members who can see the board) to the end of the same or another board of the workspace.",
            object(&["board", "list"], vec![
                board(), workspace(),
                ("list", list_of_board("The list")),
                ("title", text("The copy's title (normally the same).", 120)),
                ("to_board", text("Another board for the copy: id, exact name or web address.", 300)),
                key(),
            ])),
        tool("sort_list", "Sort list", "write", Set,
            "Puts the cards of a list in order, for everyone.",
            object(&["board", "list", "by"], vec![
                board(), workspace(), ("list", list_of_board("The list")),
                ("by", choice("By what.", &["title", "newest", "oldest", "due"])),
            ])),
        tool("set_list_limit", "Set list limit", "write", Set,
            "Sets how many cards a list should hold at most, or takes the limit away. Needs the board's list limits extension.",
            object(&["board", "list", "limit"], vec![
                board(), workspace(), ("list", list_of_board("The list")),
                ("limit", number("How many cards; 0 takes the limit away.", 0, 999)),
            ])),
        tool("archive_list", "Archive list", "write", Set,
            "Archives a list with its cards; restore_list brings it back.",
            object(&["board", "list"], vec![board(), workspace(), ("list", text("The list: id or exact title.", 200))])),
        tool("restore_list", "Restore list", "write", Set,
            "Brings an archived list back.",
            object(&["board", "list"], vec![board(), workspace(), ("list", text("The archived list: id or exact title.", 200))])),

        // -------------------------------------------------------------- cards
        tool("create_card", "Create card", "write", Create,
            "Creates one card with everything it should start with. Check with search_cards first when it might already exist. Everything is checked before anything is created.",
            object(&["board", "title"], with(vec![
                board(), workspace(), timezone(),
                ("create_missing_labels", flag("true: create labels the board doesn't have yet; otherwise an unknown label is an error.")),
                key(),
            ], new_card_props()))),
        bulk(tool("create_cards", "Create several cards", "write", Create,
            "Creates up to 50 cards on one board, each with its own description, labels, members, dates and checklists. All cards are checked first: if one is wrong, none is created. Then each card is created on its own, and the answer lists every card's result.",
            object(&["board", "cards"], vec![
                board(), workspace(),
                ("list", text("The list for cards that don't name their own: id or exact title (normally the first list).", 200)),
                ("cards", many("The cards, in order.", object(&["title"], new_card_props()), MAX_CARDS)),
                timezone(),
                ("skip_existing_titles", flag("true: leave out cards whose exact title is already on the board, and say so.")),
                ("create_missing_labels", flag("true: create labels the board doesn't have yet; otherwise an unknown label is an error.")),
                key(),
            ]))),
        tool("update_card", "Update card", "write", Set,
            "Changes a card's title, description, priority, completion, labels, members or dates. What you leave out stays as it is. Use move_cards to move it.",
            object(&["card"], with(vec![card(), board_of_card(), workspace(), timezone()], change_props()))),
        tool("update_cards", "Update several cards", "write", Set,
            "Changes up to 50 cards, each in its own way or all in the same way (`all`). Everything is checked first; then each card is changed on its own, and the answer lists every card's result.",
            object(&["cards"], vec![
                ("cards", many("The cards and what to change on each.", object(&["card"], with(vec![card()], change_props())), MAX_CARDS)),
                ("all", object(&[], change_props())),
                board_of_card(), workspace(), timezone(),
            ])),
        tool("move_cards", "Move cards", "write", Set,
            "Moves up to 50 cards to a list, in the given order, on the same board or on another board of the same workspace. On another board, labels are matched by name, people who can't see it are unassigned, and values of the old board's custom fields are removed for good.",
            object(&["cards", "to_list"], vec![
                ("cards", cards(MAX_CARDS)),
                ("to_list", text("The target list: id or exact title.", 200)),
                ("to_board", text("The target board, when it is another one: id, exact name or web address.", 300)),
                ("position", choice("Where in the list (normally bottom); before and after need `other_card` and a single card.", &["top", "bottom", "before", "after"])),
                ("other_card", text("The card of the target list to put it before or after: id or exact title.", 600)),
                board_of_card(), workspace(),
            ])),
        tool("duplicate_card", "Duplicate card", "write", Create,
            "Copies a card within its board, with its description, labels, priority, checklists (unticked) and custom fields. Members, dates, files and links to other cards come along when you include them; comments never do.",
            object(&["card"], vec![
                card(), board_of_card(), workspace(),
                ("title", text("The copy's title (normally the same).", 500)),
                ("to_list", text("The list for the copy: id or exact title (normally the same list).", 200)),
                include(&CARD_PARTS, "What else to copy: progress (ticked items stay ticked), assignees, dates, attachments, relations."),
                leave_out(&CARD_PARTS),
                key(),
            ])),
        tool("archive_cards", "Archive cards", "write", Set,
            "Archives up to 50 cards: they leave the board but nothing is lost. restore_card brings one back.",
            object(&["cards"], vec![("cards", cards(MAX_CARDS)), board_of_card(), workspace()])),
        tool("restore_card", "Restore card", "write", Set,
            "Brings an archived card back. Find archived cards with search_cards and archived: true.",
            object(&["card"], vec![
                ("card", text("The archived card: its id or web address.", 600)),
                workspace(),
                ("to_list", text("Another list for it: id or exact title.", 200)),
            ])),
        tool("add_card_link", "Link cards", "write", Set,
            "Links two cards of the same workspace, also on different boards: as related, or one as a duplicate of the other. It only connects them: duplicate_card makes a copy, and set_card_dependency says that one waits for the other.",
            object(&["card", "other_card", "relation"], vec![
                card(), board_of_card(), workspace(),
                ("other_card", text("The other card: its id, web address, or exact title.", 600)),
                ("other_board", text("The other card's board, when `other_card` is a title on another board.", 300)),
                ("relation", choice("What `card` is to `other_card`: related both ways; duplicate_of (`other_card` is the original); has_duplicate (`card` is the original).", &["related", "duplicate_of", "has_duplicate"])),
            ])),
        tool("remove_card_link", "Unlink cards", "write", Set,
            "Takes the related or duplicate link between two cards away. The cards stay.",
            object(&["card", "other_card"], vec![
                card(), board_of_card(), workspace(),
                ("other_card", text("The other card: its id, web address, or exact title.", 600)),
                ("other_board", text("The other card's board, when `other_card` is a title on another board.", 300)),
            ])),
        tool("set_card_dependency", "Set dependency", "write", Set,
            "Says that one card waits for another, or no longer does. Needs the board's Dependencies extension.",
            object(&["card", "other_card", "direction"], vec![
                card(), board_of_card(), workspace(),
                ("other_card", text("The other card: its id, web address, or exact title.", 600)),
                ("other_board", text("The other card's board, when `other_card` is a title on another board.", 300)),
                ("direction", choice("blocked_by: `card` waits for `other_card`; blocks: the other way round.", &["blocked_by", "blocks"])),
                ("remove", flag("true: it no longer waits.")),
            ])),
        tool("set_card_fields", "Fill in custom fields", "write", Set,
            "Fills in or empties custom fields of a card. get_board lists the fields.",
            object(&["card", "values"], vec![
                card(), board_of_card(), workspace(),
                ("values", many("The fields to set.", object(&["field", "value"], vec![
                    ("field", text("The custom field: id or exact name.", 100)),
                    ("value", long("The value as text: an option's name, a number, a date (2027-01-15), true or false for a tick box, a web address. Empty clears it.", 5_000)),
                ]), 50)),
            ])),
        tool("set_card_extras", "Set card extras", "write", Set,
            "Sets what a board's extensions add to a card: the time estimate, repeating, the person's vote, or a location. Each needs its extension.",
            object(&["card"], vec![
                card(), board_of_card(), workspace(),
                ("estimate_minutes", number("How long it should take; 0 clears it.", 0, 1_000_000)),
                ("repeat", object(&["every", "unit"], vec![
                    ("every", number("Every how many units.", 1, 365)),
                    ("unit", choice("The unit.", &["day", "week", "month", "year"])),
                    ("on_days", many("With week: only these days, e.g. mon and wed.",
                        json!({ "type": "string", "enum": ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] }), 7)),
                    ("day_of_month", number("With month or year: the day of the month.", 1, 31)),
                    ("which", choice("With month and one of on_days: the first to fourth, or last, such day.", &["first", "second", "third", "fourth", "last"])),
                    ("until", text("The last day it may repeat for, e.g. 2027-12-31.", 10)),
                    ("times", number("How many cards in all, this one included. Not together with until.", 1, 999)),
                    ("timezone", text("IANA time zone it repeats in (normally the person's own).", 60)),
                ])),
                ("stop_repeating", flag("true: it no longer repeats.")),
                ("vote", flag("true votes for the card as the person, false takes the vote back.")),
                ("location", object(&["latitude", "longitude"], vec![
                    ("name", text("What the place is called.", 200)),
                    ("latitude", json!({ "type": "number", "description": "Degrees, -90 to 90." })),
                    ("longitude", json!({ "type": "number", "description": "Degrees, -180 to 180." })),
                ])),
                ("clear_location", flag("true removes the location.")),
            ])),
        tool("log_time", "Log time", "write", Create,
            "Adds time the person spent on a card. Needs the board's time tracking extension.",
            object(&["card", "minutes"], vec![
                card(), board_of_card(), workspace(),
                ("minutes", number("How many minutes.", 1, 1_440)),
                ("note", text("What was done.", 200)),
                ("date", text("The day, e.g. 2027-01-15 (normally today).", 10)),
                key(),
            ])),
        tool("start_card_import", "Import cards from CSV", "write", Set,
            "Prepares an import of cards from a CSV file into a board. You get a page for the person, who matches the columns, sees what would be added, left out or is wrong, and starts the import there. Send small files as csv_text, use the upload address you get, or let the person pick the file on the page. Never give a path or web address of a file.",
            object(&["board"], vec![
                board(), workspace(),
                ("list", list_of_board("The list for rows that don't name one")),
                ("csv_text", text("The content of the file, up to 1 MB.", MAX_FILE)),
                ("file_name", text("Its name, e.g. tasks.csv.", 255)),
            ])),
        tool("save_filter", "Save filter", "write", Create,
            "Saves a filter of a board for the person, or for everyone who can see the board.",
            object(&["board", "name", "conditions"], vec![
                board(), workspace(),
                ("name", text("Its name.", 60)),
                ("conditions", conditions()),
                ("shared", flag("true: everyone who can see the board can use it. Needs the right to edit the board.")),
                ("preferred", flag("true: the board opens with it for this person.")),
                key(),
            ])),
        tool("update_filter", "Update filter", "write", Set,
            "Renames a saved filter, replaces its conditions, or shares or stops sharing it.",
            object(&["board", "saved_filter"], vec![
                board(), workspace(),
                ("saved_filter", text("The saved filter: id or exact name.", 100)),
                ("name", text("A new name.", 60)),
                ("conditions", conditions()),
                ("shared", flag("Whether everyone who can see the board can use it.")),
                ("preferred", flag("Whether the board opens with it for this person.")),
            ])),

        // ------------------------------------------------------------- labels
        tool("create_label", "Create label", "write", Create,
            "Adds a label to a board.",
            object(&["board", "name"], vec![board(), workspace(), ("name", text("Its name.", 60)), ("color", color("Its colour (normally picked for you).")), key()])),
        tool("update_label", "Update label", "write", Set,
            "Changes a label's name or colour everywhere it is used.",
            object(&["board", "label"], vec![board(), workspace(), ("label", label("The label")), ("name", text("A new name.", 60)), ("color", color("A new colour."))])),

        // --------------------------------------------------------- checklists
        tool("add_checklist", "Add checklist", "write", Create,
            "Adds a checklist, with its items, to a card.",
            object(&["card", "title"], vec![
                card(), board_of_card(), workspace(), timezone(),
                ("title", text("The checklist's title.", 200)),
                ("items", many("Its items, in order.", new_item(), MAX_ITEMS)),
                key(),
            ])),
        tool("rename_checklist", "Rename checklist", "write", Set,
            "Gives a checklist a new title.",
            object(&["card", "checklist", "title"], vec![card(), board_of_card(), workspace(), ("checklist", text("The checklist: id or exact title.", 200)), ("title", text("The new title.", 200))])),
        bulk(tool("add_checklist_items", "Add checklist items", "write", Create,
            "Adds up to 100 items at the end of a checklist, each optionally with a responsible person and its own deadline.",
            object(&["card", "items"], vec![
                card(), board_of_card(), workspace(), timezone(),
                ("checklist", text("The checklist: id or exact title. Only needed when the card has several.", 200)),
                ("items", many("The items, in order.", new_item(), MAX_ITEMS)),
                key(),
            ]))),
        tool("update_checklist_items", "Update checklist items", "write", Set,
            "Ticks items off, reopens or rewords them, assigns people and sets deadlines, for up to 100 items of one card.",
            object(&["card", "items"], vec![
                card(), board_of_card(), workspace(), timezone(),
                ("items", many("The items and what to change on each.", object(&["item"], vec![
                    ("item", text("The item: its id, or its exact text on this card.", 500)),
                    ("text", text("New wording.", 500)),
                    ("done", flag("true ticks it off, false reopens it.")),
                    ("assignee", member("Who is responsible")),
                    ("unassign", flag("true removes the responsible person.")),
                    ("due", moment("A new deadline")),
                    ("clear_due", flag("true removes the deadline.")),
                    ("reminder_minutes", json!({ "type": "integer", "enum": REMINDER_MINUTES, "description": "Remind the responsible person this many minutes before the item's deadline." })),
                    ("clear_reminder", flag("true removes the reminder.")),
                ]), MAX_ITEMS)),
            ])),
        tool("checklist_item_to_card", "Turn item into card", "write", Create,
            "Makes a card of a checklist item and links the two: the item is ticked when the card is complete. Asked again for the same item, you get the same card.",
            object(&["card", "item"], vec![
                card(), board_of_card(), workspace(),
                ("item", text("The item: its id, or its exact text on this card.", 500)),
                ("title", text("The card's title (normally the item's text).", 500)),
                ("to_list", text("The list for it: id or exact title (normally the card's own).", 200)),
                ("keep_assignee", flag("false: don't assign the item's person.")),
                ("keep_due", flag("false: don't take the item's deadline along.")),
                ("keep_done", flag("true: a ticked item becomes a complete card.")),
                key(),
            ])),

        // ------------------------------------------- comments and attachments
        tool("add_comment", "Add comment", "write", Create,
            "Comments on a card as the person this token belongs to. To notify someone write @[Name](user:their-id).",
            object(&["card", "text"], vec![
                card(), board_of_card(), workspace(),
                ("text", text("The comment (Markdown).", 10_000)),
                ("reply_to", text("The id of the comment this answers.", 36)),
                key(),
            ])),
        tool("update_comment", "Edit comment", "write", Set,
            "Rewords one of the person's own comments.",
            object(&["card", "comment", "text"], vec![card(), board_of_card(), workspace(), ("comment", text("The comment's id.", 36)), ("text", text("The new text (Markdown).", 10_000))])),
        tool("add_link_attachment", "Attach link", "write", Create,
            "Attaches a web link to a card: a pull request, commit, branch, issue, document or design.",
            object(&["card", "url"], vec![card(), board_of_card(), workspace(), ("url", text("An http or https address.", 2048)), ("name", text("Shown instead of the address, e.g. \"PR #42\".", 255)), key()])),
        tool("add_file_attachment", "Attach file", "write", Create,
            "Attaches a small file (up to 1 MB) whose content you send here, as text or base64. Paths on your computer aren't read.",
            object(&["card", "name"], vec![
                card(), board_of_card(), workspace(),
                ("name", text("The file's name, e.g. report.md.", 255)),
                ("text", text("The content of a text file.", MAX_FILE)),
                ("base64", text("The content of any other file, base64-encoded.", MAX_FILE * 4 / 3 + 4)),
                ("content_type", text("Its media type, e.g. text/markdown.", 100)),
                key(),
            ])),

        // ------------------------------------------- templates and automation
        tool("create_from_template", "Create from template", "write", Create,
            "Creates a card (needs `board`) or a board from a template. A board also needs the token's right to manage boards.",
            object(&["template"], vec![
                ("template", text("The template: id or exact name from list_templates.", 200)),
                workspace(),
                ("board", text("For a card template: the board (id, exact name or web address).", 300)),
                ("list", text("For a card template: the list (normally the first).", 200)),
                ("title", text("The new card's or board's title (normally the template's).", 500)),
                ("with_cards", flag("For a board template: false leaves out its example cards.")),
                ("private", flag("For a board template: true makes a board only people added to it see.")),
                ("with_members", flag("true: assign the people saved in it who can see the new board.")),
                ("with_dates", flag("Whether saved dates come along, counted from today (normally only for a board).")),
                ("with_attachments", flag("false leaves out its files and links.")),
                timezone(),
                key(),
            ])),
        tool("save_template", "Save as template", "write", Create,
            "Saves a card or a board as a template, for the person alone or for the workspace. Automations and comments don't go in.",
            object(&["name"], vec![
                ("name", text("The template's name.", 100)),
                board(), workspace(),
                ("card", text("A card to save (id, web address, or exact title together with `board`). Left out: the whole board.", 600)),
                ("description", long("What it is for.", 1000)),
                ("category", text("Its group in the gallery (normally General).", 40)),
                ("shared", flag("true: everyone in the workspace can use it.")),
                include(&BOARD_PARTS, "For a board: what goes in besides lists, labels, custom fields, looks and settings. cards brings the open cards; assignees, dates and attachments only when named here."),
                leave_out(&BOARD_PARTS),
                key(),
            ])),
        tool("update_template", "Update template", "write", Set,
            "Changes a template's name, description or category, or who can use it.",
            object(&["template"], vec![
                ("template", text("The template: id or exact name.", 200)), workspace(),
                ("name", text("A new name.", 100)),
                ("description", long("A new description; empty clears it.", 1000)),
                ("category", text("A new group in the gallery.", 40)),
                ("shared", flag("true: everyone in the workspace can use it; false: only its owner.")),
            ])),
        tool("run_card_button", "Run automation button", "automation", Create,
            "Presses one of a board's automation buttons, as the person this token belongs to, and reports what really happened. The button's own conditions apply: when they don't fit, nothing changes and the answer says so.",
            object(&["button"], vec![
                ("button", text("The button: id or exact name from list_card_buttons.", 200)),
                ("card", text("For a card button: the card (id, web address, or exact title together with `board`).", 600)),
                ("board", text("The button's board: id, exact name or web address. Not needed when `card` is an id or address.", 300)),
                workspace(), key(),
            ])),

        tool("create_automation", "Prepare automation", "automation", Create,
            "Writes an automation for a board. It stays off: nothing happens until the person turns it on themselves (set_automation_enabled asks them). Show them what it says it will do.",
            object(&["board", "name", "when", "do"], vec![
                board(), workspace(),
                ("name", text("Its name.", 100)),
                ("when", starts()),
                ("only_if", only_if()),
                ("do", steps()),
                key(),
            ])),
        tool("update_automation", "Change automation", "automation", Set,
            "Changes an automation. What you leave out stays; `do` and `only_if` replace all there is. When the automation is on, the person has to approve the change first.",
            object(&["board", "automation"], vec![
                board(), workspace(),
                ("automation", text("The automation: id or exact name.", 100)),
                ("name", text("A new name.", 100)),
                ("when", starts()),
                ("only_if", only_if()),
                ("do", steps()),
                approval(),
            ])),
        tool("test_automation", "Test automation", "automation", Set,
            "Tries an automation out and says what it would do, without changing or sending anything.",
            object(&["board", "automation"], vec![
                board(), workspace(),
                ("automation", text("The automation: id or exact name.", 100)),
                ("card", text("The card to try it on: id, web address or exact title.", 600)),
            ])),
        tool("set_automation_enabled", "Turn automation on or off", "automation", Set,
            "Asks the person to turn an automation on or off. They see what it does and approve it in Kanban Craft; only then does the same call with `approval_id` do it.",
            object(&["board", "automation", "enabled"], vec![
                board(), workspace(),
                ("automation", text("The automation: id or exact name.", 100)),
                ("enabled", flag("true turns it on, false off.")),
                approval(),
            ])),

        // ----------------------------------------------------- remove for good
        tool("delete_label", "Delete label", "delete", Delete,
            "Deletes a label and takes it off every card.",
            object(&["board", "label", "confirm"], vec![board(), workspace(), ("label", label("The label")), confirm("this can't be undone."), approval()])),
        tool("delete_checklist", "Delete checklist", "delete", Delete,
            "Deletes a checklist with all its items.",
            object(&["card", "checklist", "confirm"], vec![card(), board_of_card(), workspace(), ("checklist", text("The checklist: id or exact title.", 200)), confirm("this can't be undone."), approval()])),
        tool("delete_checklist_item", "Delete checklist item", "delete", Delete,
            "Deletes one checklist item. To mark it done, use update_checklist_items instead.",
            object(&["card", "item", "confirm"], vec![card(), board_of_card(), workspace(), ("item", text("The item: its id, or its exact text on this card.", 500)), confirm("this can't be undone."), approval()])),
        tool("delete_comment", "Delete comment", "delete", Delete,
            "Deletes a comment the person may delete: their own, or any on boards they manage.",
            object(&["card", "comment", "confirm"], vec![card(), board_of_card(), workspace(), ("comment", text("The comment's id.", 36)), confirm("this can't be undone."), approval()])),
        tool("delete_attachment", "Delete attachment", "delete", Delete,
            "Deletes a file or link from a card.",
            object(&["card", "attachment", "confirm"], vec![card(), board_of_card(), workspace(), ("attachment", text("The attachment: its id or exact name.", 255)), confirm("this can't be undone."), approval()])),
        tool("delete_custom_field", "Delete custom field", "delete", Delete,
            "Deletes a custom field with everything entered in it.",
            object(&["board", "field", "confirm"], vec![board(), workspace(), ("field", text("The custom field: id or exact name.", 100)), confirm("this can't be undone."), approval()])),
        tool("delete_filter", "Delete saved filter", "delete", Delete,
            "Deletes a saved filter. Cards don't change.",
            object(&["board", "saved_filter", "confirm"], vec![board(), workspace(), ("saved_filter", text("The saved filter: id or exact name.", 100)), confirm("this can't be undone."), approval()])),
        tool("delete_template", "Delete template", "delete", Delete,
            "Deletes a template. Boards and cards made from it stay.",
            object(&["template", "confirm"], vec![("template", text("The template: id or exact name.", 200)), workspace(), confirm("this can't be undone."), approval()])),
        tool("delete_automation", "Delete automation", "delete", Delete,
            "Deletes an automation with its run history.",
            object(&["board", "automation", "confirm"], vec![board(), workspace(), ("automation", text("The automation: id or exact name.", 100)), confirm("this can't be undone."), approval()])),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn tools_are_well_described() {
        let mut names = HashSet::new();
        for t in tools() {
            assert!(names.insert(t.name), "{} twice", t.name);
            assert!(
                t.name.len() <= 40 && t.name.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'),
                "{}",
                t.name
            );
            assert!(t.description.ends_with('.'), "{}", t.name);
            assert_eq!(t.input["type"], "object");
            let props = t.input["properties"].as_object().unwrap();
            for (name, p) in props {
                assert!(
                    p["description"].is_string() || p["type"] == "object",
                    "{}.{name}",
                    t.name
                );
            }
            for r in t.input["required"].as_array().into_iter().flatten() {
                assert!(props.contains_key(r.as_str().unwrap()), "{}", t.name);
            }
            // What removes things for good needs its own right and a confirmation.
            assert_eq!(t.kind == Kind::Delete, t.scope == "delete", "{}", t.name);
            if t.kind == Kind::Delete {
                assert!(t.input["required"].to_string().contains("confirm"));
            }
            // What is gone for good, or acts by itself from then on, is the
            // person's own decision.
            if t.kind == Kind::Delete
                || ["update_automation", "set_automation_enabled"].contains(&t.name)
            {
                assert!(props.contains_key("approval_id"), "{}", t.name);
            }
            // What creates things can be repeated safely.
            assert_eq!(
                t.kind == Kind::Create,
                props.contains_key("idempotency_key"),
                "{}",
                t.name
            );
            assert_eq!(t.kind == Kind::Read, t.scope == "read", "{}", t.name);
        }
    }

    const GROUPS: &[(&str, &str)] = &[
        ("get_connection_info", "Find and read"),
        ("create_workspace", "Workspaces and boards"),
        ("create_lists", "Lists"),
        ("create_card", "Cards"),
        ("create_label", "Labels"),
        ("add_checklist", "Checklists"),
        ("add_comment", "Comments and attachments"),
        ("create_from_template", "Templates and automation"),
        ("delete_label", "Delete for good"),
    ];

    /// The tool list as a page of the guides.
    fn page() -> String {
        let mut out = format!(
            "# MCP tools\n\n\
             All {} tools of `POST /mcp`, written from the server's own catalogue \
             (`crates/tc-http/src/mcp/catalog.rs`). A test fails when this page and the server differ; \
             to rewrite the page, run `TC_UPDATE_DOCS=1 cargo test -p tc-http --lib the_guide_lists`.\n\n\
             **Permission** is what the access token needs; reading is always allowed. \
             Arguments in **bold** are required. How things are named, dates, repeats and partial \
             results work the same everywhere: see [the integration guide](mcp-integration.md).\n",
            tools().len()
        );
        for t in tools() {
            if let Some((_, title)) = GROUPS.iter().find(|(first, _)| *first == t.name) {
                out += &format!("\n## {title}\n\n| Tool | What it does | Permission | Arguments |\n|---|---|---|---|\n");
            }
            let required = t.input["required"].as_array().cloned().unwrap_or_default();
            let args: Vec<String> = t.input["properties"]
                .as_object()
                .unwrap()
                .keys()
                .map(|k| {
                    if required.contains(&json!(k)) {
                        format!("**`{k}`**")
                    } else {
                        format!("`{k}`")
                    }
                })
                .collect();
            let args = if args.is_empty() {
                "none".into()
            } else {
                args.join(", ")
            };
            out += &format!(
                "| `{}` | {} | {} | {args} |\n",
                t.name,
                t.description.replace('|', "\\|"),
                match t.scope {
                    "read" => "Read",
                    "write" => "Change cards",
                    "boards" => "Manage workspaces and boards",
                    "automation" => "Run and prepare automations",
                    _ => "Delete for good",
                }
            );
        }
        out
    }

    #[test]
    fn the_guide_lists_every_tool() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../docs/guides/mcp-tools.md"
        );
        if std::env::var_os("TC_UPDATE_DOCS").is_some() {
            std::fs::write(path, page()).unwrap();
        }
        let written = std::fs::read_to_string(path).unwrap_or_default();
        assert!(
            written.replace("\r\n", "\n") == page(),
            "docs/guides/mcp-tools.md is out of date: run with TC_UPDATE_DOCS=1"
        );
    }

    /// Claude Desktop shows this list before the extension is installed.
    #[test]
    fn the_claude_desktop_extension_lists_every_tool() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../packaging/claude-desktop/manifest.json"
        );
        let written = std::fs::read_to_string(path).unwrap().replace("\r\n", "\n");
        // The list is the last thing in the file.
        let (before, _) = written.split_once("\"tools\": [").unwrap();
        let list: Vec<String> = tools()
            .iter()
            .map(|t| {
                format!(
                    "    {{ \"name\": {}, \"description\": {} }}",
                    json!(t.name),
                    json!(t.title)
                )
            })
            .collect();
        let wanted = format!("{before}\"tools\": [\n{}\n  ]\n}}\n", list.join(",\n"));
        if std::env::var_os("TC_UPDATE_DOCS").is_some() {
            std::fs::write(path, &wanted).unwrap();
        } else {
            assert!(
                written == wanted,
                "packaging/claude-desktop/manifest.json is out of date: run with TC_UPDATE_DOCS=1"
            );
        }
        let manifest: Value = serde_json::from_str(&wanted).unwrap();
        assert_eq!(manifest["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(manifest["user_config"]["access_token"]["sensitive"], true);
    }
}
