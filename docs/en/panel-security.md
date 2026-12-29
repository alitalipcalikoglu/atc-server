# Panel security

This document describes how the panel protects itself and where that protection ends. For the server's firewall, SSH and users, see [Security](security.md). For password, two-step verification and session settings, see [Settings](settings.md#sign-in-security).

## The panel's privileges: whoever gets into the panel is root

The panel is a server management tool. **Someone who can sign in to the panel as an administrator can do everything root can do on the server**: open a terminal as root, read and change every file, manage services and containers, add users. Protect your administrator account like the root password. Give someone who only needs to see the state of things a [read-only account](settings.md#users); it can change nothing.

### How it works

The panel has two parts:

| Part | Account | What it does |
| --- | --- | --- |
| `atc-panel` | `atc-panel` (unprivileged) | Answers the requests that come from the internet. In the file system it can write only to `/var/lib/atc-server`, it cannot see home folders, and it cannot get privileges with `sudo`. |
| `atc-agent` | `root` | Does the work on the server. It cannot be reached over the network. It listens only on the `/run/atc-server/agent.sock` socket, and only root and the `atc-panel` group can connect to that socket. |

The agent checks the form of every request, and it does not do some actions at all (such as deleting the system's core folders). These checks prevent harm that is done by mistake. They do not stop someone with bad intent: the terminal already opens a root shell.

### What this separation protects and what it does not

- **It protects:** a bug on the web side cannot write directly to root's files, and another account on the server cannot connect to the agent.
- **It does not protect:** someone who can run code in the `atc-panel` account can also send requests to the agent. So taking over the panel means taking over the server. The same is true if a panel session or password is stolen.
- Someone who can read the `/etc/atc-server/` folder and the panel's database together can decrypt all the secret values stored in the panel. Backup archives contain both, so keep the backup repository's password accordingly.

### Building the release

A published release is built on GitHub and downloaded already built. A package whose SHA-256 digest does not match is not installed. If you want to build it on the server, add `ATC_BUILD=1` to the installation command (`… | sudo ATC_BUILD=1 bash`). A build on the server and the installation of packages run with the `atc-build` account, which owns no file: it cannot read the panel's keys, the database or your sites. Of the packages, only two that have parts written in C (`argon2`, `node-pty`) may run their own script during installation.

### How hosted apps are kept apart

Each app has an account of its own without privileges and cannot read the files of the other apps. On the network they are not kept apart: every program on the server can connect to the ports that are open to the server itself (`127.0.0.1`) and to the inner addresses of the containers. That way does not go through Caddy, so a site's password or VPN condition does not hold there. This is why the databases the panel makes and the caches of store apps ask for a password. Give every service in your own stacks a password too.

### API keys

An API key is not a panel session: it cannot reach the terminal, the files or the security settings. It can do only what you gave it in the sections you chose and the [actions listed](api.md#permissions). If you need to open the server to a script, use a key with narrow permissions instead of the panel password.

### What you should do

- Open the panel with HTTPS and turn on [two-step verification](#sign-in).
- Do not share the panel account with anyone you would not give root rights.
- If not everyone needs to see the panel, make it reachable only [through the VPN](vpn.md).
- Follow what is done in the [audit log](settings.md#audit-log). Someone with root rights can change this record on the server. The record is not evidence against a malicious root.

## Sign-in

- You sign in with a user name and password. The password must be at least 12 characters, must not contain the user name and must not be a very common password. Passwords are hashed with argon2id and stored.
- An account can also sign in with a [passkey](settings.md#passkeys). The panel stores only the public half of the key, and the lock of the device must be opened at every sign-in. The key belongs to the domain name of the panel, so it is of no use on a forged sign-in page.
- The session cookie is `HttpOnly` and `SameSite=Lax`. With HTTPS it carries the `Secure` flag and its name has the `__Host-` prefix: the browser sends it only to the panel's own address and only over HTTPS, and another subdomain or a plain http page cannot write it. Sessions opened before this feature are accepted once with the old name and moved to the new name.
- Pages that you see after signing in are not stored in the browser or in the proxies in between (`Cache-Control: no-store`). The panel is closed to search engines (`robots.txt` and `X-Robots-Tag: noindex`).
- In sign-in attempts with a user name that has no account, the name that was typed is not stored (so that a password typed into the wrong field does not stay in the record). A fixed mark is written in its place.
- Requests that write to the panel (including form submissions) are accepted only from the panel's own address. A request that comes from another site gets 403.

## Accounts and permissions

- Every account has a role: **Administrator** or **Read-only** ([Settings, Users](settings.md#users)). An administrator can do everything in the panel, and so everything on the server with root rights.
- A read-only account reaches only the pages, tabs and actions that are written as open to it. Everything else is refused on the server (403). Hiding the buttons is only a convenience, it is not a control.
- The role is read from the database on every request. It takes effect the moment it changes, and the account's open sessions are closed.
- The key of an invitation link is in the part of the address after the `#` sign. The browser does not send this part to the server, so it does not land in access logs. The panel stores only the digest of the key.

## Locks

Wrong password attempts set two separate locks. Both stay in the panel's memory and are lifted when the panel restarts.

| Lock | Rule |
| --- | --- |
| Address lock | 10 wrong attempts from one address in 15 minutes: the address is locked for 15 minutes. It applies to everyone. |
| Account lock | 5 wrong attempts on one user name in 15 minutes: the account is locked for 15 minutes. |

**The account lock has one exception**: the account lock does not apply to attempts that come from an address where the right password was entered before for that account. This way, someone who knows a user name cannot lock the administrator account with wrong passwords and leave the administrator outside. The time that correct sign-ins are remembered is the time that sign-in attempts are kept (**Settings › Maintenance**, 30 days by default). The address lock always applies.

The number of passwords checked at the same time is limited. If the queue gets long, the panel returns 503, and this does not count as a wrong attempt.

The lines that requests without a session (wrong password, wrong code, wrong setup token, wrong password of a site) write to the audit log are limited: one address writes at most 20 lines in 15 minutes. The rest are counted, and when the time ends they become one line saying "this many more attempts". Attempts from a locked address or to a locked account are refused without any check, and they are only counted too. This way a bot that keeps trying cannot fill the log and the disk.

If you cannot sign in to the panel but you have root rights on the server, there are commands that reset the password, turn off two-step sign-in and remove the locks: [Installation, Signing in to the panel again](installation.md#12-signing-in-to-the-panel-again). The commands do not print the password on the command line.

## Sensitive actions

You verify your account with the password (and the second step, if it is on) when you sign in, so the panel does not ask for the password a second time during an action. An open session is enough. Every administrator action is written to the audit log.

## Panel running on plain http

A panel installed without a domain name opens at `http://<server-ip>`. In this mode the password and the session cookie travel over the network without encryption, and anyone in between can read them. Also, browsers do not separate cookies by port: the panel's session cookie is sent to **all ports** of the same address. If you open an app that is hosted on the server at `http://<server-ip>:PORT`, that app sees your panel session's cookie.

For this reason, in plain http mode the panel does the following:

- **The session is bound to the address it was opened on.** If the cookie is presented from another address, it is not accepted (on IPv4 the same address is required, on IPv6 the same /64 network). On a connection whose address changes (a phone, a laptop), you are asked to sign in again, and the sign-in page writes the reason. The session is not deleted: if you return to your old address, it is still open. If the panel's name resolves to both an IPv4 and an IPv6 address, the browser may go back and forth between the two. Once you have signed in from each, the session is valid at both addresses.
- **A high-severity finding "The panel runs over plain http" appears in Security › Overview.** It is also counted in the number of warnings on the home page.

Binding to the address stops an app that has taken the cookie from using it from inside the server. It does not stop someone who listens to the network. The lasting solution is HTTPS:

- **Give a domain name** (**Sites › Panel address**): Caddy gets and renews the certificate itself.
- **Turn on HTTPS without a domain name**: in the same tab, leave the domain name empty and turn on **Automatic HTTPS**. The panel moves to the `https://<server-ip>` address, and every request that comes in with plain http is redirected there.

## Secret values

- Secret values such as backup repository passwords, Git and image registry accounts, remote disk details, notification channel tokens, the answers of store apps and the VPN server key are stored encrypted with `APP_KEY` in the database. Panel passwords are stored as argon2id digests and API keys as SHA-256 digests, which cannot be reversed. `APP_KEY` is in the panel's configuration (`/etc/atc-server/`).
- Secret fields in the interface are write-only: the value is not shown, and only "Set · Change" or "Not set" appears.
- Secret values are not written to logs or to the audit record. Values that are shown only once, such as device and API keys, are not stored in plain form on the server.
- To change the key, use the `sudo atc recover new-key` command on the server. It encrypts every secret value again with the new key.

## Request limits

The panel does not give memory and time to requests whose sender is not known:

| Request | Body limit | Time for the body to arrive |
| --- | --- | --- |
| Sign-in, second step, setup, invitation and theme forms (those read before a session is opened) | 64 KB | 30 seconds |
| API calls (`/api/v1`) | 64 KB | 120 seconds |
| Other forms | 1 MB | 120 seconds |
| Deploy webhook | 2 MB; at most 8 bodies are held in memory at the same time | 30 seconds |
| Uploads (file, archive, database dump) | Their own limits; the body streams to disk | No total time; it is cut off if no byte arrives for 120 seconds |

- A body over the limit gets 413, a body that does not arrive in time gets 408, and the connection is closed. For request headers the time is 20 seconds.
- For the deploy webhook, the lock and the identity are checked before the body is read. While it is locked or the queue is full, it returns 429 and `Retry-After`.
- At most 2048 connections can be open at the same time.
- Uploaded deploy archives wait in a folder that only root can write to, and they are unpacked from there. Nothing is read with root rights from a folder that an app can write to.
