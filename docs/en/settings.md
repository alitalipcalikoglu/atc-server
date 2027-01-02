# Settings

The panel's own settings. The server's clock, memory, network and restart are in the **Server › Settings** tab ([Server](server.md#settings)). The sections are in the order of the tabs on the page.

## General

- **Application**: the name that appears in the panel's sidebar and in page titles.
- **Date and time**: the time zone and format of every date in the panel. It applies to all browsers. It does not change the server's own clock.

## Account

The user name and the password are changed here. To change the password, you need the current password. The password must be at least 12 characters.

If you forgot the password, it is reset on the server with root rights: [Installation, Signing in to the panel again](installation.md#12-signing-in-to-the-panel-again).

## Sign-in security

### Two-step verification

Two-step verification is optional. In the **Settings › Sign-in security** tab, you turn on the authenticator app (TOTP). When you turn it on, 10 recovery codes are shown. Each code is used once and is not shown again. When you renew the codes, the remaining ones become invalid. If 5 wrong codes are entered at the second step within 5 minutes, there is a wait for some time. If 20 wrong codes are entered in one day, code entry is locked for 12 hours. The lock continues even if the panel restarts. When the password or two-step verification changes, sign-ins that were left half done become invalid. When you turn on verification, all the sessions other than this one are closed.

### Passkeys

With a passkey you sign in to the panel without a password, with the lock of your device (fingerprint, face or PIN). In the **Settings › Sign-in security** tab press **Add a passkey** and confirm what your device asks. At the next sign-in there is a **Sign in with a passkey** button.

- The panel must be open by a domain name and over HTTPS. Browsers give no passkey at an IP address. A passkey works only at the domain name it was added at: if you change the address of the panel, add a new one.
- The device checks who you are, so the two-step code is not asked for as well.
- Signing in with the password stays possible. Changing the password here does not remove passkeys; `sudo atc recover password` removes all of the account.
- An account can have 20 passkeys at most. A [notification](notifications.md#rules) goes out when one is added.

### Sessions

In the **Settings › Sign-in security** tab, the active sessions are listed with the device, address and last activity. You end them one by one, or all together (except this session). A [notification](notifications.md#rules) goes out when the account is signed in to from an address it has never been signed in to before, when the password changes, when two-step verification is turned off and when an API key is created.

- **Session length**: if the panel is not used at all for this time, you are asked to sign in again. The options are 1, 7, 30, 120 days or no limit. The default is 30 days. The choice applies to open sessions too.
- **Open session limit**: from 1 to 50 per user, 5 by default. When the limit is exceeded, the session that has been unused for the longest time is closed. The new sign-in always stays open. Lowering the limit does not close open sessions at once. It is applied at the next sign-in.

What happens with wrong password attempts: [Panel security, Locks](panel-security.md#locks).

## Users

The accounts that can sign in to the panel are here. **Invite a user…** asks for a name and a role, then shows a link. You pass the link to the person. The person who opens it chooses their own password and signs in to the panel. The link is valid for 72 hours, is used once and is not shown again. If it is lost, invite the same name again. The earlier link becomes invalid. You can withdraw an invitation from the **Open invitations** list.

| Role | What it can do |
| --- | --- |
| **Administrator** | Sees and changes everything. Because the panel runs with root rights, this role is also an administrator of the server. Give this role only to someone you trust fully. |
| **Read-only** | Sees states, charts and lists, and manages their own name, password and two-step sign-in. Cannot change anything else. |

What a read-only account sees: Dashboard, Server (Overview, Disks, Services), Other servers, Sites and their certificates, Monitoring, the state and releases of apps, Docker lists, the state of databases and the list of their dumps, the state of backups, notification events.

What it cannot see: the terminal, files, logs, environment variables, connection passwords, records in the databases, Security, Mail, the App store, the audit log and settings. Logs are closed too, because apps can write passwords and personal information to the log.

- The sessions of an account whose role changes are closed. The API keys and the invitations of an account that becomes read-only are deleted.
- **End the sessions…** signs the account out everywhere without deleting it. Its open terminals are closed too.
- The API keys of a deleted account are deleted too. What it did stays in the [audit log](#audit-log) with its name.
- You cannot change your own role, and you cannot delete your own account. This way there is always an administrator in the panel.
- An invitation, a change of role or the deletion of an account is notified, with who did it and from which address.
- If a setting of an app or a site changed while you were editing it, your save is refused and the panel says so. Reload the page and make your change again.
- There can be at most 50 accounts and invitations. The settings for session length and the number of sessions apply to all accounts.

## Maintenance

It sets how long the records and files that the panel collects are kept. Cleanup is done every day at the time written in this tab (in the server's time). The **Clean up…** buttons do it without waiting.

| Section | What it limits |
| --- | --- |
| Records | Events, deliveries, the audit log, sign-in attempts, backup runs, server measurements and monitoring history. Open alerts and waiting deliveries are not deleted even when their time is up. The audit log is kept for at least 30 days. |
| Logs | App logs, container logs and the system journal. |
| Releases | The number of releases kept for each app and site, and the apps' package cache. More releases mean being able to go back further, and more disk. |
| Time of the daily jobs | The time of cleanup and of the search for a new release. |

The **Disk use** card shows today's size of the logs, the opened backups and the backup cache. Cleaning up opened backups and the cache does not touch the backups in the repository.

## Dependencies

It lists the software the panel relies on (Caddy, Docker, restic and the like) with their installed versions and the newest versions known. Updating one upgrades only that package. Its service may restart for a short time. The panel, the agent, Node and pm2 are not updated separately here: they come together from the **Updates** tab. The Caddy protection build is listed only if [protection](sites.md#protection) is installed on a site, and it is also renewed by itself at night.

## Updates

The panel's own release. The operating system's packages are not here. They are in the **Package updates** section of the **Server › Services** tab ([Server](server.md#services)).

- **Update** restarts the panel. The panel cannot be reached for about a minute, and open terminal sessions are cut. Sites, apps and containers keep running. If the new release cannot pass the health check, the previous release comes back by itself. If a backup, a deploy or another job is running at that time, the window shows them, and the update waits for these jobs to end. If you start it without waiting, the jobs are cut off halfway.
- **Installed releases**: the last 3 releases stay on the disk, and you can go back to one. Your settings and data are kept.
- **Update source**: the GitHub repository where new releases are searched for. An access key is needed only for a private repository. While automatic checks are on, the panel looks every day, and if it finds a new release, it sends a notification. It does not install it by itself.
- With **Offer settled releases only** on, a release is offered seven days after it came out, so most mistakes in it have been found by then. Releases with a security fix are offered at once.

Updating from the command line: [Installation](installation.md#9-updating-and-reinstalling).

## DNS

When your DNS account is added to the **Settings › DNS** tab, the panel opens the sites' DNS records itself and gets wildcard certificates such as `*.example.com`. You can add up to 20 accounts of one provider or of different ones. Each domain is managed in the account it is in.

1. Press **Add account…**, choose the provider and make a token there:

| Provider | Where the token is made and what it may do |
|---|---|
| Cloudflare | **My Profile › API Tokens › Create Token**, permissions **Zone › Zone › Read** and **Zone › DNS › Edit**. Choose only the zones that are needed. If you want to clear the Cloudflare cache of sites from the panel, also add the **Zone › Cache Purge › Purge** permission. |
| DigitalOcean | **API › Tokens › Generate New Token**, under **Custom Scopes** the scopes `read`, `create`, `update` and `delete` of `domain`. |
| Hetzner | In Hetzner Console, in the project of the domains, **Security › API Tokens** with **Read & Write**. The token can also manage the servers of that project, so keep the domains in a project of their own. Tokens of the old DNS Console do not work. |

2. Paste the token into the panel. The panel tests access to every zone's records and uses only those it can reach.

- The name is optional. It helps you tell the accounts of your customers apart.
- If two accounts have the same domain, records are opened in the first account that can reach them, and the list says so. To use the other account, take that zone out of the first one's token and press **Test connection**.
- If an account does not answer, only its own domains are affected.
- Only Cloudflare has a cache to clear.

If an account is removed, existing records and certificates stay, but the wildcard certificates of its domains cannot be renewed. Details of certificates: [Sites and certificates](sites.md#certificates).

## API

The keys that scripts and other systems use are created in this tab. It has its own document: [REST API](api.md).

## Audit log

**Settings › Audit log** shows every change made from the panel: who, when, in which section, which action, on which target and from which address. What is done with an API key is written as "API: key name" ([API](api.md)).

The days in the date filter follow the panel's time zone.

- Records cannot be edited. They are deleted when the retention time in **Settings › Maintenance** is over (365 days by default, from 30 to 3650).
- You filter by section, who, result, date range and search text.
- **Download CSV** downloads the records in the filter, newest first. At most 100,000 records. For a bigger log, narrow the filter.
- Keys, passwords and secret values are not written to the log. Files that are shown inline on a page are not written. Those that are downloaded are written.

### Lines that could not be written

If the database refuses a line (the disk is full), what was done still holds. The line goes to the system journal of the panel, waits in memory and is written in order once the database takes it. The top of this tab says how many there are. If more than 1000 lines wait, the oldest are dropped, and the log says how many. If the panel restarts in the meantime, the waiting lines are only in the system journal.

### Sending to a log server elsewhere

Somebody with root rights on the server can delete the records in the panel's database. With **Set up…** in the row **Sending to a log server elsewhere**, every line also goes to another server right after it is written.

| Method | What is sent |
| --- | --- |
| Syslog | RFC 5424 messages; each begins with its own length (octet counting). With TLS the default port is 6514. `imtcp` of rsyslog and the `syslog()` source of syslog-ng read this. The text of a message is JSON. |
| JSON over HTTPS | A JSON array of the lines is sent with `POST`; if the server wants a token, it goes as `Authorization: Bearer`. An answer outside 200-299 counts as failed. |

- Every line has its number (`id`), its own mark (`uid`), the time, the name and the identity of the server (`serverId`), who, the action, the target, the detail, the address and whether it failed.
- Tell the lines apart by `uid`. When an older backup of the panel is restored, the numbers count from the old place again, but a `uid` does not repeat. `serverId` tells two servers with the same name apart. It changes when the panel moves to another machine.
- A test line is sent before saving; if it does not arrive, the setting does not change. Earlier lines are not sent; download the CSV for them.
- Leaving the field empty does not delete a token that is set. Use the **Remove the token** button. The sending does not stop; it goes on from where it was, without a token.
- When the log server cannot be reached the lines wait, the panel tries again every minute and sends them in order from where it stopped. After fifteen minutes a [notification](notifications.md) goes out. Lines whose answer was lost can arrive a second time; their `uid` is the same.
- Syslog has no receipt: the panel knows that a line went across, not that it was written to a disk. Where this matters, use **JSON over HTTPS**.
- Waiting lines are not deleted when their storage time is over. If the log reaches its limit of 500,000 lines, the oldest are deleted. This row and a notification say how many lines were deleted before they could be sent.
- Without TLS only a server in a private network is accepted. For a certificate signed by your own authority, paste the certificate of the authority into the window.
