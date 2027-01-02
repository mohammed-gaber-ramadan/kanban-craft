# Administrator guide

For the person who runs an installation of Kanban Craft: accounts, forgotten passwords, the mail server, backups and restoring.
Everything here happens on the computer Kanban Craft runs on. There is no remote administration, on purpose. The same in
short steps is in the app: **Help Center → Care and troubleshooting**.

Open PowerShell in the folder of Kanban Craft: in the Explorer, type `powershell` into the address bar of that folder and press
Enter.

## Administrator of the installation

The first account is the administrator. Others can be added with `make-admin`. This is not the same as being an owner or admin of a
workspace: an administrator can't open workspaces of other people.

In the account menu, administrators find **Open registration** and **Instance administration** with:

| Page | What it shows |
|---|---|
| Security activity | Sign-ins, passwords, sessions, roles and integrations of every account. Names of workspaces you aren't in are left out. Also how long entries are kept: 180 days, or 30 to 3650 |
| Password recovery | Whether links are emailed or made by you, and the address they lead to |
| AI providers | [Organization Claude](#organization-claude-api) (disabled by default), a link to set up [Claude Desktop](claude-desktop.md), and the switch for personal ChatGPT plans with [Crafty](#crafty-and-personal-chatgpt-plans) |
| Backups and retention | [Back up](#backups), automatically if you like, check, download and [restore](#restore); and what every workspace [deletes automatically](#retention) |

## Administrator commands

```powershell
powershell -ExecutionPolicy Bypass -File scripts\admin.ps1 <command>
```

`admin.ps1` runs the program of this installation with this installation's settings. It works while Kanban Craft is running or
stopped; when it is stopped, the database runs only for that moment.

| Command | What it does | Changes data |
|---|---|---|
| `help` | Lists every command | No |
| `version` | Shows the version and the number of its migrations | No |
| `check-config` | Checks the settings in `.env`, the mail server's included. Sends nothing | No |
| `reset-link --email <address>` | Makes a link with which one person can choose a new password | Yes: it cancels the link before |
| `make-admin --email <address>` | Makes an existing account an administrator | Yes |
| `retention` | Shows the retention rules of every workspace, and what they would delete now | No |
| `check-data` | Compares every uploaded file with its size and checksum in the database | No |
| `after-restore [--end-integrations]` | Signs everybody out and cancels recovery links. `restore-db.ps1` does this by itself | Yes |

Exit codes, for scripts: **0** done · **1** failed, or `check-data` found a problem · **2** wrong use, nothing was done ·
**3** no account has that address.

## Forgotten passwords

### Without a mail server

1. The person chooses **Forgot password?** on the sign-in page. You see it in **Instance administration → Security activity**.
2. Make sure it is them, for example by calling. A message alone proves nothing.
3. Make the link:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\admin.ps1 reset-link --email name@example.com
   ```

   ```text
   Recovery link (works once, for 30 minutes):

   http://localhost:8787/#/reset-password/<a long random text>

   Send it only to the person whose account it is, in private: in person, by phone
   or in a direct message, never in a group. Making another link cancels this one.
   ```

4. Give it to that person only. They choose the password; you never need to know it.

The link is shown only in this window. It is not in the database (only a hash is), not in the log, and not in the security activity,
which notes only that a link was made. PowerShell doesn't keep what a program printed, unless you redirect it to a file: don't.

If you are the administrator and forgot your own password, do the same for yourself.

The link starts with `TC_PUBLIC_URL` from `.env`, or else with the first address of `TC_ALLOWED_ORIGINS`.

### With a mail server (optional)

Add to `.env` and start Kanban Craft again:

```text
TC_PUBLIC_URL=https://kanban.example.com
TC_SMTP_HOST=smtp.example.com
TC_SMTP_SECURITY=starttls
TC_SMTP_USERNAME=kanban@example.com
TC_SMTP_PASSWORD=<the password, or an app password of your provider>
TC_MAIL_FROM=Kanban Craft <kanban@example.com>
```

| Setting | Values |
|---|---|
| `TC_SMTP_SECURITY` | `starttls` (default, port 587), `tls` (port 465), `none` only for a mail server on this computer. There is no way to send unencrypted over a network |
| `TC_SMTP_PORT` | Only for other ports |
| `TC_SMTP_USERNAME`, `TC_SMTP_PASSWORD` | Both or neither |
| `TC_SMTP_PASSWORD_FILE` | The name of a file with the password, instead of the password |
| `TC_RATE_RESET_PER_HOUR_IP`, `TC_RATE_RESET_PER_HOUR_ACCOUNT` | How often a link can be asked for: 20 from one network address, 5 for one account |

Check the settings with `check-config`, then try it with your own account. Only recovery links are ever sent. If a message can't be
sent, the person sees the same neutral page, the security activity says so, and the reason is in `.data\app.log`, without the link.
You can still make a link by hand.

## Accounts

- **Someone leaves:** remove them from each workspace. They see nothing there from that moment, and their tokens don't reach it.
  They can delete their account themselves under **My account → Privacy and data**.
- **The only administrator wants to leave:** make somebody else an administrator first. The page refuses until then.
- **The only owner of a workspace wants to leave:** they hand it over first. Kanban Craft never picks somebody.
- Accounts of others can't be deleted or blocked by an administrator yet. An email address can't be changed yet.
- **What stays after a deletion:** cards, comments, files and history on shared boards, as from *Former member*; whatever people typed
  into texts or files; and copies in older backups. Delete old backups if they must not contain that person any more.

## Retention

Owners and admins set it in their workspace's settings. You can't turn it on for them, but you see all rules, and what would be
deleted now, under **Instance administration → Backups and retention**. (`scripts\admin.ps1 retention` prints the same.)

It needs the background worker: with `TC_AUTOMATION_WORKER=false` in `.env`, neither automations nor retention run.

## Backups

Under **Instance administration → Backups and retention**, choose **Back up now**, or let **Automatic backups** make one every day or week and keep as many
as you say. The list shows what each holds and whether it can be loaded, with buttons to restore, download, check and delete it. Copy one to another
disk now and then: **Download** makes one ZIP of it.

The page is there when Kanban Craft runs on Windows from its own folder with its own database. `TC_BACKUPS=false` in `.env` switches it off;
`TC_BACKUP_HOME` names the program's folder if the server isn't started in it ([ADR-0044](../adr/0044-backups-from-the-app.md)). The rest of this section is
what happens behind it, and how to do it from PowerShell.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup-db.ps1
```

Kanban Craft can keep running. The script writes three files into `.data\backups`, loads the backup into a temporary database, compares
every table with the original, and removes the temporary one. The start launcher does the same by itself before an upgrade.

| File | Content |
|---|---|
| `<database>-<date>-<time>.dump` | The database: every workspace, account and setting inside the app |
| `….attachments.zip` | The uploaded files |
| `….json` | Date, number of migrations, rows of each table, and SHA-256 checksums of the other two |

| Option | For |
|---|---|
| `-Label <word>` | Adds a word to the names, such as `before-holidays` |
| `-OutDir <folder>` | Writes somewhere else, for example to another disk |
| `-NoVerify` | Leaves the check out. Not recommended |

**Not in a backup:** `.env` (database passwords, addresses, mail settings), the ChatGPT tunnel of this computer, and the encryption key and sealed credentials in `.data\ai` (personal ChatGPT connections and the Organization Claude API key). Keep a copy of `.env` separately if you have changed it.

**Keep backups private.** They contain every board, email addresses, and passwords as Argon2id hashes. They are not encrypted; put them on
an encrypted disk or into an encrypted archive if others can reach them.

An [export](workspace-export.md) is something else: one workspace, to keep or to use elsewhere. It becomes a new workspace when it is imported.

## Restore

On the page, choose **Restore…** at a backup, tick that later work is lost, and enter your password. Kanban Craft restarts by itself, and the page says when it
is ready or why nothing was changed. Everything below holds for it, too. Its log is `.data\restore.log`.

### Rehearse it from PowerShell

```powershell
powershell -ExecutionPolicy Bypass -File scripts\restore-db.ps1 -Backup .data\backups\<name>.dump
```

This checks the checksums and the version, loads everything into a new database and folder beside yours, brings it up to date, compares
the rows with the note and each file with its checksum, and removes it again. Your data is only read and Kanban Craft keeps running.
It needs free space for one more copy. Do this now, not on the day you need it.

`-CheckOnly` looks only at the files, which takes seconds. `-Keep` keeps the copy so that you can look into it.

### Go back to a backup from PowerShell

1. Tell people that Kanban Craft will be closed for some minutes, and that what they did since the backup will not be there.
2. Run the same command with `-InPlace`:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\restore-db.ps1 -Backup .data\backups\<name>.dump -InPlace
   ```

3. Type the name of the database when asked, normally `kanban_craft`.
4. Double-click `Start Kanban Craft.bat`, sign in, and look at a few boards.
5. When all is well, free the space:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\restore-db.ps1 -RemoveOld
   ```

What the script does, in this order: checks the files; loads and checks the backup beside your data while people go on working; stops
Kanban Craft; backs up the present data; swaps old and new; signs everybody out. **If anything fails before the swap, your data is
as it was.** If the computer stops during the swap, the next start puts things right. The data from before stays in the database
`<database>_before_restore_<time>` and the folder `attachments-before-restore-<time>`.

| Option | For |
|---|---|
| `-ConfirmDatabase <name>` | Confirms without a question, for scripts |
| `-EndIntegrations` | Also ends every access token and connected app |
| `-Attachments <zip>` | The uploaded files, when they are somewhere else |
| `-AllowMissingFiles` | Goes on although uploaded files are missing. Cards then show attachments that can't be opened |
| `-NoSafetyBackup` | When the present data is too damaged to be backed up |

Exit codes: **0** done · **1** failed, your data is as it was · **2** not started or not confirmed.

### After a restore

| What | State |
|---|---|
| Browser sessions | All ended. Everybody signs in with the password from the time of the backup |
| Recovery links | None works |
| Accounts deleted since the backup | Deleted again, if the data from before was on this computer. The script says how many, and warns when one can't be deleted again because in the backup it is the only owner of a shared workspace or the only administrator |
| Access tokens and connected apps | As at the time of the backup. **Tokens revoked since then work again**: revoke them again, or use `-EndIntegrations` |
| Personal ChatGPT connections | All ended here. Each person connects again. To end the old sign-in at OpenAI, they remove Kanban Craft in ChatGPT's settings |
| Organization Claude | Disabled and key reference cleared. A restored backup never re-provisions Claude automatically; an administrator enters a key again if needed |
| Retention | The rules from the backup. Old items it had deleted since come back, and go again with the next run |
| Security activity | From the backup, with an entry that it was restored |
| `.env` and mail settings | Unchanged, those of this computer |

### On a new computer

1. Install the same or a newer version of Kanban Craft and start it once.
2. Copy the three files of the backup into its `.data\backups`.
3. Create the first account, open **Backups and retention**, and restore it there, or use PowerShell as above. The database passwords of the new installation stay.
4. Enter your own changes of the old `.env` again, such as the mail server. Don't copy the database lines.
5. ChatGPT: set the connection up again on the new computer.

> **Deleted accounts:** a new computer can't know who deleted their account after the backup was made. Such an account is there again.
> Ask the person to delete it once more, or avoid the situation: make a new backup after a deletion and remove the older ones.

### When a restore is refused

| Message | Meaning |
|---|---|
| `… is damaged or was changed: its checksum differs …` | The copy is broken. Take another one. It is never loaded |
| `… is not a readable database backup` | The file is cut off, or isn't a backup |
| `This backup is from a newer version of Kanban Craft …` | Install that version, or a later one |
| `… uploaded file(s), but … is not beside it` | Put the ZIP beside the dump, or see `-Attachments` and `-AllowMissingFiles` |
| `Not confirmed. Nothing was changed.` | The name typed wasn't the name of the database |
| `… connection(s) still use the database …` | Another program, or a second copy of Kanban Craft, is using it. Close it |

Backups made before v0.5.0 have no `.json`. They can be loaded; the script says that it can't compare checksums.

## Crafty and personal ChatGPT plans

Crafty is the assistant on every board ([ADR-0043](../adr/0043-crafty-prepares-the-person-confirms.md)), and since v0.7.0 on Home and My work,
where it [only reads](#questions-across-boards). It answers questions and prepares changes to cards,
checklists, comments, links, lists and labels; each one happens only when the person confirms it, with that person's own rights. It can't delete, invite
people, or touch settings and automations. It answers with [Organization Claude](#organization-claude-api) or with a person's own ChatGPT plan.

Each person can connect their own ChatGPT plan and ask questions about a board. Boards work the same
without it, and nothing is sent to OpenAI unless somebody who connected a plan asks something.

**Where it works.** OpenAI offers this to open-source apps on their user's own computer. So it is there only when all of this is true:

| Condition | Otherwise |
|---|---|
| `TC_BIND` begins with `127.0.0.1`, and every address in `TC_ALLOWED_ORIGINS` is this computer | Off, with an explanation on the page |
| The person's browser is on this computer, not behind a proxy or tunnel | Refused for that person |
| `TC_PERSONAL_AI` isn't `false` in `.env` | Off |
| The switch under **Instance administration > AI connections** is on | Off for everyone; answers that are coming in stop |

A server for a team, a hosted version or a paid product needs OpenAI's approval first
([their form](https://openai.com/form/sign-in-with-chatgpt-interest/)). Don't work around the check: other people's plans would be used
in a way OpenAI hasn't allowed.

**What you can and can't do.** You can switch it off. You can't see who has connected, test or use a connection, or make one for everybody. There
is no shared key.

**Trust.** The sign-in of each person is encrypted in the database, and the key is in `.data\ai\key.dat`, readable for the Windows account that runs
Kanban Craft. A copied database or backup isn't enough to use it. But the server needs the sign-in to ask on the person's behalf, so **whoever controls
this computer or that Windows account can get at it**. Encryption doesn't change that. Tell people so if the computer isn't theirs.

**If the key is lost**, for example after copying `.data` to another computer, connections can't be opened any more. People connect again.

Details and sources: [ADR-0041](../adr/0041-project-agent-with-a-personal-chatgpt-plan.md).

## Questions across boards

Since **v0.7.0 Alpha**, people can ask Crafty about several boards and workspaces at once, from Home and My work ([ADR-0046](../adr/0046-crafty-across-boards-and-workspaces.md)).
There is no separate switch. Whoever may use Crafty on a board may use it there, and the same settings hold.

| What you control | What it does across boards |
|---|---|
| **Workspaces that may use it** | Only these are read for Organization Claude. Others a person is a member of are left out, and the person is told which |
| Budget, questions per day, at the same time | One question counts once, however many workspaces it is about. The limits are those of the installation; there are none per workspace |
| **Characters sent with a question, at most** | How many cards fit. What doesn't is counted and said |
| Provider **Disabled** | Crafty can't answer through your account. Home keeps its numbers and **Reports**, which need no AI |
| The switch for personal ChatGPT plans | As on boards |

**What goes to the provider:** numbers of the chosen boards, and the cards that matter most with titles, lists, dates, priorities, labels, estimates, logged
time and names of people on them; the person's checklist items, what was completed in 14 days and what changed since yesterday. **Never:**
descriptions, comments, files, email addresses, custom fields, and boards the person can't open. Administrators of the installation see no more than
anybody else.

**Changes aren't possible from there,** whatever a model answers. The usage list shows such questions as **Questions about several workspaces**; it says
who asked and how much, not what.

Before you allow a workspace, consider that its card titles can be part of an answer next to those of other allowed workspaces, for people who are
members of both. Nobody sees more than before, but a summary is easier to pass on than many boards.

## Organization Claude (API)

Since **v0.6.0 Alpha**, an instance administrator can offer **Crafty** to chosen workspaces using the organization's own Claude API account ([ADR-0042](../adr/0042-organization-claude-api.md)). It starts **Disabled**, needs no ChatGPT plan, and never uses a `claude.ai` login, Claude Code token, or Claude Desktop session.

### Pilot setup in the Claude Console

1. In [Claude Console → Workspaces](https://platform.claude.com/docs/en/manage-claude/workspaces), create a dedicated workspace (for example **Kanban Craft Pilot**) with its own monthly spend limit and rate limits.
2. In **Billing**, verify the available credit source (promotional/included subscriber credits from Max, Ultra, or Team plans versus purchased credits). Note that Anthropic applies included credits first and then purchased credits; auto-reload applies to the purchased balance.
3. In [API keys](https://platform.claude.com/docs/en/manage-claude/api-keys), create a **Developer API key** scoped to that single workspace — prefer a **service account** key if your organization permits it. Organization Admin API keys (`sk-ant-admin…`) are refused.
4. Keep your existing organization billing and auto-reload settings unchanged. To revoke access, disable or delete the key in the Console and choose **Remove key** in Kanban Craft.

### Configuring in Kanban Craft

Open **Instance administration → AI providers** (instance administrators only; workspace admins and regular users cannot view or mutate these settings):

- Paste the Developer API key and choose **Store key** (write-only; cleared immediately; no restart or environment variable needed).
- Optionally choose **Test connection (may cost money)** to send a single tiny billable probe request. The result shows the model, the time it took and its estimated cost, or the reason and what to do.
- Select **Claude API (organization)**, choose a model (`claude-haiku-5-5`, `claude-sonnet-5-6`, or `claude-opus-5-6`), select allowed workspaces, set budget/request/concurrency/size limits, and choose **Save**.
- Set `TC_ORGANIZATION_AI=false` in `.env` to disable the feature at the deployment level.

**Key protection and backups.** The API key is encrypted with AES-256-GCM using a key derived from `.data\ai\key.dat` (DPAPI-protected on Windows) and stored in a `.sealed` file under `.data\ai\`. It is never stored in PostgreSQL, logs, API responses, exports, or backups. Whoever controls this computer or the Windows account running Kanban Craft can still read it. Restoring a backup always disables Organization Claude and clears the stored key reference.

**Separate from Claude Desktop.** Connecting [Claude Desktop](claude-desktop.md) over MCP uses each person's own Claude account and an access token. It costs the organization's API account nothing and does not enable Organization Claude inside Kanban Craft.

**Billing disclaimer.** Usage shown in Kanban Craft is a local estimate in UTC based on published prices from 2026-12-29. Your authoritative bill is on the **Cost** and **Billing** pages in the Claude Console. Kanban Craft cannot restrict calls to monthly promotional credits only, and never buys credits or falls back to another provider.

## Upgrading, and going back to an older version

Stop, extract the new version into a new folder, move `.data` and `.env`, start. The launcher backs up first. Going back to an older version
is described in [database upgrades](database-upgrades.md#going-back).

## Limits

- Tested on Windows 10 and 11 with the PostgreSQL 16 that Kanban Craft brings along. Other servers may work and are not tested.
- Automatic backups are made only while Kanban Craft runs, and into its own folder. For another disk, Windows Task Scheduler can run
  `backup-db.ps1 -OutDir <folder>`; its exit code is 0 only when the check succeeded.
- No two-factor sign-in, no single sign-on.
