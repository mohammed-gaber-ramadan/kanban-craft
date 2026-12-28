---
title: Set up a mail server
summary: For administrators, and optional. Let people get reset links by email, on their own.
keywords: smtp email mail server starttls tls port sender address password optional gmail outlook configuration env
---
Kanban Craft works without email. With a mail server, people who [forgot their password](help:forgot-password) get the link themselves. It sends nothing else: no notifications and no invitations.

## What you need

From your mail provider: the name of its SMTP server, a user name and a password. Many providers want a separate app password for this. An address made only for Kanban Craft is best.

## Set it up

1. Open the file `.env` in the folder of Kanban Craft with the *Editor*, and add these lines with your values:

   ```text
   TC_PUBLIC_URL=https://kanban.example.com
   TC_SMTP_HOST=smtp.example.com
   TC_SMTP_SECURITY=starttls
   TC_SMTP_USERNAME=kanban@example.com
   TC_SMTP_PASSWORD=your app password
   TC_MAIL_FROM=Kanban Craft <kanban@example.com>
   ```

2. Check the settings. Nothing is sent:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\admin.ps1 check-config
   ```

3. Double-click `Stop Kanban Craft.bat`, then `Start Kanban Craft.bat`.
4. Open **Instance administration**, then **Password recovery**. **How people get a link** now says **By email, on their own**.
5. Try it with your own address: sign out and choose **Forgot password?**.

## The settings

| Setting | Meaning |
|---|---|
| `TC_PUBLIC_URL` | The address people open Kanban Craft with. The links in the emails start with it |
| `TC_SMTP_SECURITY` | `starttls` (normal, port 587) or `tls` (port 465). `none` is accepted only for a mail server on the same computer |
| `TC_SMTP_PORT` | Only if your provider uses another port |
| `TC_SMTP_PASSWORD_FILE` | Instead of the password: the name of a file that holds it |

> [!WARNING]
> `.env` holds passwords. Never send it to anyone, and don’t put it on a card.

## When something doesn’t work

- Someone gets no email: look at **Security activity** in **Instance administration**. If the email couldn’t be sent, it says so, and the reason is at the end of `.data\app.log`. Until it works, [make the link yourself](help:reset-links#make-a-link).
- It says that the email was sent: look in the folder for unwanted mail.
- Kanban Craft doesn’t start any more: a setting is wrong. The start window and `check-config` name it.

To send no email any more, remove the lines that start with `TC_SMTP`.
