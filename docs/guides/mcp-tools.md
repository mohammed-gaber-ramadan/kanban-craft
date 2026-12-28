# MCP tools

All 51 tools of `POST /mcp`, written from the server's own catalogue (`crates/tc-http/src/mcp/catalog.rs`). A test fails when this page and the server differ; to rewrite the page, run `TC_UPDATE_DOCS=1 cargo test -p tc-http --lib the_guide_lists`.

**Permission** is what the access token needs; reading is always allowed. Arguments in **bold** are required. How things are named, dates, repeats and partial results work the same everywhere: see [the integration guide](mcp-integration.md).

## Find and read

| Tool | What it does | Permission | Arguments |
|---|---|---|---|
| `get_connection_info` | Who this connection acts for, what its access token allows and doesn't allow, which workspaces it can reach, the server's time and its limits. Call this first. | Read | none |
| `list_workspaces` | The workspaces you can use, with your role in each. | Read | `include_archived` |
| `get_workspace` | One workspace: description, your role and permissions, and its boards. | Read | `workspace` |
| `list_workspace_members` | The people of a workspace with their roles, ids and email addresses. | Read | `workspace` |
| `list_boards` | The boards you can see, in one workspace or in all of them. | Read | `archived`, `query`, `workspace` |
| `get_board` | A board's lists with their cards, its labels and the people who can be assigned. Cards are short here; get_card has the details. | Read | **`board`**, `cards_per_list`, `workspace` |
| `get_board_summary` | Numbers for a status report: cards per list, completed, overdue and due soon, work per person, priorities, checklist progress, and the overdue cards and checklist items themselves. | Read | **`board`**, `days`, `workspace` |
| `get_board_activity` | What changed on a board, newest first: who did what, on which card, and when. | Read | **`board`**, `cursor`, `filter`, `limit`, `workspace` |
| `search_cards` | Find cards by text, board, list, label, person, priority, completion or due date, in one workspace or in all you can use. All given filters must match. Use it to check whether a card already exists. | Read | `archived`, `board`, `completed`, `due_after`, `due_before`, `label`, `limit`, `list`, `member`, `offset`, `priority`, `query`, `timezone`, `unassigned`, `workspace` |
| `get_card` | Everything about one card: description, members, labels, dates, checklists with item ids, attachments, the newest comments, and its web address. | Read | `board`, **`card`**, `comments`, `workspace` |
| `list_card_activity` | What changed on one card, newest first. | Read | `board`, **`card`**, `limit`, `workspace` |
| `list_deadlines` | Overdue and upcoming deadlines of open cards and checklist items, soonest first. | Read | `board`, `days`, `limit`, `member`, `overdue`, `timezone`, `workspace` |
| `get_my_work` | Open cards and checklist items assigned to the person this token belongs to, soonest deadline first. | Read | `limit`, `workspace` |
| `list_card_buttons` | The automation buttons of a board: what each one does and its conditions. Run one with run_card_button. | Read | **`board`**, `workspace` |
| `list_templates` | Card and board templates: built-in ones, the workspace's, and the person's own. Use one with create_from_template. | Read | `kind`, `workspace` |

## Workspaces and boards

| Tool | What it does | Permission | Arguments |
|---|---|---|---|
| `create_workspace` | Creates a workspace owned by the person this token belongs to. | Manage workspaces and boards | `description`, `idempotency_key`, **`name`** |
| `update_workspace` | Changes a workspace's name or description. | Manage workspaces and boards | `description`, `name`, `workspace` |
| `create_board` | Creates a board, optionally with its first lists and labels, ready for create_cards. | Manage workspaces and boards | `description`, `idempotency_key`, `labels`, `lists`, `private`, **`title`**, `workspace` |
| `update_board` | Changes a board's name or description. | Manage workspaces and boards | **`board`**, `description`, `title`, `workspace` |
| `archive_board` | Archives a board with everything on it. It disappears for everyone and can be brought back with restore_board. | Manage workspaces and boards | **`board`**, **`confirm`**, `workspace` |
| `restore_board` | Brings an archived board back. | Manage workspaces and boards | **`board`**, `workspace` |

## Lists

| Tool | What it does | Permission | Arguments |
|---|---|---|---|
| `create_lists` | Adds one or more lists at the end of a board, in the given order. | Change cards | **`board`**, `idempotency_key`, **`titles`**, `workspace` |
| `rename_list` | Gives a list a new title. | Change cards | **`board`**, **`list`**, **`title`**, `workspace` |
| `move_list` | Moves a list on its board. | Change cards | **`board`**, **`list`**, `other_list`, **`position`**, `workspace` |
| `archive_list` | Archives a list with its cards; restore_list brings it back. | Change cards | **`board`**, **`list`**, `workspace` |
| `restore_list` | Brings an archived list back. | Change cards | **`board`**, **`list`**, `workspace` |

## Cards

| Tool | What it does | Permission | Arguments |
|---|---|---|---|
| `create_card` | Creates one card with everything it should start with. Check with search_cards first when it might already exist. Everything is checked before anything is created. | Change cards | **`board`**, `checklists`, `create_missing_labels`, `description`, `due`, `idempotency_key`, `labels`, `links`, `list`, `members`, `priority`, `reminder_minutes`, `start`, `timezone`, **`title`**, `workspace` |
| `create_cards` | Creates up to 50 cards on one board, each with its own description, labels, members, dates and checklists. All cards are checked first: if one is wrong, none is created. Then each card is created on its own, and the answer lists every card's result. | Change cards | **`board`**, **`cards`**, `create_missing_labels`, `idempotency_key`, `list`, `skip_existing_titles`, `timezone`, `workspace` |
| `update_card` | Changes a card's title, description, priority, completion, labels, members or dates. What you leave out stays as it is. Use move_cards to move it. | Change cards | `add_labels`, `add_members`, `append_description`, `board`, **`card`**, `clear_due`, `clear_start`, `completed`, `description`, `due`, `expected_version`, `priority`, `reminder_minutes`, `remove_labels`, `remove_members`, `start`, `timezone`, `title`, `workspace` |
| `update_cards` | Changes up to 50 cards, each in its own way or all in the same way (`all`). Everything is checked first; then each card is changed on its own, and the answer lists every card's result. | Change cards | `all`, `board`, **`cards`**, `timezone`, `workspace` |
| `move_cards` | Moves up to 50 cards to a list, in the given order, on the same board or on another board of the same workspace. On another board, labels are matched by name, people who can't see it are unassigned, and values of the old board's custom fields are removed for good. | Change cards | `board`, **`cards`**, `other_card`, `position`, `to_board`, **`to_list`**, `workspace` |
| `duplicate_card` | Copies a card within its board, with its description, labels, priority, checklists (unticked) and custom fields. Members, dates, files, comments and links to other cards are not copied. | Change cards | `board`, **`card`**, `idempotency_key`, `title`, `to_list`, `workspace` |
| `archive_cards` | Archives up to 50 cards: they leave the board but nothing is lost. restore_card brings one back. | Change cards | `board`, **`cards`**, `workspace` |
| `restore_card` | Brings an archived card back. Find archived cards with search_cards and archived: true. | Change cards | **`card`**, `to_list`, `workspace` |

## Labels

| Tool | What it does | Permission | Arguments |
|---|---|---|---|
| `create_label` | Adds a label to a board. | Change cards | **`board`**, `color`, `idempotency_key`, **`name`**, `workspace` |
| `update_label` | Changes a label's name or colour everywhere it is used. | Change cards | **`board`**, `color`, **`label`**, `name`, `workspace` |

## Checklists

| Tool | What it does | Permission | Arguments |
|---|---|---|---|
| `add_checklist` | Adds a checklist, with its items, to a card. | Change cards | `board`, **`card`**, `idempotency_key`, `items`, `timezone`, **`title`**, `workspace` |
| `rename_checklist` | Gives a checklist a new title. | Change cards | `board`, **`card`**, **`checklist`**, **`title`**, `workspace` |
| `add_checklist_items` | Adds up to 100 items at the end of a checklist, each optionally with a responsible person and its own deadline. | Change cards | `board`, **`card`**, `checklist`, `idempotency_key`, **`items`**, `timezone`, `workspace` |
| `update_checklist_items` | Ticks items off, reopens or rewords them, assigns people and sets deadlines, for up to 100 items of one card. | Change cards | `board`, **`card`**, **`items`**, `timezone`, `workspace` |

## Comments and attachments

| Tool | What it does | Permission | Arguments |
|---|---|---|---|
| `add_comment` | Comments on a card as the person this token belongs to. To notify someone write @[Name](user:their-id). | Change cards | `board`, **`card`**, `idempotency_key`, `reply_to`, **`text`**, `workspace` |
| `update_comment` | Rewords one of the person's own comments. | Change cards | `board`, **`card`**, **`comment`**, **`text`**, `workspace` |
| `add_link_attachment` | Attaches a web link to a card: a pull request, commit, branch, issue, document or design. | Change cards | `board`, **`card`**, `idempotency_key`, `name`, **`url`**, `workspace` |
| `add_file_attachment` | Attaches a small file (up to 1 MB) whose content you send here, as text or base64. Paths on your computer aren't read. | Change cards | `base64`, `board`, **`card`**, `content_type`, `idempotency_key`, **`name`**, `text`, `workspace` |

## Templates and automation

| Tool | What it does | Permission | Arguments |
|---|---|---|---|
| `create_from_template` | Creates a card (needs `board`) or a board from a template. A board also needs the token's right to manage boards. | Change cards | `board`, `idempotency_key`, `list`, **`template`**, `timezone`, `title`, `with_cards`, `workspace` |
| `run_card_button` | Presses one of a board's automation buttons, as the person this token belongs to, and reports what really happened. The button's own conditions apply: when they don't fit, nothing changes and the answer says so. | Run automation buttons | `board`, **`button`**, `card`, `idempotency_key`, `workspace` |

## Delete for good

| Tool | What it does | Permission | Arguments |
|---|---|---|---|
| `delete_label` | Deletes a label and takes it off every card. | Delete for good | **`board`**, **`confirm`**, **`label`**, `workspace` |
| `delete_checklist` | Deletes a checklist with all its items. | Delete for good | `board`, **`card`**, **`checklist`**, **`confirm`**, `workspace` |
| `delete_checklist_item` | Deletes one checklist item. To mark it done, use update_checklist_items instead. | Delete for good | `board`, **`card`**, **`confirm`**, **`item`**, `workspace` |
| `delete_comment` | Deletes a comment the person may delete: their own, or any on boards they manage. | Delete for good | `board`, **`card`**, **`comment`**, **`confirm`**, `workspace` |
| `delete_attachment` | Deletes a file or link from a card. | Delete for good | **`attachment`**, `board`, **`card`**, **`confirm`**, `workspace` |
