# ADR-0038: Search looks inside cards, filters can be shared, and boards can be reused

- Status: Implemented in v0.5.0 Alpha.
- Date: 2026-12-28

## Context
Search knew titles and descriptions. A saved filter belonged to one person. Board templates existed on the server but couldn't be made
on screen, and a copied card held little more than its title. The approved scope asks for all four, without a second search, filter or
template system.

## Decision
**Search**
- The same search box and the same address also look in comments, file names and checklist items. A card comes up once, with the best
  place it matched and how many more there are. Choosing it opens the card at that place.
- Row-level security decides what is searched, as before. Nothing is indexed outside the database, and file contents are not read.

**Filters**
- "Blocked", "blocking", "related", "duplicate", "linked at all" and "not linked" join the filters there already are.
- A saved filter can be shared with its board. It stores what to look for, never cards, so everyone sees only what they may see.
  Only its owner changes it; others keep a copy. It goes when its owner's account is deleted, and it isn't exported.

**Board templates**
- A template is a snapshot in the existing `templates` table. It holds no ids of cards or lists; links between its cards are numbers
  that count through its lists.
- Three choices: structure, structure and cards, or "Customize". Members, dates and attachments go in only when ticked there. Comments,
  history, archived items and automations never do.
- Using one checks everything again for the person who uses it: people who can't open the new board, files they can't open and
  extensions that are off are left out, counted and said.
- Dates are kept as distances from the earliest one, so a template made in March is still useful in June.
- The gallery gets previews (list titles, a few card titles, counts), not the whole content.

**Copies of cards**
- One function copies a card for the card menu, automations, repeating cards and AI assistants. Each part can be chosen on screen; the
  others use the plain default (description, labels, priority, unticked checklists, custom fields).
- Files are copied, not shared. Reminders and item deadlines that have passed are not copied, and a copied assignment is announced once.

## Not chosen
- A search server or a trigram index: under row-level security the planner can't use them safely, and the measured times don't need them.
- Templates that stay linked to their board: a change there would silently change other people's starting point.

## Consequences
- A template can hold up to 500 cards and 512 KB of text. Larger boards say how much was left out.
- Copying a card with "Members" or "Attachments" checks access for each of them, so it is slightly slower than a plain copy.
