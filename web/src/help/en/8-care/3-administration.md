---
title: Run an installation
summary: For administrators. What you can see and set for everyone, and the commands for the rest.
keywords: administrator admin instance installation settings registration security log everyone command powershell make-admin check
---
The administrator of an installation is whoever created its first account, and anyone they add. That is something else than being an admin of a workspace: it doesn’t open other people’s workspaces.

Open your account menu. Under **Administration** you find **Open registration** and **Instance administration**.

## Security activity of everyone

**Security activity** in **Instance administration** lists sign-ins, passwords, access and integrations of every account. Names of workspaces you aren’t a member of are left out. Look there when someone asks for a new password, or when you see many attempts with a wrong one.

**How long the security log is kept** is normally 180 days. You can choose 30 to 3650. Making it shorter deletes older entries within an hour.

## Commands

Some things are only possible on the computer Kanban Craft runs on, so that nobody can do them over the network. Open the folder of Kanban Craft in the Explorer, type `powershell` in its address bar, press <kbd>Enter</kbd>, and run one of these:

| What for | Command after `scripts\admin.ps1` |
|---|---|
| [A link for a forgotten password](help:reset-links) | `reset-link --email name@example.com` |
| [Another administrator](help:administration#another-administrator) | `make-admin --email name@example.com` |
| What [data retention](help:data-retention) would delete now, in every workspace. It deletes nothing | `retention` |
| Is every uploaded file there and unchanged? | `check-data` |
| All commands | `help` |

For example:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\admin.ps1 check-data
```

They work while Kanban Craft is running, and also when it is stopped.

## Another administrator

It is good to have two, in case one is away. The person needs an account already.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\admin.ps1 make-admin --email name@example.com
```

An administrator can’t be made an ordinary member again yet.

## Someone leaves

There is no button to delete other people’s accounts. Remove the person from the [members](help:members-and-roles) of each workspace; from then on they see nothing there, and their access tokens don’t reach it. They can [delete their account](help:delete-account) themselves.
