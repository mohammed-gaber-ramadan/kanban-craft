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
| Backups and retention | The commands for both |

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

Owners and admins set it in their workspace's settings. You can't turn it on for them, but you see all rules:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\admin.ps1 retention
```

It needs the background worker: with `TC_AUTOMATION_WORKER=false` in `.env`, neither automations nor retention run.

## Backups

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

**Not in a backup:** `.env` (database passwords, addresses, mail settings) and the ChatGPT connection of this computer. Keep a copy of
`.env` separately if you have changed it.

**Keep backups private.** They contain every board, email addresses, and passwords as Argon2id hashes. They are not encrypted; put them on
an encrypted disk or into an encrypted archive if others can reach them.

An [export](workspace-export.md) is something else: one workspace, to keep or to use elsewhere. It can't be loaded again yet.

## Restore

### Rehearse it

```powershell
powershell -ExecutionPolicy Bypass -File scripts\restore-db.ps1 -Backup .data\backups\<name>.dump
```

This checks the checksums and the version, loads everything into a new database and folder beside yours, brings it up to date, compares
the rows with the note and each file with its checksum, and removes it again. Your data is only read and Kanban Craft keeps running.
It needs free space for one more copy. Do this now, not on the day you need it.

`-CheckOnly` looks only at the files, which takes seconds. `-Keep` keeps the copy so that you can look into it.

### Go back to a backup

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
| Retention | The rules from the backup. Old items it had deleted since come back, and go again with the next run |
| Security activity | From the backup, with an entry that it was restored |
| `.env` and mail settings | Unchanged, those of this computer |

### On a new computer

1. Install the same or a newer version of Kanban Craft and start it once.
2. Copy the three files of the backup into its `.data\backups`.
3. Go back to the backup as above. The database passwords of the new installation stay.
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

## Upgrading, and going back to an older version

Stop, extract the new version into a new folder, move `.data` and `.env`, start. The launcher backs up first. Going back to an older version
is described in [database upgrades](database-upgrades.md#going-back).

## Limits

- Tested on Windows 10 and 11 with the PostgreSQL 16 that Kanban Craft brings along. Other servers may work and are not tested.
- Backups aren't made on a schedule. Windows Task Scheduler can run `backup-db.ps1`; its exit code is 0 only when the check succeeded.
- No two-factor sign-in, no single sign-on.
