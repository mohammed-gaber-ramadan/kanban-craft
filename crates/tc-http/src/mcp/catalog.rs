//! The tools AI clients see: names, descriptions, argument schemas and the
//! right (scope) each one needs. The schemas are also what arguments are checked
//! against (`schema.rs`). `docs/guides/mcp-tools.md` lists the same tools; a test
//! keeps the two together.

use serde_json::{json, Map, Value};
use std::sync::OnceLock;
use tc_core::validation::{LABEL_COLORS, REMINDER_MINUTES};
use tc_store::agents::TokenIdentity;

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
            "Everything about one card: description, members, labels, dates, checklists with item ids, attachments, the newest comments, and its web address.",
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

        // -------------------------------------------------------------- lists
        bulk(tool("create_lists", "Create lists", "write", Create,
            "Adds one or more lists at the end of a board, in the given order.",
            object(&["board", "titles"], vec![board(), workspace(), ("titles", many("The list titles.", text("A list title", 120), 30)), key()]))),
        tool("rename_list", "Rename list", "write", Set,
            "Gives a list a new title.",
            object(&["board", "list", "title"], vec![board(), workspace(), ("list", text("The list: id or exact title.", 200)), ("title", text("The new title.", 120))])),
        tool("move_list", "Reorder list", "write", Set,
            "Moves a list on its board.",
            object(&["board", "list", "position"], vec![
                board(), workspace(),
                ("list", text("The list: id or exact title.", 200)),
                ("position", choice("Where it goes; before and after need `other_list`.", &["first", "last", "before", "after"])),
                ("other_list", text("The list to put it before or after.", 200)),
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
            "Copies a card within its board, with its description, labels, priority, checklists (unticked) and custom fields. Members, dates, files, comments and links to other cards are not copied.",
            object(&["card"], vec![card(), board_of_card(), workspace(), ("title", text("The copy's title (normally the same).", 500)), ("to_list", text("The list for the copy: id or exact title (normally the same list).", 200)), key()])),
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
                ]), MAX_ITEMS)),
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
                timezone(),
                key(),
            ])),
        tool("run_card_button", "Run automation button", "automation", Create,
            "Presses one of a board's automation buttons, as the person this token belongs to, and reports what really happened. The button's own conditions apply: when they don't fit, nothing changes and the answer says so.",
            object(&["button"], vec![
                ("button", text("The button: id or exact name from list_card_buttons.", 200)),
                ("card", text("For a card button: the card (id, web address, or exact title together with `board`).", 600)),
                ("board", text("The button's board: id, exact name or web address. Not needed when `card` is an id or address.", 300)),
                workspace(), key(),
            ])),

        // ----------------------------------------------------- remove for good
        tool("delete_label", "Delete label", "delete", Delete,
            "Deletes a label and takes it off every card.",
            object(&["board", "label", "confirm"], vec![board(), workspace(), ("label", label("The label")), confirm("this can't be undone.")])),
        tool("delete_checklist", "Delete checklist", "delete", Delete,
            "Deletes a checklist with all its items.",
            object(&["card", "checklist", "confirm"], vec![card(), board_of_card(), workspace(), ("checklist", text("The checklist: id or exact title.", 200)), confirm("this can't be undone.")])),
        tool("delete_checklist_item", "Delete checklist item", "delete", Delete,
            "Deletes one checklist item. To mark it done, use update_checklist_items instead.",
            object(&["card", "item", "confirm"], vec![card(), board_of_card(), workspace(), ("item", text("The item: its id, or its exact text on this card.", 500)), confirm("this can't be undone.")])),
        tool("delete_comment", "Delete comment", "delete", Delete,
            "Deletes a comment the person may delete: their own, or any on boards they manage.",
            object(&["card", "comment", "confirm"], vec![card(), board_of_card(), workspace(), ("comment", text("The comment's id.", 36)), confirm("this can't be undone.")])),
        tool("delete_attachment", "Delete attachment", "delete", Delete,
            "Deletes a file or link from a card.",
            object(&["card", "attachment", "confirm"], vec![card(), board_of_card(), workspace(), ("attachment", text("The attachment: its id or exact name.", 255)), confirm("this can't be undone.")])),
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
                    "automation" => "Run automation buttons",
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
