# ADR-0040: A person's own approval, and import pages, for AI clients

Status: accepted (v0.6.0 Alpha Part 1)

## Context

Until v0.5.0 an AI client confirmed a removal by sending `confirm: true`. That
is the model's word, not the person's. Part 1 also gives clients automations
and imports, where a mistake keeps working or adds a lot at once.

## Decision

**Approvals.** Removing something for good, turning an automation on or off, and
changing one that is on answer with `approval_needed` and an address of this
installation. The person opens it, signed in, reads what would happen in words
the server wrote, and approves or declines. Only then does the *same* call with
`approval_id` do it.

- An approval counts for one person, one token, one tool and one exact set of
  arguments (SHA-256), and only while the things concerned are as they were
  shown (SHA-256 of their state). It ends after 15 minutes and is used once; a
  repeat gets the first result.
- `confirm: true` stays required, so existing clients fail in a way they already
  understand, but it no longer removes anything by itself.
- Tokens can't reach the approval pages: those need a browser session.
- Everything is checked again when it is carried out: the token, its scopes and
  workspaces, membership, role, and what the card or board is now.
- Archiving stays without an approval: it can be undone, by clients too.

**Import pages.** A client can start an import but never carry it out. It gets an
address for the person, and an upload address with a secret that works once, for
that import, for 30 minutes. The person maps columns, sees the preview and
starts the import with the website's own steps. No tool takes a path or an
address to fetch from. A workspace import always makes a new workspace with
automations off. Waiting imports are kept in memory; a restart ends them.

**One set of rules.** Tools call the website's own REST handlers in process. The
filter rules, which the browser applies itself, exist once more on the server;
both sides are tested against the same cases (`web/src/lib/filter-cases.json`).

**History.** A change made through a client keeps the name of the token or app
(`activities.via`), set per transaction by the server. People on the board see
"via …" next to the person's name.

## Consequences

- Clients that removed things with `confirm: true` alone now have to show the
  person an address. This is a deliberate, stricter contract.
- Members, roles, invitations, sign-in, tokens, retention, extensions, branding
  and account deletion remain things only a person does on the website.
