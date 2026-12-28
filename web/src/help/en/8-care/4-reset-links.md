---
title: Help someone who forgot their password
summary: For administrators. Make a reset link yourself, or let Kanban Craft send them by email.
keywords: reset link forgotten password administrator recovery command without email unlock
---
Without a mail server, Kanban Craft can’t send reset links. You make them, and that takes a minute.

![Password recovery in the instance administration](password-recovery.webp)

## Make a link

1. Whoever uses **Forgot password?** shows up in **Instance administration** under **Security activity**.
2. Make sure it is really that person, for example by calling them. Never trust a message alone.
3. On the computer Kanban Craft runs on, open its folder in the Explorer, type `powershell` in the address bar, and press <kbd>Enter</kbd>. Run this with their email address:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\admin.ps1 reset-link --email name@example.com
   ```

4. Give them the link directly: read it out, or send it in a private message, never to a group.

The link works once, for 30 minutes. A new one cancels the one before. It is shown only in that window and isn’t kept anywhere. The security activity notes that a link was made.

> [!WARNING]
> Whoever has the link can take over the account. The person chooses the password; you never need to know it.

If you forgot your own password, make yourself a link in the same way.

## The link has the wrong address

It starts with the address under **Links lead to**. People on other computers can’t open `localhost`. Enter the address they use in the file `.env`, and start Kanban Craft again:

```text
TC_PUBLIC_URL=https://kanban.example.com
```

## Let Kanban Craft send them

See [Set up a mail server](help:mail-server). It is optional. Everything else works without it.
