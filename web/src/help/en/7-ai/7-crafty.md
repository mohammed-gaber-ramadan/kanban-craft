---
title: Crafty, the Smart Assistant
summary: Ask about a board or about all your projects, get an analysis, a recommendation or a text, and have cards added or changed. Crafty prepares, you confirm.
keywords: crafty smart assistant agent project agent ai chatbot chat claude chatgpt plan brief briefing summary analysis risk workload decide priority write status report add card create task move change checklist comment archive action confirm examples prompt question credits limit usage organization personal across boards workspaces scope home my work sources management stand-up
---
Crafty is the assistant on your boards. It knows the board you have open, answers in your words, and prepares changes for you to confirm. From **Home** and **My work** it looks [across your boards](help:crafty#across). Crafty is optional: everything else works without it.

## Open Crafty

Open a board and choose **Ask Crafty** in its corner, or in the **Board menu**. The numbers at the top are counted by Kanban Craft itself, so they are always there.

![Crafty beside a board, with its numbers and the kinds of questions](crafty.webp)

To answer questions, Crafty needs an AI service. There are two ways, and you may have one or both:

- [**Organization Claude**](help:organization-claude): your administrator switched it on for the workspace. You need nothing of your own.
- **My ChatGPT plan**: you [connect your own plan](help:crafty#connect-your-chatgpt-plan).

If you have both, you choose **Who answers**. Neither ever steps in for the other.

## What you can ask

Under **What you can ask**, choose a kind of question, then an example. It goes into the box, and you can change it before you send it.

| Kind | What you get | For example |
|---|---|---|
| **Find** | Cards and facts, without searching | *What is assigned to me, and when is it due?* |
| **Analyse** | How the work is going | *Compare how much work each person has, in a table.* |
| **Decide** | A recommendation with its reasons | *We can finish only three cards this week. Which ones?* |
| **Write** | A text you can copy | *Write a short status update for my manager.* |
| **Do** | A change, ready to confirm | *Move all finished cards to the last list.* |

Two buttons need no typing. **Brief me on this board** says where things stand, what is late or blocked, and what comes next. **What needs my attention today?** starts with what is assigned to you.

After an answer, go on asking: *Why?*, *Only the ones for Priya*, *Make it shorter*. Under **Ask next**, Crafty suggests questions that fit.

Cards in an answer have a short name such as `C3`. Choose it to open the card. An answer can be wrong, so look at the cards before you decide something.

## Let Crafty do something

Say what you want in your own words:

```prompt
Add a card “Call the printer” to To do: high priority, for me, due Friday at 15:00. In the description: ask for the price of 500 flyers. Add a checklist with the steps.
```

1. Crafty shows the change as a card, with everything in it: title, list, dates, people, checklists.
2. Read it. Until now, nothing on your board has changed.
3. Choose **Confirm** to do it, or **Not now** to leave it. With several changes, one button confirms them all.
4. Choose the card’s name in the result to open it.

![A card that Crafty prepared, waiting for Confirm](crafty-confirm.webp)

Something isn’t right? Say so, such as *Make it Thursday, and assign it to Omar*, and Crafty prepares it anew.

### What Crafty can do

| About | Crafty can prepare |
|---|---|
| New cards | One card with its description, labels, people, priority, start, due date and checklists, or many cards at once, for example from your notes |
| Cards you have | Change the title, description, dates, priority, people and labels, mark them as completed, move, copy or archive them. One card, or many together |
| Checklists | Add a checklist or items, change items, tick them off |
| Comments and links | Write a comment, attach a web address |
| How cards belong together | Link related cards and duplicates, say which card waits for another |
| Lists and labels | Add, rename and sort lists, add labels |

More examples:

```prompt
Turn these notes into cards in To do: book the room, invite the speakers (Ana, by Friday), order lunch for 20.
```

```prompt
Set the overdue cards to urgent, and comment on each one that it needs a new date.
```

```prompt
Break the card about the website launch down into a checklist, and assign the items to the people who fit best.
```

### What it can’t do

- Do anything without your click. Nor can a text on a card make it do something.
- Delete anything for good. It offers to archive instead.
- Invite people, change settings, automations or custom fields, or change other boards than the open one.
- More than you may do yourself. If you can only view a board, Crafty answers questions but prepares no changes.

What it did for you is in the history of the card under your name, with “via Crafty”. A prepared change can be confirmed for 30 minutes, once.

## Across

On **Home** and **My work**, the box at the top asks Crafty about several boards at once: *Which projects need management attention, and why?* or *What is blocking my work?* Write a question, or choose one of those below the box.

![An answer about several projects, with its sources](crafty-across.webp)

Across boards, Crafty only reads. It can’t add, change or move anything there. If you ask for a change, it names the boards, and one click opens the one you want. There, Crafty prepares the change and you confirm it as always.

### Choose what it is about

Above the conversation you see the scope. On Home it is **Everything I can open**, on My work it is **My work**, with the workspace you chose there. Select it to change it:

![Choosing workspaces, boards and which cards](crafty-scope.webp)

- **Only what is assigned to me**, or **Everybody’s work**.
- Whole workspaces, or single boards. **Find a workspace or board** helps when there are many.
- **Which cards**: by **Due date**, **Priority**, or **Only blocked cards**.

Then choose **Use this**. Another scope starts a new conversation, and nothing of the old one goes along. The scope isn’t saved: the next time you start from the page’s own.

Crafty sees only boards you can open yourself. If a board is closed to you while you talk about it, the conversation ends.

### Sources

Below an answer, **Sources** lists the cards, checklist items, boards and workspaces it names. Choose one to open it. The conversation waits: **Back to your conversation** brings it back.

Numbers such as *3 overdue* are counted by Kanban Craft. What to make of them is Crafty’s opinion, and can be wrong. Ask *What supports this?* to see the cards behind an answer.

### What is sent across boards

With each question: the numbers of the boards in the scope, and the cards that matter most with titles, lists, dates, priorities, labels, estimates, logged time and the names of people on them. Your checklist items, what was completed in the last 14 days and what changed since yesterday go along.

Never sent are descriptions, comments, files, email addresses, custom fields, and boards you can’t open or didn’t choose. **Crafty’s settings** show which boards it is about and how many cards don’t fit. Your very first question isn’t sent until you have seen this and choose to send it.

With **Organization Claude**, only workspaces your administrator allowed are sent. The others are named as left out. A question about many workspaces counts as one question.

Prefer no AI? The [reports](help:my-work#reports) on the same pages are written by Kanban Craft itself.

## Crafty’s settings

Choose **Crafty’s settings** at the top of the window to decide **Who answers** and **What is sent**, and to go to the setup of each connection with its test. Your choices are saved on this device. **New conversation** starts afresh, and **Wide window** makes room for tables.

## What is sent

Only when you ask something, and only to who answers: Anthropic for **Organization Claude**, OpenAI for **My ChatGPT plan**. These go along:

- The board’s cards with titles, lists, dates, priorities, labels, the names of people on them, open checklist items, and links such as related cards and duplicates.
- The names of the board’s lists, labels and people, so that Crafty can use them in a change.
- Descriptions and comments only if you tick **Also send descriptions** or **Also send the latest comments**.

It is only what you can see yourself. Files, members’ email addresses and custom fields are never sent. What looks like a password or a key is replaced, but don’t rely on that: a secret doesn’t belong on a card. **See exactly what is sent** shows every word of the board’s data before you ask.

A conversation is kept for half an hour after its last question. On a board it ends when you leave the board; across boards, when you choose **End this conversation** or reload the page. Signing out or disconnecting ends both. It is never saved.

## Connect your ChatGPT plan

You need ChatGPT Plus or Pro, and a browser on the same computer Kanban Craft runs on: OpenAI offers personal plans only to apps on their user’s own computer. OpenAI decides whether an account may be used this way.

1. Open your account menu, choose **My account**, then **AI connections**.
2. Under **Use my ChatGPT plan**, read what it means and decide about credits (see below).
3. Choose **Continue with ChatGPT**, and sign in at OpenAI. Allow the use of your plan there. Signing in alone isn’t enough.
4. Back in Kanban Craft, choose **Got it**.

**Test connection** shows whether it works, which model answers and how long it took, without using anything of your plan. You keep signing in to Kanban Craft with your own password as before.

To end it, choose **Disconnect** on the same page. An answer that is coming in stops, and Kanban Craft tells OpenAI to end the sign-in. If OpenAI doesn’t confirm it, the page says so. Then remove Kanban Craft in ChatGPT’s settings, too.

### Limits and credits

With **Organization Claude**, your organization pays, and your administrator sets how many questions each person has a day. The administrator sees how much you ask, not what.

With your own plan, questions count towards its limits, together with ChatGPT itself and other apps that use it. Kanban Craft can’t see how much is left. **Manage usage** opens OpenAI’s page about it. If you bought credits at OpenAI and allowed their use there, a question may use them. OpenAI doesn’t tell apps when that happens, so Crafty sends nothing until you accept it. To be safe, switch the use of credits off in ChatGPT’s settings.

When a limit is reached, the answer stops. Nothing is sent again on its own, and nothing else is used instead.

### Who can use your plan

Only you. Nobody else on the board, no workspace owner and no administrator can see, test or use your connection. An administrator can switch the feature off for everyone. The sign-in is stored encrypted on the computer Kanban Craft runs on. Whoever controls that computer could still get at it. If it isn’t yours, don’t connect your plan there.

## When something doesn’t work

| What you see | What to do |
|---|---|
| Crafty asks you to connect your ChatGPT plan | Connect it, or ask your administrator to switch on **Organization Claude** for this workspace |
| A prepared change can’t be offered, because a list, label or person isn’t on this board | Say the name as it is on the board, or add it first |
| A prepared change isn’t there any more | It was made already, or half an hour has passed. Ask again |
| A workspace is named as left out | **Organization Claude** isn’t allowed there. Ask your administrator, or choose **My ChatGPT plan** if you have it |
| **What you can open has changed, so the last conversation was closed.** | You left a workspace, or a board was closed to you. Ask again; the answer covers what you can open now |
| **You’ve reached the usage limit of your ChatGPT plan.** | Wait, or look at **Manage usage** |
| **Your sign-in at OpenAI has ended. Connect your plan again under My account.** | Connect again |
| **OpenAI doesn’t offer this for your ChatGPT account or plan.** | This can’t be changed from Kanban Craft |
| **This ChatGPT account is already connected to another person’s account here. It has to be disconnected there first.** | Each ChatGPT account belongs to one person here |
| **You opened Kanban Craft from another computer or through a tunnel. Personal plans work only in a browser on the computer it runs on.** | Use the browser on that computer |
