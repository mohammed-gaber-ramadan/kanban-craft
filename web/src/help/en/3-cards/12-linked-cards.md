---
title: Link cards that belong together
summary: Connect related cards, mark duplicates, and show which card waits for which.
keywords: link relate related relationship duplicate dependency depends blocks blocked blocker waiting predecessor connect preview original timeline
---
A card can point to other cards, also on other boards of the workspace. Cards without links look the same as before.

![The relationships of a card](relationships.webp)

## Link a card

1. Open the card, choose **Add**, then **Link card**.
2. Under **This card**, choose how the two belong together.
3. Type a part of the other card’s title and choose it.

| Choose | When | What happens |
|---|---|---|
| **is related to** | Both are about the same thing | Both cards show the link |
| **is a duplicate of** | The other card is the original | Both show it. Nothing is archived or merged |
| **has a duplicate** | This card is the original | The same, from the other side |
| **is blocked by** | The other card must be done first | This card shows **Blocked** until then |
| **blocks** | The other card has to wait for this one | The other card shows **Blocked** |

The last two are there when a board admin has switched on the extension [Dependencies and blockers](help:planning-extensions#dependencies-and-blockers).

Cards can’t wait for each other in a circle. Kanban Craft says so instead of saving the link.

## Look at a linked card

Choose it under **Relationships**. A small preview shows its board, list, state, people and the start of its description. **Open card** goes there.

## When a blocker is done

As soon as the card you wait for is complete, the members of the waiting card are told: “You can now continue”. If it still waits for others, the message says for how many. When the blocker is reopened, the message is taken back.

If you mark a card complete that still waits for others, you are asked first. It is a hint, not a lock.

## See links on the board’s views

On the [Timeline](help:six-views#timeline), a line connects linked cards. An arrow leads from a card to the one that waits for it, and is red when their dates don’t fit. Links of the other kinds are plain lines. They say that cards belong together and don’t affect dates. A list below the bars says the same in words, and names linked cards that have no line, for example because they have no dates.

In the [Table](help:six-views#table), a linked card has a small button under its title, such as *2 linked cards*. Choose it to see which ones, and how they belong together.

## When you move a card that others wait for

If you change dates on the Timeline and a waiting card would start too early, you are asked first:

- **Move them too** gives the waiting cards new dates, with the same length as before.
- **Only this card** leaves them. The line between them turns red.
- **Cancel** changes nothing.

Cards on other boards are never moved.

## Find linked cards

The [filter panel](help:filters#cards-that-belong-together) has **Relationships**: blocked cards, cards that block others, duplicates, related ones, and cards without any link.

## Remove a link

Choose the × beside it (**Remove link**). Both cards stay as they are.

> [!NOTE]
> You only see links to cards you may open. If a card is linked to one on a private board you aren’t on, you aren’t told about it.
