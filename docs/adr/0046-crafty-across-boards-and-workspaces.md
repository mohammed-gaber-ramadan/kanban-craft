# ADR-0046: Across boards, Crafty reads what the person may see, and only reads

Status: accepted for v0.7.0 Alpha. Builds on [ADR-0041](0041-project-agent-with-a-personal-chatgpt-plan.md), [ADR-0042](0042-organization-claude-api.md) and
[ADR-0043](0043-crafty-prepares-the-person-confirms.md).

## Context

Crafty knew one board: the one that was open. People who work on several asked the same thing everywhere: what is late, what blocks me, which project
needs me, and can somebody write that down for my manager. The answers are spread over workspaces that are strictly separate in the database, with
private boards, different roles, and AI services that are allowed in some workspaces and not in others.

## Decision

**Kanban Craft counts, the AI explains.** One read, `POST /api/me/overview`, works out every number: open, overdue, blocked, next 7 days, unassigned,
over the estimate, per board and for the person. Home, My work, the reports to copy and Crafty all use it, so they can't disagree. It needs no AI.
A model gets the finished numbers and is told never to count itself.

**What somebody may see is decided where it always is.** For each workspace the server opens a transaction in the person's own context, so row-level
security holds, and sends its boards through the same role check as the board page. There is no second set of rules, and no query that runs for several
workspaces at once. Administrators of the installation get nothing extra.

What goes to a service is what is left after all of this:

| Limit | Where |
|---|---|
| Member of the workspace, and may open the board | Every read |
| Chosen in the scope | Every read |
| The workspace is allowed for Organization Claude | Before anything is read for a question |
| The daily questions, budgets and concurrency of Organization Claude | Reserved before the request, as for a board |
| The person's own ChatGPT connection, on this computer | As on a board |

A card that waits for one outside of the choice says only that it does, not for what. If it waits for a card on a board the person can't open, it says
nothing, as on its own board. A chosen board that isn't there for the person (any more) is
counted as missing and never named. Asking about a board one can't open gets the same answer as asking about one that doesn't exist.

**The scope is part of the conversation.** Workspaces, boards, only mine, due date, priority, blocked. Nothing chosen means everything the person can
open, which grows and shrinks with their rights. Home starts with that, My work with what is assigned to them and the filters of the page. Another
scope, or another service, starts a new conversation, and nothing of the old one goes along. The scope isn't stored, in the browser or elsewhere: it
would name boards.

**Rights are looked at again** when a question is asked, every two seconds while an answer comes in, and when somebody comes back to a conversation.
Opening a source leads to the normal page, which does its own check. If a board that was covered is gone, the answer stops and the conversation ends.
Earlier answers may have quoted that board, so they leave the screen too.

**It only reads.** The server never looks for proposed changes in these answers, and no route would carry one out. Asked for a change, Crafty says so,
and the page offers the boards it is about; there, each change is confirmed as before. Changes across boards need a view of many effects, partial
failure and undo. That is a decision of its own.

**A source is a reference the server gave out.** Cards, checklist items, boards and workspaces get short names (`C3`, `I1`, `B2`, `W1`) per
conversation. The page makes links only of names that were in the data. Anything else a model writes stays plain text.

**Health is a rule, not a score.** It is for whole boards, not for a narrowed scope:

| State | When |
|---|---|
| Needs attention | An overdue card is urgent or high, or 3 or more are overdue, or a blocked card is overdue or due within 7 days |
| Keep an eye on it | Anything else is found: overdue, blocked, urgent or high without an owner, due before what it waits for, or nothing happened for 14 days |
| On track | There are open cards and nothing of this |
| Nothing open | No open cards |

Every reason is shown with its number. No percentages and no forecasts: the data doesn't support them. Workload is numbers of cards and estimates, with
the words that it measures nobody's performance.

**The suggested order is a rule too.** Of a person's own cards that aren't blocked: overdue 8 points, due today 6, due within 2 days 3, others wait for
it 3, urgent 3, high 2. The first five are shown with their reasons. Crafty may suggest another order and has to say why.

**One question is one question.** About three workspaces it takes one of the person's daily questions and one reservation of each budget. It is
recorded without a workspace and marked as about several (migration 24). The limits are those of the installation, so nothing can be split to get
around them. Workspaces are checked one by one; those that aren't allowed are left out, and the page names them for the person, who is a member there.

**What fits is limited, and it says so.** At most 80,000 characters go along, fewer when the administrator's limit for a question is
smaller (45,000 with the limits a new installation starts with): the numbers first, then the boards, the person's checklist items, what was
completed and changed, and the cards that matter most, each with its share of the room. What didn't fit is counted, in the data and on the page.

**Nothing happens by itself.** Opening Home or My work sends nothing. The first question ever waits beside what it would send. Crafty's code loads when
it is opened.

## Consequences

- Each workspace is one transaction with a fixed number of statements, three workspaces at a time. That is slower than one large query, and keeps
  the separation. Measured on one computer: about 1 second for 15,000 cards in 12 workspaces, 0.15 seconds for 3,000 in 6
  (`bench/results/across.json`).
- Archived cards aren't counted, not as completed either.
- "This week" begins on Monday. Days are those of the person's time zone.
- When a card was completed comes from its history.

## Left out

- Changes across boards, plans carried out in several steps, and undo.
- Briefings that are made or sent at set times.
- Saved scopes, and conversations that are kept.
- Descriptions and comments across boards. On one board they can be sent along.
- Budgets per workspace.
