---
title: Connect ChatGPT (preview)
summary: Through OpenAI’s Secure MCP Tunnel, with a sign-in. Prepared, but not yet tried with a real ChatGPT account.
keywords: chatgpt openai tunnel oauth plugin custom mcp server secure preview gpt connector administrator eligible plan
---
> [!NOTE]
> This is a preview. It was tested with OpenAI’s own tunnel program against a stand-in for OpenAI’s service, not with a real ChatGPT account. OpenAI may change the names of its pages and who may use them.

## How it works

ChatGPT runs at OpenAI and can’t reach your computer. OpenAI’s *Secure MCP Tunnel* solves that: a small program here connects out to OpenAI and picks up ChatGPT’s requests. No port is opened, and nothing becomes public. ChatGPT doesn’t accept access tokens; you sign in on a page of Kanban Craft and choose what it may do.

## What you need

- Windows 10 or 11, 64-bit, and Kanban Craft running.
- To be the administrator of this Kanban Craft (the first account), on the computer it runs on.
- A ChatGPT account that may add custom MCP servers. That depends on your plan. In a company workspace, an administrator has to allow it.
- An organisation at [OpenAI’s platform](https://platform.openai.com) where you may create a tunnel and an API key.

![The ChatGPT section of Developer integrations](chatgpt.webp)

## Set it up

1. In Kanban Craft, open **Developer integrations** and go to **ChatGPT**. Choose **Download from OpenAI**. This gets the tunnel program and checks it.
2. At OpenAI, [create a tunnel](https://platform.openai.com/settings/organization/tunnels) for the ChatGPT workspace you use. Its ID starts with `tunnel_`.
3. At OpenAI, [create an API key](https://platform.openai.com/settings/organization/api-keys) of the kind *Restricted*. Under *Tunnels*, allow *Read* and *Use*, and leave everything else at *None*.
4. Back in Kanban Craft, enter the **Tunnel ID** and the **Restricted API key**, and choose **Save**.
5. Choose **Start the tunnel**. After a few seconds you should read **Connected to OpenAI**.
6. In ChatGPT on the web, open [Plugins](https://chatgpt.com/plugins), choose the plus sign and *Add custom MCP server*. Name: *Kanban Craft*. Connection: *Tunnel*, with your tunnel ID. Authentication: *OAuth*. Confirm, choose *Create as a plugin*, and install it.
7. Your browser opens Kanban Craft. This has to be the browser on this computer. Choose the permissions and workspaces, then **Allow**.

## Test it

Start a new conversation, type `@`, choose *Kanban Craft*, and ask something that changes nothing:

```prompt
@Kanban Craft Show my boards, and for each one what is overdue.
```

**Connected to OpenAI** alone doesn’t prove that ChatGPT works. The proof is under **Access tokens**: the line for ChatGPT says when it was last used.

Then try a change:

```prompt
@Kanban Craft Add a card “Contact form” to the Backlog of my board “Website”, with a short description, then move “Logo” to Done.
```

```prompt
@Kanban Craft Add a checklist “Before launch” with five sensible items to “Contact form”, and tick off the first one.
```

## Permissions and expiry

**Change cards** and **Run and prepare automations** are ticked on the approval page. **Manage workspaces and boards** and **Delete for good** aren’t. The approval ends at the time you chose there, or if ChatGPT hasn’t used it for 90 days. Then connect again from the plugin’s page in ChatGPT.

## When something doesn’t work

| What you see | What to do |
|---|---|
| **OpenAI refused the API key. Create a new one and enter it above.** | Make a new key with *Tunnels: Read and Use*, in the same organisation as the tunnel |
| **OpenAI doesn’t know this tunnel ID. A new tunnel can take half a minute; otherwise copy its ID again.** | Do what it says |
| ChatGPT has no *Add custom MCP server* | Your plan or your workspace’s administrator doesn’t allow it. This can’t be changed from Kanban Craft |
| ChatGPT doesn’t offer the tunnel | It belongs to another ChatGPT workspace, or is less than a minute old |
| **The page to allow access doesn’t open** | Use the browser on this computer, not a phone or another computer |
| ChatGPT says it isn’t allowed | You didn’t tick that permission or workspace. Revoke it, connect again, and choose more |
| You don’t see the tunnel controls | Only the administrator sees them, on the computer Kanban Craft runs on |

## Disconnect

1. Under **Access tokens**, choose **Revoke** on the line for ChatGPT. It ends at once.
2. Choose **Stop**, then **Remove** to take the tunnel ID and key off this computer.
3. In ChatGPT, remove the plugin. At OpenAI, remove the key and the tunnel.

## With a public https address

No tunnel is needed then. The page here shows the address to enter as *Server URL*; the rest is the same. This is prepared, but hasn’t been tried on a public server.
