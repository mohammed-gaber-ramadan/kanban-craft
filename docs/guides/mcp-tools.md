# MCP tools

All 86 tools of `POST /mcp`, written from the server's own catalogue (`crates/tc-http/src/mcp/catalog.rs`). A test fails when this page and the server differ; to rewrite the page, run `TC_UPDATE_DOCS=1 cargo test -p tc-http --lib the_guide_lists`.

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
| `get_card` | Everything about one card: description, members, labels, dates, custom fields, checklists with item ids, related and duplicate cards, what it waits for, attachments, the newest comments, and its web address. | Read | `board`, **`card`**, `comments`, `workspace` |
| `list_card_activity` | What changed on one card, newest first. | Read | `board`, **`card`**, `limit`, `workspace` |
| `list_deadlines` | Overdue and upcoming deadlines of open cards and checklist items, soonest first. | Read | `board`, `days`, `limit`, `member`, `overdue`, `timezone`, `workspace` |
| `get_my_work` | Open cards and checklist items assigned to the person this token belongs to, soonest deadline first. | Read | `limit`, `workspace` |
| `list_card_buttons` | The automation buttons of a board: what each one does and its conditions. Run one with run_card_button. | Read | **`board`**, `workspace` |
| `list_templates` | Card and board templates: built-in ones, the workspace's, and the person's own. Use one with create_from_template. | Read | `kind`, `workspace` |
| `get_template` | One template: who may use it and what is in it. | Read | **`template`**, `workspace` |
| `search_content` | Looks for words in board names, cards, comments, names of attachments and checklist items, in everything the person can see. For cards by their properties use search_cards or filter_cards. | Read | `limit`, **`query`**, `workspace` |
| `list_saved_filters` | The saved filters of a board: the person's own and the shared ones, with their conditions. | Read | **`board`**, `workspace` |
| `filter_cards` | The cards of a board that fit a saved filter, or conditions you give: the same filters and sorting as on the website, with pages. | Read | **`board`**, `conditions`, `limit`, `offset`, `saved_filter`, `sort`, `sort_field`, `timezone`, `workspace` |
| `list_automations` | The automations of a board in words: what starts each one, its conditions, what it does, and whether it is on. | Read | **`board`**, `workspace` |
| `list_automation_runs` | When the automations of a board ran and what came of it, newest first. | Read | `automation`, **`board`**, `limit`, `workspace` |
| `list_archived` | The archived lists and cards of a board. restore_list and restore_card bring them back. | Read | **`board`**, `limit`, `workspace` |
| `get_import_status` | How an import started with start_card_import or start_workspace_import is doing: waiting for a file or for the person, done, declined, or what is wrong with the file. | Read | **`import_id`** |

## Workspaces and boards

| Tool | What it does | Permission | Arguments |
|---|---|---|---|
| `create_workspace` | Creates a workspace owned by the person this token belongs to. | Manage workspaces and boards | `description`, `idempotency_key`, **`name`** |
| `update_workspace` | Changes a workspace's name or description. | Manage workspaces and boards | `description`, `name`, `workspace` |
| `create_board` | Creates a board, optionally with its first lists and labels, ready for create_cards. | Manage workspaces and boards | `description`, `idempotency_key`, `labels`, `lists`, `private`, **`title`**, `workspace` |
| `update_board` | Changes a board's name or description. | Manage workspaces and boards | **`board`**, `description`, `title`, `workspace` |
| `archive_board` | Archives a board with everything on it. It disappears for everyone and can be brought back with restore_board. | Manage workspaces and boards | **`board`**, **`confirm`**, `workspace` |
| `restore_board` | Brings an archived board back. | Manage workspaces and boards | **`board`**, `workspace` |
| `copy_board` | Makes a new board from an existing one in the same workspace: its lists, labels, custom fields, looks and settings, and what else you include. Up to 500 cards. Automations, comments, history and people of the board don't come along. The answer says what couldn't be copied. | Manage workspaces and boards | **`board`**, `idempotency_key`, `include`, `leave_out`, `private`, `timezone`, `title`, `workspace` |
| `create_custom_field` | Adds a custom field to a board. Fill it in with set_card_fields. | Manage workspaces and boards | **`board`**, `idempotency_key`, **`kind`**, **`name`**, `normally`, `options`, `show_on_cards`, `workspace` |
| `update_custom_field` | Renames a custom field, adds or renames dropdown options, or changes what new cards start with. Taking an option away is done on the website, because cards may use it. | Manage workspaces and boards | `add_options`, **`board`**, **`field`**, `name`, `normally`, `rename_options`, `show_on_cards`, `workspace` |
| `start_workspace_import` | Prepares the import of a Kanban Craft export file (.zip or .json) as a new workspace. You get a page for the person, who sees what the file holds and starts the import there, and an address you may send the file to if they gave it to you. Nothing is merged into existing workspaces, and imported automations are off. Never give a path or web address of a file. | Manage workspaces and boards | none |

## Lists

| Tool | What it does | Permission | Arguments |
|---|---|---|---|
| `create_lists` | Adds one or more lists at the end of a board, in the given order. | Change cards | **`board`**, `idempotency_key`, **`titles`**, `workspace` |
| `rename_list` | Gives a list a new title. | Change cards | **`board`**, **`list`**, **`title`**, `workspace` |
| `move_list` | Moves a list on its board, or with its cards to the end of another board of the same workspace. On another board, labels are matched by name, people who can't see it are unassigned, and values of the old board's custom fields are removed for good. | Change cards | **`board`**, **`list`**, `other_list`, **`position`**, `to_board`, `workspace` |
| `copy_list` | Copies a list with its open cards (texts, dates, labels, checklists and members who can see the board) to the end of the same or another board of the workspace. | Change cards | **`board`**, `idempotency_key`, **`list`**, `title`, `to_board`, `workspace` |
| `sort_list` | Puts the cards of a list in order, for everyone. | Change cards | **`board`**, **`by`**, **`list`**, `workspace` |
| `set_list_limit` | Sets how many cards a list should hold at most, or takes the limit away. Needs the board's list limits extension. | Change cards | **`board`**, **`limit`**, **`list`**, `workspace` |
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
| `duplicate_card` | Copies a card within its board, with its description, labels, priority, checklists (unticked) and custom fields. Members, dates, files and links to other cards come along when you include them; comments never do. | Change cards | `board`, **`card`**, `idempotency_key`, `include`, `leave_out`, `title`, `to_list`, `workspace` |
| `archive_cards` | Archives up to 50 cards: they leave the board but nothing is lost. restore_card brings one back. | Change cards | `board`, **`cards`**, `workspace` |
| `restore_card` | Brings an archived card back. Find archived cards with search_cards and archived: true. | Change cards | **`card`**, `to_list`, `workspace` |
| `add_card_link` | Links two cards of the same workspace, also on different boards: as related, or one as a duplicate of the other. It only connects them: duplicate_card makes a copy, and set_card_dependency says that one waits for the other. | Change cards | `board`, **`card`**, `other_board`, **`other_card`**, **`relation`**, `workspace` |
| `remove_card_link` | Takes the related or duplicate link between two cards away. The cards stay. | Change cards | `board`, **`card`**, `other_board`, **`other_card`**, `workspace` |
| `set_card_dependency` | Says that one card waits for another, or no longer does. Needs the board's Dependencies extension. | Change cards | `board`, **`card`**, **`direction`**, `other_board`, **`other_card`**, `remove`, `workspace` |
| `set_card_fields` | Fills in or empties custom fields of a card. get_board lists the fields. | Change cards | `board`, **`card`**, **`values`**, `workspace` |
| `set_card_extras` | Sets what a board's extensions add to a card: the time estimate, repeating, the person's vote, or a location. Each needs its extension. | Change cards | `board`, **`card`**, `clear_location`, `estimate_minutes`, `location`, `repeat`, `stop_repeating`, `vote`, `workspace` |
| `log_time` | Adds time the person spent on a card. Needs the board's time tracking extension. | Change cards | `board`, **`card`**, `date`, `idempotency_key`, **`minutes`**, `note`, `workspace` |
| `start_card_import` | Prepares an import of cards from a CSV file into a board. You get a page for the person, who matches the columns, sees what would be added, left out or is wrong, and starts the import there. Send small files as csv_text, use the upload address you get, or let the person pick the file on the page. Never give a path or web address of a file. | Change cards | **`board`**, `csv_text`, `file_name`, `list`, `workspace` |
| `save_filter` | Saves a filter of a board for the person, or for everyone who can see the board. | Change cards | **`board`**, **`conditions`**, `idempotency_key`, **`name`**, `preferred`, `shared`, `workspace` |
| `update_filter` | Renames a saved filter, replaces its conditions, or shares or stops sharing it. | Change cards | **`board`**, `conditions`, `name`, `preferred`, **`saved_filter`**, `shared`, `workspace` |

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
| `checklist_item_to_card` | Makes a card of a checklist item and links the two: the item is ticked when the card is complete. Asked again for the same item, you get the same card. | Change cards | `board`, **`card`**, `idempotency_key`, **`item`**, `keep_assignee`, `keep_done`, `keep_due`, `title`, `to_list`, `workspace` |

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
| `create_from_template` | Creates a card (needs `board`) or a board from a template. A board also needs the token's right to manage boards. | Change cards | `board`, `idempotency_key`, `list`, `private`, **`template`**, `timezone`, `title`, `with_attachments`, `with_cards`, `with_dates`, `with_members`, `workspace` |
| `save_template` | Saves a card or a board as a template, for the person alone or for the workspace. Automations and comments don't go in. | Change cards | `board`, `card`, `category`, `description`, `idempotency_key`, `include`, `leave_out`, **`name`**, `shared`, `workspace` |
| `update_template` | Changes a template's name, description or category, or who can use it. | Change cards | `category`, `description`, `name`, `shared`, **`template`**, `workspace` |
| `run_card_button` | Presses one of a board's automation buttons, as the person this token belongs to, and reports what really happened. The button's own conditions apply: when they don't fit, nothing changes and the answer says so. | Run and prepare automations | `board`, **`button`**, `card`, `idempotency_key`, `workspace` |
| `create_automation` | Writes an automation for a board. It stays off: nothing happens until the person turns it on themselves (set_automation_enabled asks them). Show them what it says it will do. | Run and prepare automations | **`board`**, **`do`**, `idempotency_key`, **`name`**, `only_if`, **`when`**, `workspace` |
| `update_automation` | Changes an automation. What you leave out stays; `do` and `only_if` replace all there is. When the automation is on, the person has to approve the change first. | Run and prepare automations | `approval_id`, **`automation`**, **`board`**, `do`, `name`, `only_if`, `when`, `workspace` |
| `test_automation` | Tries an automation out and says what it would do, without changing or sending anything. | Run and prepare automations | **`automation`**, **`board`**, `card`, `workspace` |
| `set_automation_enabled` | Asks the person to turn an automation on or off. They see what it does and approve it in Kanban Craft; only then does the same call with `approval_id` do it. | Run and prepare automations | `approval_id`, **`automation`**, **`board`**, **`enabled`**, `workspace` |

## Delete for good

| Tool | What it does | Permission | Arguments |
|---|---|---|---|
| `delete_label` | Deletes a label and takes it off every card. | Delete for good | `approval_id`, **`board`**, **`confirm`**, **`label`**, `workspace` |
| `delete_checklist` | Deletes a checklist with all its items. | Delete for good | `approval_id`, `board`, **`card`**, **`checklist`**, **`confirm`**, `workspace` |
| `delete_checklist_item` | Deletes one checklist item. To mark it done, use update_checklist_items instead. | Delete for good | `approval_id`, `board`, **`card`**, **`confirm`**, **`item`**, `workspace` |
| `delete_comment` | Deletes a comment the person may delete: their own, or any on boards they manage. | Delete for good | `approval_id`, `board`, **`card`**, **`comment`**, **`confirm`**, `workspace` |
| `delete_attachment` | Deletes a file or link from a card. | Delete for good | `approval_id`, **`attachment`**, `board`, **`card`**, **`confirm`**, `workspace` |
| `delete_custom_field` | Deletes a custom field with everything entered in it. | Delete for good | `approval_id`, **`board`**, **`confirm`**, **`field`**, `workspace` |
| `delete_filter` | Deletes a saved filter. Cards don't change. | Delete for good | `approval_id`, **`board`**, **`confirm`**, **`saved_filter`**, `workspace` |
| `delete_template` | Deletes a template. Boards and cards made from it stay. | Delete for good | `approval_id`, **`confirm`**, **`template`**, `workspace` |
| `delete_automation` | Deletes an automation with its run history. | Delete for good | `approval_id`, **`automation`**, **`board`**, **`confirm`**, `workspace` |
