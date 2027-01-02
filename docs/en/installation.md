# Installing on a new server

This document describes the complete installation of ATC Server on a newly created Ubuntu or Debian server. You run all commands on the server. It takes about 5 minutes.

## 1. Requirements

- Ubuntu 22.04, 24.04, 26.04 or Debian 12, 13; amd64 or arm64 (Hetzner, DigitalOcean, AWS, Oracle or a home server, it makes no difference)
- root access, or a user with `sudo` rights
- At least 1 GB RAM and 10 GB disk
- Ports 22, 80 and 443 open for outside access (including the provider's security group or cloud firewall)
- Recommended: a domain name pointed to the server, for example `panel.example.com`

You can install without a domain name. The panel then works at `http://<server-ip>`. With a domain name, Caddy gets an automatic HTTPS certificate, the session cookies are secure, and on phones you can add the panel to the home screen as an app.

**The risk of plain http**: your password and your session cookie travel over the network without encryption. The browser sends the session cookie to every port of the same address, so an app that you host on the server can see it too. In this mode the panel binds the session to the address it was opened on, and it shows a high-severity warning on the **Security** page. On a server open to the internet, give a domain name. Or, after installation, turn on HTTPS without a domain name in the **Sites → Panel address** tab (Caddy signs the certificate itself, and the browser warns you the first time you open it). Details: [Panel security, Panel running on plain http](panel-security.md#panel-running-on-plain-http).

## 2. Prepare the domain name (recommended)

At your DNS provider, create an **A record** that points to the server's public IP:

| Type | Name | Value |
| --- | --- | --- |
| A | `panel` | `<server-ip>` |

Do not go on to the installation until the record has spread (until `dig +short panel.example.com` returns the server's IP). Otherwise the certificate cannot be issued.

## 3. Connect to the server

```bash
ssh root@<server-ip>
```

If the provider gave you a user other than root (`ubuntu`, `admin`…), connect in the same way. The commands below already run with `sudo`.

## 4. Install

With a domain name, without questions:

```bash
curl -fsSL https://raw.githubusercontent.com/alitalipcalikoglu/atc-server/main/install.sh \
  | sudo bash -s -- --lang en --domain panel.example.com --ssl --yes
```

Without a domain name:

```bash
curl -fsSL https://raw.githubusercontent.com/alitalipcalikoglu/atc-server/main/install.sh | sudo bash -s -- --lang en
```

### Reading the script first

The single line above runs the downloaded script at once. If you want to read it first, download the script that was published with the latest release and its SHA-256 digest, check the digest, read the script and run it from the file (the options are the same, for example `--domain panel.example.com --ssl --yes`):

```bash
mkdir -p ~/atc-kurulum && cd ~/atc-kurulum
adres=https://github.com/alitalipcalikoglu/atc-server/releases/latest/download
curl -fsSL -O "$adres/install.sh" -O "$adres/install.sh.sha256sum"
sha256sum -c install.sh.sha256sum
less install.sh
sudo bash install.sh --lang en
```

The digest shows that the file came whole. The script checks the digest of the release package it downloads by itself.

When you download the script and run it from a file (`sudo bash install.sh`) and you do not give `--yes`, it holds a short conversation at the end (Enter = default): panel port, domain name, SSL, time of the nightly backup. In the form `curl … | sudo bash` it asks nothing. Every value you do not give is installed with its default.

On a first installation, before it changes anything, the script checks three things:

- **Are 80 and 443 free?** If another program (nginx, Apache, a Docker container) is listening, it names the program and stops. Stop that program and disable it at boot (`sudo systemctl disable --now nginx`), then try again.
- **Is there a Caddy with its own configuration?** The panel runs Caddy with its own configuration. The sites in `/etc/caddy/Caddyfile` go offline, and the file is not deleted. If you will add the sites again in the panel, run the command with `--replace-caddy`.
- **Does `iptables-persistent` manage the firewall?** The panel uses ufw, and the two cannot be installed together. The script stops and does not touch your rules. Save them (`sudo sh -c 'iptables-save > /root/iptables.txt'`), remove the package (`sudo apt-get remove iptables-persistent netfilter-persistent`) and try again. After the installation, open the ports you need in the **Security** section of the panel.

The script does the following, in order:

1. Installs the system packages (curl, git, build tools, rsync…).
2. Downloads an isolated Node version under `/opt/atc-server/runtime`. The system's Node is not used.
3. Installs Caddy and publishes the panel on 80/443.
4. Downloads the latest GitHub release (`atc-server-<version>.tar.gz`). It verifies the package's SHA-256 digest, and if it matches, unpacks it under `/opt/atc-server/releases/<version>`. A package with no digest, or with a digest that does not match, is not installed.
5. Installs and starts the `atc-panel` and `atc-agent` systemd services. The panel runs at `127.0.0.1:3900` and on its own socket (`/run/atc-panel/panel.sock`). The agent runs with root rights on a unix socket. At every start, the agent also puts two more things in place: it writes the panel's memory ceiling according to the server's memory (`atc-panel.service.d/atc-memory.conf`), and it starts the `atc-watchdog.timer` timer. The timer asks the panel and the agent a small question every minute. It kills a process that does not answer three minutes in a row, systemd restarts it, and the panel notifies you.
6. Writes the configuration under `/etc/atc-server/` and runs the database migrations.
7. Runs a health check and prints the **panel address and the one-time setup token** on the screen.

The end of the output looks like this:

```
OK   atc-panel.service is running
OK   agent socket /run/atc-server/agent.sock
OK   panel health :3900  ({"ok":true,"version":"<version>",...})

Setup wizard: https://panel.example.com/setup
Setup token: XXXXXXXXXXXXXXXXXXXXXXXX
```

Copy the token somewhere. If you missed it, you can print it again:

```bash
sudo atc setup --print-setup-token
```

If the address starts with `http://`, the connection is unencrypted and your first password travels over the network in the open. The output also prints the command that opens the page through an SSH tunnel. If you have no domain name, do the setup that way. If the address is an internal network address (as on AWS, Oracle and Google Cloud), write the server's public IP address instead. If the firewall is off, or if 80 and 443 are closed, the `WARNING` line says so.

Options: `--lang en` makes the installer, and the `atc` commands after it, speak English (the default is `tr`; change it later with `sudo atc setup --lang en --yes` or `--lang tr`; the language of the panel does not depend on it). `--replace-caddy` confirms that Caddy on the server may leave its own configuration. `--port N` is the panel's internal port (default 3900; Caddy reaches the panel through its socket). `--release vX.Y.Z` is a specific version. `--database <copy>`, when you go back to an older release, also puts the panel's database back to the copy from before that update ([Going back to the previous release after an update](#going-back-to-the-previous-release-after-an-update)). `--no-ssl` means you have a domain name but want no certificate. `--ssl` (without a domain name) opens the panel at `https://<server-ip>` with a certificate that Caddy signs itself. `--token-file <file>` connects to GitHub with the token in that file (the `ATC_GITHUB_TOKEN` environment variable also works; read-only permission is enough). `--repo owner/name` takes the release from another repository. `--from <folder>` installs the source in that folder instead of downloading a release. The `ATC_NODE_VERSION` environment variable asks for a Node version other than the one the installer tries; do not use it unless you need to. All of them: `sudo bash install.sh --help`.

## 5. Firewall

If `ufw` is active on the server, open the web ports:

```bash
sudo ufw allow 80,443/tcp comment 'web (atc)'
sudo ufw status
```

If `ufw` is not active, turn it on after the installation in the **Security › Firewall** tab in the panel. SSH and the web ports stay open. If you leave it off, the apps' own ports are also open to the internet, and whoever comes in that way does not meet the site's password, IP list or attack protection. The cloud provider's own firewall must also have 22, 80 and 443 open.

## 6. First sign-in

1. Open `https://panel.example.com/setup` in a browser (`http://<server-ip>/setup` if you have no domain name).
2. Enter the setup token.
3. Choose the administrator's user name and password. The setup ends and the panel opens.
4. Optional but recommended: turn on two-step verification (TOTP) in **Settings → Sign-in security**. Scan the QR code with an app such as Google Authenticator, 1Password or Authy, verify the code, and save the recovery codes that are shown. If you lose your phone, you sign in with them.

The setup token becomes invalid after its first use, and the `/setup` page closes.

## 7. Check

```bash
curl -s https://panel.example.com/api/health
systemctl status atc-panel atc-agent --no-pager
```

The health response must be `{"ok":true,"version":"<version>","db":"ok","setup":"done",...}`, and both services must be `active (running)`.

## 8. Next steps

- **Dashboard → Server**: CPU, memory, disk and service state.
- **Security**: the firewall, SSH settings, fail2ban, authorized keys.
- **Sites**: a domain name, a static site or a reverse proxy. To change the panel's own address later, use **Sites → Panel address**. There you also choose whether visitors who arrive with `http://` are sent to HTTPS (on by default), and whether the names with www and without www are redirected to each other (root → www or www → root). The same two options are also in the **Access and redirects › Redirects** window of every site.
- **Cloudflare or a load balancer**: Cloudflare is recognized by itself (if your domain names resolve to Cloudflare's addresses). Name any other proxy in the **Sites → Front proxy** tab. Otherwise all visitors appear to come from the same address. In Cloudflare, set the SSL/TLS mode to **Full (strict)**. The **Flexible** mode connects to the server over http, and on sites with automatic HTTPS turned on it causes an endless redirect. In the same tab you can require Cloudflare's client certificate ([Sites, Front proxy](sites.md#front-proxy)).
- **Your own certificate**: **Sites → Certificates → Upload your own certificate…**. The panel does not renew it, and it warns you before it expires.
- **Private images**: add the registry's sign-in details to the **Docker → Settings → Private registry accounts** card.
- **Apps**: deploy apps from a Git repository, from a connected Git account or from an archive. Add a GitHub, GitLab or Gitea account in the **Git accounts** tab.
- **Backups**: the installation asks for the time of the nightly backup. Later you change it in the **Schedule** section of the **Backups** page (once it is saved there, the installation no longer asks). You manage the disks where backups are kept, and restore, from there. You add a new disk on the **Server › Disks** page, then choose it in **Backups › Repositories**. The results and limits of backups: [backups.md](backups.md).
- **Settings → Updates**: update with one click when a new release comes out. If the health check does not pass, the panel goes back to the previous release by itself.

## 9. Updating and reinstalling

Running the same installation command again is safe: the app is updated to the latest release, and `/etc/atc-server` and `/var/lib/atc-server` are kept. Updating from the panel is enough for normal use. If you cannot sign in to the panel, `sudo atc update` does the same job from the command line: it downloads the release from the repository chosen in **Settings → Updates**, with the saved token and the waiting time set there, verifies its digest and installs it with the new release's own installer. If the setting cannot be read, it says so and installs the newest release of the default repository.

Installation and updating protect the release that is running:

- The new release is first tried on a separate port with a copy of the database. If it does not start, the active release does not change at all.
- If one of the steps after the switch fails, the panel goes back to the previous release, the previous settings and, if needed, the database from before the update. These steps are the systemd units, the configuration, the restart of the services and Caddy.
- In the health check, besides the panel, the root agent must answer with the same release, be able to do a basic management action, and Caddy must be running.
- Just before the switch, an update record is written to disk: the previous release, the new release, a copy of the configuration and of the Caddy settings, and the place of the database copy (`/var/lib/atc-server/.update`). The record is deleted when the update ends.
- If the power fails or the server crashes in the middle of an update, the `atc-update-recover` service runs at boot, before the panel, the agent and Caddy, and reads the record. If the new release has not passed the health check, it goes back to the previous release, its units, its settings and, if needed, the database from before the update. If it has passed, it only does the remaining cleanup and stays on the new release. Half-finished package folders are also deleted. You can see what was done with `journalctl -u atc-update-recover`.

Installation and updating also protect the server and the apps on it:

- The release is downloaded already built for your processor (amd64 or arm64), and nothing is built on the server. If it does not fit the server, or if you ask for it with `ATC_BUILD=1`, it is built on the server from the source in the same package. Releases before 1.93.0 are always built on the server. The next two items are for the cases where a build runs.
- The build runs with low CPU and disk priority. If memory runs short, the kernel kills the build first, not your apps and databases. If the build does not finish in an hour, it is stopped and the running release does not change (you can change the time with `ATC_BUILD_SECONDS`).
- The build needs about 700 MB of memory next to everything that is running. If free memory plus swap space is under 1.5 GB, the installer opens a temporary swap file for the length of the build (`/opt/atc-server/.build-swap`, in steps of 512 MB) and removes it when the build ends. It was measured on a test system with 1 GB of memory that runs one app, one database and Docker: without swap space the build is killed within seconds, and with 1 GB of swap space the update ends in 48 seconds and the app keeps answering without a break. On servers that run inside a container (LXC, OpenVZ), a swap file cannot be opened. There, if free memory is under 1.75 GB, the update does not start at all, and the panel says how much memory it needs. Stop an app or add memory to the server, then try again.
- The panel shows the memory limit of the server that runs inside a container, not the memory of the machine it stands on. When the limit is near, app builds and new containers are not started either. Stopping, deleting and rolling back can always be done.
- Before installation starts, the disks are checked for enough room, and they are watched during the build. If the room runs out, the installation stops and the half-finished folders are deleted.
- System packages are touched only if something is missing. If another package operation is running (for example the daily security patches), it waits for up to two minutes. A package repository that does not answer does not stop the update.
- The panel's Node changes together with the release: the new Node is prepared next to the new release and takes effect at the moment of the switch. If it goes back to the previous release, it goes back to that release's Node too. Node folders that no release uses are deleted at the next update.
- The temporary folders and files that an interrupted installation leaves behind are cleaned up at the next installation.
- Downloads are dropped within a minute when no connection can be made or no data arrives, and they are tried again three times.
- When no GitHub token is set, the panel takes the release files from the public download addresses. If GitHub's hourly request limit is full, it tells you when the limit will lift.

Only one of installation, update and `atc restore` runs at a time. A second update, a switch to a previous release or a release deletion given from the panel is also refused in the meantime. The second one stops at once with "another installation, update or restore is in progress".

## 10. Important paths

| Path | Content |
| --- | --- |
| `/opt/atc-server/current` | The running release (the last three releases are kept under `releases/`) |
| `/opt/atc-server/runtime` | The panel's own Node (the `node` link points to the Node folder of the running release) |
| `/etc/atc-server/panel.env`, `agent.env` | Configuration. You do not edit it by hand; the installation script writes it |
| `/var/lib/atc-server` | Database, uploads |
| `/var/backups/atc-restic` | The default backup repository (restic). Other repositories appear in **Backups › Repositories** |
| `/var/backups/atc-server` | The panel's own copies: the output of `atc backup` and the state before a restore |
| `/run/atc-server/agent.sock` | The socket between the panel and the agent |
| `/usr/local/sbin/atc` | The command line: `sudo atc doctor`, `logs`, `backup`, `restore`, `recover`, `pair`, `setup`, `update`, `uninstall`. It runs the installed release's scripts with the panel's own Node, so the server needs no separate Node or npm. `atc help` lists the commands. `atc logs --panel` or `--agent` follows the log of only one of them. `atc setup --backup-cron "0 3 * * *" --yes` sets the time of the nightly backup and restarts the panel. It has no effect once a backup plan was saved in the panel; change the time there. |
| `/var/lib/atc-server/.update` | The record of an update that is in progress. It is deleted when the update ends |

## 11. Troubleshooting

```bash
sudo journalctl -u atc-panel -n 100 --no-pager
sudo journalctl -u atc-agent -n 100 --no-pager
sudo journalctl -u caddy -n 50 --no-pager
```

- **The certificate could not be issued**: follow the steps in [If the certificate cannot be issued](#if-the-certificate-cannot-be-issued) below.
- **The page opens but sending a form gives 403**: you probably entered the panel with an address different from the one given at installation. Fix the address in **Sites → Panel address**, or run the installation again with the right `--domain`.
- **The panel does not open at all**: follow the steps in [If the panel does not open](#if-the-panel-does-not-open) below.
- **`/setup` does not open**: the setup is complete. Use the sign-in page.
- **You cannot sign in to the panel (password, two-step sign-in, lock, VPN)**: see the section [Signing in to the panel again](#12-signing-in-to-the-panel-again) below.
- **The panel does not open after HTTPS was turned on without a domain name**: port 443 is closed from outside, or the server's address has changed. Open the port. If that does not work, `sudo atc setup --no-ssl --yes` puts the panel back on plain http ([Sites](sites.md#https-without-a-domain-name)).
- **You are asked to sign in again soon after signing in (panel without a domain name)**: in plain http mode the session is bound to the address it was opened on. When your connection's address changes, you are asked to sign in again. This bond does not exist with HTTPS.
- **Lost TOTP device**: on the sign-in screen use one of the recovery codes, then turn two-step verification off and on again in **Settings → Sign-in security**.

### If the installation script stopped

The script writes the reason on the `ERROR:` line. After you fix it, run the same command again. It starts from the beginning, not from where it stopped, and it does not damage what it has done.

| In the message | Cause | What to do |
| --- | --- | --- |
| systemd is not running | WSL, or a container without systemd | Install on a real or virtual server |
| its port is used by another program | 80, 443 or the panel's port is taken | Stop that program. For the panel's port, give `--port <n>` |
| release information could not be fetched | GitHub cannot be reached, or your address has reached the hourly request limit (403) | Try an hour later, or give a token with `--token-file` |
| SHA-256 does not match | The download is corrupt or modified | Try again. If it repeats, do not install and report it |
| no room on the disk, killed for lack of memory | No room was left for the build | Free some room, add memory or swap space |
| the panel did not start healthy | The service started but did not answer | `sudo atc doctor`, then the steps below |

### If the panel does not open

The panel being down does not stop your sites and apps. In order:

1. Run `sudo atc doctor`. It tells you which part gives an ERROR. What it checks: the panel and agent services, Caddy, Docker if it is installed, the panel's failed units, free room and free inodes on the disks, a half-finished update or restore, the soundness of the database, the Node version, and whether the panel really works together with the agent.
2. Look at which one has stopped with `systemctl status atc-panel atc-agent caddy`. Start the stopped service with `sudo systemctl restart <service>`. If it keeps falling, the reason is in the `journalctl` commands above.
3. If `curl -s http://127.0.0.1:3900/api/health` answers from inside the server, the panel is running. The problem is in Caddy, in DNS or in the firewall.
4. Look at the disk with `df -h`. The panel reserves room beforehand, enough to start, sign in and clean up even when the disk is full (the `panel.db-room` file is for this, do not delete it). If that too is used up, free some room and restart the panel. The **Disk** box on the home page shows what takes up the room.
5. If the log says `Invalid configuration`, fix that line in the `/etc/atc-server/panel.env` file.
6. If the database line gives an ERROR: [If the panel database is damaged](backups.md#if-the-panel-database-is-damaged).

### Going back to the previous release after an update

If an update does not pass the health check, the panel goes back to the previous release by itself. If the new release starts but something you need does not work on it:

- **If the panel opens**: go back to the old release from the **Installed releases** card in the **Settings → Updates** tab.
- **If the panel does not open**, from the command line:

```bash
ls /opt/atc-server/releases
sudo bash /opt/atc-server/current/install/update.sh --id elle --switch /opt/atc-server/releases/<folder>
tail -n 30 /var/log/atc-server/update-elle.log
```

After the switch, a health check is made. If it does not pass, it goes back to the release you left. When you switch to a newer release, the panel is stopped and the database is copied; if the switch goes back, the database goes back too. When you switch to an older release, the database stays as it is. If there is a change that the old release cannot read, the switch is refused without touching anything, and the log writes the reason and the command to run. The command is the same, with the copy from before the update at its end:

```bash
sudo bash /opt/atc-server/current/install/update.sh --id elle --switch /opt/atc-server/releases/<folder> \
  --database /var/backups/atc-server/pre-update-….db
```

The panel stops, the copy is put in place and the old release starts with it. **What the panel recorded after that copy is lost** (sites added to it, settings, history). The sites, apps and databases themselves are not touched. The database you leave is kept in the same folder as a new `pre-update-….db`. Do not restore the copy on its own with `atc restore`: the new release that runs would change it again when it starts.

The last three releases stay on the disk. To go back to an older one, use the installation command with `--release vX.Y.Z`. If that release cannot read the database either, the installer stops before the build and names the `--database` option to add.

### If the agent does not start

Its sign: the panel opens, but the Server, Sites and Apps pages say the agent cannot be reached. Sites, apps and databases keep running meanwhile.

1. `systemctl status atc-agent --no-pager` and `sudo journalctl -u atc-agent -n 50 --no-pager` show the reason.
2. Restart it with `sudo systemctl restart atc-agent`.
3. `ls -l /run/atc-server/agent.sock` must show the socket. `sudo atc doctor` also tests whether the panel really talks to the agent.
4. If it started right after an update, go back to the previous release (the section above).
5. If files are missing or changed, run the installation command again. The settings and data are kept, and the units and the program are written again.

### If the certificate cannot be issued

1. **Does the name come to this server?** `dig +short panel.example.com` must return the server's public address. If the server has no IPv6 address, do not put an AAAA record on the name: the certificate authority tries IPv6 first.
2. **Are 80 and 443 open from outside?** Look at the firewall on the server and at your provider's. From another network, `curl -I http://panel.example.com` must get an answer.
3. **Why was it refused?** `sudo journalctl -u caddy -n 100 --no-pager | grep -i -E 'acme|certificate'`. If it says `rateLimited`, too many requests were made for the same name. Trying again before the time is up makes the waiting time longer.
4. **If it is behind Cloudflare**, the SSL/TLS mode must be **Full (strict)**, or the certificate must be obtained through the DNS provider (**Settings → DNS**).
5. After you remove the cause, press the **Try again** button in the **Sites → Certificates** tab for the site. For the panel's own name, `sudo systemctl restart caddy` is enough.

In the meantime, `sudo atc setup --no-ssl --yes` opens the panel with plain http so that you can sign in. When the certificate problem is solved, put it back with `sudo atc setup --ssl --yes`.

### If a key or a password is lost

| What is lost | What happens | What to do |
| --- | --- | --- |
| Panel password, two-step sign-in device | You cannot sign in to the panel | [Signing in to the panel again](#12-signing-in-to-the-panel-again) |
| `APP_KEY` (`/etc/atc-server/panel.env`) | The passwords, tokens and environment variables saved in the panel cannot be read | This file is also inside the backup archives and the backups in repositories: `sudo atc restore --latest` picks the newest copy whose key opens the secret values, and brings the database and the settings together with it. When the database holds secret values, `atc setup` does not write a new key into a configuration that has no key, and it shows this path. If there is no backup either, the key cannot be produced again: `sudo atc setup --new-key` writes a new key, and you enter every saved secret value again. |
| The password of the backup repository | The backups in the repository cannot be opened. The password cannot be cracked or reset | While the password is saved, the panel keeps taking and restoring backups but does not show the password. While the panel is running, create a new repository with a password you know, and take a backup at once. |

So keep the repository password and at least one backup outside the server.

## 12. Signing in to the panel again

For someone who cannot sign in to the panel but has root rights on the server. Sign in to the server with SSH or from the provider's web console and run these commands:

```bash
sudo atc recover password
```

| Command | What it does |
| --- | --- |
| `password [user]` | Asks for the new password and saves it. The password you type is not shown on the screen. The user's open sessions are closed and the passkeys are removed. |
| `disable-2fa [user]` | Turns off two-step sign-in. After you sign in, set it up again in **Settings → Sign-in security**. |
| `unlock` | Removes the locks that came from wrong password and verification code attempts. |
| `open-access` | Removes the "VPN only" rule for the panel and SSH. The other VPN rules stay. |
| `new-key` | Changes the encryption key (`APP_KEY`) and encrypts all the secret values in the database again with the new key. The panel is down for a few seconds meanwhile. Sessions stay open. |

At the end of every command the panel restarts, and what was done is written to the audit log. The user name is needed only when there is more than one panel user. The new password goes through the panel's own rules (at least 12 characters, and it cannot be a common password or contain the user name). The commands do not run at the same time as an installation, an update or a restore. If one is in progress, they stop at once.

After it removes the rule, `open-access` checks through Caddy that the panel really opens. It also opens the SSH ports again in the firewall every time it runs. If the panel is still closed, it does not say "removed". It writes the reason.

If a key change is cut off halfway, for example by a power failure, the next start of the panel completes it by itself (running the same command again also completes it). `atc doctor` shows a change that was left half done. Old backup archives and the backups in repositories carry the old key inside them and keep opening. Only the copies on the server that hold just the database (the copies from before an update, the copy of the nightly backup) are written again with the new key. If the key has come into someone else's hands, change not only the key but also the passwords and tokens saved in the panel.

If SSH is also open only to the VPN and the VPN is not running, you sign in to the server from the provider's web console (VNC, serial console).

## 13. Removal

```bash
sudo atc uninstall
```

The script first writes what it will do and asks for confirmation. It deletes no folder. When you run the installation command again, the panel continues from the same place. The remote disks removed with `--stop-hosting` are also mounted again by themselves at the agent's first start after the reinstallation.

| Option | What it does |
| --- | --- |
| (no option) | Removes only the panel and its agent. Sites, apps, scheduled tasks and the VPN keep running. |
| `--stop-hosting` | Also stops the apps, tasks and remote disk mounts that were set up from the panel, and returns Caddy to its own configuration. At the end it lists the folders that you can delete by hand. |

In both cases it does not touch containers, server users, backups, SSH and firewall settings, or the WireGuard tunnel. If an SSH or firewall change is waiting for confirmation ([trial period](security.md)), the script ends it and says so: the settings at that moment stay, and it does not go back to the earlier settings.

**Ports that are open only through the VPN stay closed.** The rules in the firewall stay where they are. At the end the script writes them, each with the command that deletes it. A port that a container publishes skips the firewall, so it is closed separately on the Docker side, and those rules are deleted when the server restarts. While the panel is there, the agent sets them up again. After a removal, a small `atc-vpn-guards` unit that the script leaves behind does this job (it reads the rules from the `/etc/atc-vpn-guards` folder and sets them up before Docker starts). The script writes which ports are protected this way and the command that removes the unit. When you install the panel again, the agent takes the job back and removes the unit itself.

If you gave the backup repository a password, the backups cannot be opened without it. Before you delete the `/var/lib/atc-server` folder, make sure you have the password saved: the panel keeps it in the database in this folder.

### Deleting everything

If you will give the server to someone else or install from zero, delete everything by hand. These commands **cannot be undone**: the sites, the app files, the databases and the backups on this server are gone. First make sure that the backup you need is somewhere else. The databases and store apps installed from the panel are containers. The `docker` lines delete all the containers and their volumes on the server.

```bash
sudo atc uninstall --stop-hosting
sudo docker ps -aq | xargs -r sudo docker rm -f
sudo docker volume ls -q | xargs -r sudo docker volume rm
sudo rm -rf /opt/atc-server /etc/atc-server /etc/atc-vpn-guards /var/lib/atc-server /var/lib/atc-walls /var/lib/atc-rewind \
  /var/log/atc-server /var/cache/atc-server /var/backups/atc-server /var/backups/atc-restic \
  /root/.pm2 /etc/caddy/atc-certs /var/lib/caddy \
  /srv/apps /srv/sites /srv/site-builds /srv/stacks /srv/atc-git /etc/caddy/atc.json \
  /var/log/caddy
sudo userdel atc-panel; sudo userdel atc-build
```

`/var/backups/atc-restic` is the panel's own backup repository and it has no password: it holds the key of all secrets, the panel's database, the database dumps and the files. If you made a repository in another folder of this server from the **Backups** page, or if this server keeps the backups of other panels, delete those folders too. `/etc/caddy/atc-certs` and `/var/lib/caddy` hold the private keys of the certificates.

The server accounts of the apps and of the sites built on the server stay. You can see them with `getent passwd | grep -E '/srv/(apps|site-builds)'` and delete them with `sudo userdel <name>`. If you installed PHP, remove the versions in the **Apps › Versions** tab before the removal. Their packages, repository and nginx go too. If you do not want the Caddy and Docker packages, `sudo apt purge caddy docker-ce docker-ce-cli containerd.io` removes them. The remote backup repository is not touched.
