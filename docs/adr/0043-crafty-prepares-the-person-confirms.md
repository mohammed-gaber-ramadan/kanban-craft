# ADR-0043: Crafty prepares changes, the person confirms them

Status: accepted for v0.6.0 Alpha (combined). Supersedes the read-only limit and the name "Project Agent" of
[ADR-0041](0041-project-agent-with-a-personal-chatgpt-plan.md) and [ADR-0042](0042-organization-claude-api.md); everything else in them stands.

## Context

The assistant inside a board could only answer. The product owner asked for a real feature with its own name that also takes actions, such as
adding a card with its details, and that shows people what it can be used for.

A board is written by many people, and some of its text comes from outside (imports, e-mail copied into cards). A model that reads it can be
talked into things by that text. Neither of the two services (Claude API, ChatGPT plan) offers the same tool calling, and an answer streams in as
plain text for both.

## Decision

**The name is Crafty**, with the descriptor "Kanban Craft Smart Assistant". The name appears in the button on every board, the window, the
history of a card ("via Crafty"), the help and the notes. Internal names (`agent` in addresses, tables and test ids) stay: migrations are never
edited, and nobody sees them.

**The model never runs anything.** For a change the person asked for, it writes one line, `@@ACTION {…}`, in its answer. The server

1. takes such lines out of the text before they reach the page,
2. checks them against a list of 19 tools that change cards, checklists, comments, links, lists and labels of *this* board,
3. replaces card references by ids, and refuses names this board doesn't have,
4. keeps the change in memory for the person, session, workspace and board for 30 minutes, and
5. sends the page what it would do.

The page shows it as a card with every detail, and **Confirm** or **Not now**. Only that click runs it, once, through the same tools and REST
handlers as assistants from outside (ADR-0029), with the person's own rights at that moment.

**Nothing that can't be undone.** Deleting, members, automations, settings, custom fields, whole boards and other boards are not on the list.
Archiving is. Who can only view a board gets answers and no changes.

**Examples in the product.** The first screen shows the board in numbers, two questions that need no typing, and examples for five uses: find,
analyse, decide, write, do. An example fills the box; it isn't sent until the person sends it.

**One place for the setup.** The window's settings hold who answers and what is sent, remembered per person on the device, and lead to the setup
of each connection. Testing a connection ends in a result card: whether it works, which model, how long, what it cost, and what to do next.

## Alternatives

- *Tool calling of each service.* Two mechanisms with different guarantees, and the ChatGPT way has none that fits. The text line works with both and
  is checked in one place.
- *Doing harmless changes without asking.* Then a sentence on a card could change the board. A click costs a second.
- *Approval pages as for outside assistants (ADR-0040).* Made for clients that Kanban Craft doesn't control. Here the page is ours.

## Consequences

- The names of the board's lists, labels and people now go along with each question, so that Crafty can use them. The page, the help and
  **See exactly what is sent** say so.
- A new kind of change needs an entry in `ALLOWED`, a line in the instructions, a label in `Actions.tsx` and a test.
- Prepared changes are lost when the server restarts. The person asks again.
- What a model prepares can be wrong in its content. The card shows all of it before anything happens.
- Verified with stand-ins for both services. The product owner has used Organization Claude live for questions; preparing changes with a live
  model hasn't been recorded yet.
