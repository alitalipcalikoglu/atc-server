# ATC Server

[Türkçe](README.md)

[![Latest release](https://img.shields.io/github/v/release/alitalipcalikoglu/atc-server?label=release)](https://github.com/alitalipcalikoglu/atc-server/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

A control panel for Ubuntu and Debian servers, managed from the browser. It installs with one command. You manage sites, Node, PHP and Docker apps, databases, the firewall and SSH, backups, notifications and the panel's own updates from the web interface. The interface is available in Turkish and English, and it also works on a phone.

![Panel home page](docs/ekran-goruntuleri/panel.webp)

| | |
| --- | --- |
| ![Sites](docs/ekran-goruntuleri/siteler.webp) | ![App details](docs/ekran-goruntuleri/uygulama.webp) |
| ![Docker](docs/ekran-goruntuleri/docker.webp) | ![Backup contents](docs/ekran-goruntuleri/yedekler-icindekiler.webp) |

All pages and windows: [screenshots](docs/ekran-goruntuleri/README.md).

## Features

| Page | What you can do |
| --- | --- |
| **Server** | Live CPU, memory, disk and network use; mounting remote disks (SMB, NFS, SFTP, S3, WebDAV); time, language, DNS, swap space and automatic security patches; scheduled tasks (commands that run in an app's environment, run history and output, a notification on failure, moving existing crontab lines into the panel) |
| **Server › Services** | systemd services, processes, the system journal, package updates |
| **Terminal and Files** | Windows you open from the menu on every page: a shell in the browser; file upload, edit, copy, move and archive |
| **Other servers** | The use and alerts of the servers you connect, in one list; a notification for a server that does not answer; installing on a new server over SSH |
| **Sites** | Publish a static site (built from its source if you want), a reverse proxy or an app; automatic HTTPS, certificate tracking, a certificate with DNS validation for a wildcard domain (`*.example.com`), rollback to an earlier release; see the DNS records of your domains and point them to this server at the provider, and delete those records when a site is deleted (Cloudflare); www redirect, custom redirects, password protection, IP allow list, maintenance page, response headers, browser cache times, and purging the Cloudflare cache (after every deploy if you want); access log, rate limit and web application firewall (OWASP rules); path routing (`/api` to another app), uploading your own certificate, the real visitor address behind Cloudflare and a load balancer |
| **Monitoring** | An availability check for a site, an app or any open address: interval (1 minute to 24 hours), expected status code, text to look for, how many failures count as down; response time chart, uptime ratio, a notification when it goes down and when it recovers |
| **Apps** | Node and PHP apps: deploy from a GitHub, GitLab or Gitea account, from a Git address or from an archive; monorepo subfolder, submodules and Git LFS; automatic deploy on push (GitHub, GitLab, Gitea); npm, pnpm, Yarn and Bun; a Node or PHP version for each app (7.4–8.6, with Composer and WordPress setup), environment variables, live log; CPU and memory history, a warning when memory nears its limit |
| **Docker** | Containers, images, volumes, networks and Compose stacks; an app from a Git repository that has a Dockerfile (build on the server, deploy on push, roll back to the previous image); image search, console, log; CPU and memory history for each container |
| **Databases** | PostgreSQL, MySQL, MariaDB, MongoDB, Redis and Valkey: install, connection details, view and edit records and run queries, back up and restore |
| **Security** | Firewall, SSH settings, Fail2ban, users and keys, a list of findings |
| **VPN** | WireGuard (Server › VPN): setup, adding devices (QR code and configuration file), connection status, last handshake and traffic; opening a site, an app, the panel, SSH or a port only to chosen devices (Caddy, the firewall and Docker ports close together, and nobody gets in while the VPN is off); private DNS inside the VPN |
| **Backups** | Scheduled backups (restic), several repositories; restore a site, an app, a database or a Docker stack in place from a backup with one click |
| **Notifications** | Email, Telegram, ntfy, webhook and browser notifications |
| **Settings** | Account, two-step verification, sessions, several users and a read-only role, maintenance, panel updates; DNS provider (Cloudflare API token); audit log (who did what and when; filter and CSV) |
| **App store** | 51 ready-made apps (WordPress, Ghost, Nextcloud, Immich, Paperless-ngx, Vaultwarden, Keycloak, n8n, Grafana, Metabase, Umami, Gitea, Forgejo, BookStack, Vikunja, Jellyfin and others) install as a Docker Compose stack after a few questions: passwords are generated (shown once), an HTTPS site with your domain is created if you want, and the data goes into the Docker backup. Update to a new version of a template after a backup is taken first, and remove with or without data. You can write your own templates in the panel (live preview) or **add from a source**: you give a Docker Hub link, an image name, any public Git repository or the address of a compose file; the panel works out the questions, the web port and the volumes, checks the source for new versions every night, and shows you the difference and applies it with your approval. Changes in the images of installed apps are also checked every night |
| **REST API** | `/api/v1`: server, sites, apps (deploy, start, stop), containers, backups and jobs; keys with read/write permission for each section, with an expiry and an IP restriction (Settings › API); OpenAPI 3.1 document at `/api/v1/openapi.json` |

Long jobs (backup, deploy, copy) run in the background at low priority. Your sites and the panel keep answering while they run.

## Requirements

- [A supported operating system](#supported-operating-systems) (amd64 / arm64), root access
- At least 1 GB RAM and 10 GB disk
- Ports 80 and 443 open for outside access. These two ports must be free on the server: the panel does not install next to a running nginx or Apache
- Optional: a domain name pointed to the server (for automatic HTTPS)

## Supported operating systems

The list contains only versions that were tested with a fresh install. On any other system, the installation stops without touching anything.

| Operating system | Test environment | Last test |
| --- | --- | --- |
| Ubuntu 22.04 LTS | Virtual server (arm64) and clean system (amd64, arm64) | 2026-12-23 |
| Ubuntu 24.04 LTS | Clean system (container), amd64 and arm64 | 2026-12-23 |
| Ubuntu 26.04 LTS | Clean system (container), amd64 and arm64 | 2026-12-23 |
| Debian 12 | Clean system (container), amd64 and arm64 | 2026-12-23 |
| Debian 13 | Clean system (container), amd64 and arm64 | 2026-12-23 |

The test (`npm run test:os`) is the same on every system and uses the panel's own forms:

- **System:** installation, firewall, SSH port, automatic patches, language, users, fail2ban, package updates, Docker installation.
- **Sites and apps:** publishing with a zip, rollback, stop and start; installing open projects from GitHub unchanged (plain HTML, Express, SvelteKit, Next.js, Nuxt with pnpm, Astro).
- **Data:** backup and restore for PostgreSQL, MySQL, MariaDB, MongoDB, Redis and Valkey; a Docker stack and volume; restoring files and a database from the backup repository; restoring a changed or deleted site, app, database and Docker stack in place from a backup.
- **Restart:** everything comes back by itself when the system is shut down and started again, and nothing is left behind after removal.

Things a container cannot test were tested only on the Ubuntu 22.04 virtual server: the DNS setting, swap space, disks and remote disks. The clean system tests run on both architectures (last full run: 1.62.2). No long-running test has been done on an amd64 virtual or physical server.

## Installation

```bash
curl -fsSL https://raw.githubusercontent.com/alitalipcalikoglu/atc-server/main/install.sh | sudo bash -s -- --lang en
```

The script installs packages, an isolated Node runtime, Caddy and the systemd services. This single line asks no questions: the panel opens at `http://<server-ip>`, and you give the domain name later in the panel. If you download the script and run it with `sudo bash install.sh --lang en`, it asks for the panel port, domain name, SSL and backup time at the end (Enter = default). When it finishes, it prints the panel address and a one-time setup token.

With a domain name:

```bash
curl -fsSL https://raw.githubusercontent.com/alitalipcalikoglu/atc-server/main/install.sh \
  | sudo bash -s -- --lang en --domain panel.example.com --ssl --yes
```

Use `--release vX.Y.Z` for a specific version (at least v1.30.0: earlier versions are unsigned and are not installed), and `sudo ./install.sh --from /path/to/copy` to install from a local copy. Running it again is safe: the app is updated, and the configuration under `/etc/atc-server` is kept.

### Verify before you install

The single line above runs the downloaded script at once. If you want to see first that the script is the version the publisher signed, use the `install.sh`, its SHA-256 digest and its signature, which are published with every release:

1. Download the script, its digest and its signature, and check the digest:

```bash
mkdir -p ~/atc-kurulum && cd ~/atc-kurulum
adres=https://github.com/alitalipcalikoglu/atc-server/releases/latest/download
curl -fsSL -O "$adres/install.sh" -O "$adres/install.sh.sha256sum" -O "$adres/install.sh.sig"
sha256sum -c install.sh.sha256sum
```

2. Write the publisher keys (this list is the same as the `install/release-signing.pub` file of every release):

<!-- release-signers -->

```bash
cat > allowed_signers <<'EOF'
# active: RELEASE_SIGNING_KEY
atc-server-release namespaces="atc-server-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAII8WX5bpylTJV5YnRm5V1PtXW85qERRM8aPgcVo+MnDc
# next: RELEASE_SIGNING_KEY_NEXT
atc-server-release namespaces="atc-server-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMvglg1IR57AMhWdAN2aRKPktewCeXMrVEarE8LNRwQs
EOF
```

<!-- /release-signers -->

3. Verify the signature. It must print `Good "atc-server-release" signature`. If it prints anything else, do not run the script:

```bash
ssh-keygen -Y verify -f allowed_signers -I atc-server-release -n atc-server-release \
  -s install.sh.sig < install.sh
```

4. Run the verified script (the options are the same, for example `--domain panel.example.com --ssl --yes`):

```bash
sudo bash install.sh --lang en
```

While it runs, the script also verifies the release package it downloads with the same keys. Details: [Release signing](docs/en/release-signing.md).

Step-by-step instructions, the firewall and troubleshooting: [docs/en/installation.md](docs/en/installation.md).

## First sign-in

1. Open `https://your-domain/setup` in a browser (`http://<server-ip>/setup` if you have no domain).
2. Enter the setup token and create the administrator account. The panel opens.
3. Recommended: turn on two-step verification (TOTP) in **Settings → Sign-in security** and keep the recovery codes.

You can also give the domain name later: the **Sites → Panel address** tab updates Caddy and moves the panel to the new address.

## Updating

**Settings → Updates** checks the GitHub releases. You update with one click. If the health check fails, the panel returns to the previous release by itself. The last three releases are kept on disk, and you can go back to the previous one if you want.

From the terminal: run the same installation command again.

## Documentation

The documents follow the same order as the panel's menu. The full list: [docs/en/README.md](docs/en/README.md).

| | |
| --- | --- |
| Getting started | [Installation](docs/en/installation.md) · [Panel security](docs/en/panel-security.md) |
| Tools | [Terminal](docs/en/terminal.md) · [Files](docs/en/files.md) |
| Server | [Server](docs/en/server.md) · [VPN](docs/en/vpn.md) · [Security](docs/en/security.md) |
| Hosting | [Other servers](docs/en/servers.md) · [Sites](docs/en/sites.md) · [Apps](docs/en/apps.md) · [Docker](docs/en/docker.md) · [App store](docs/en/store.md) · [Databases](docs/en/databases.md) · [Mail](docs/en/mail.md) |
| Monitoring and backup | [Monitoring](docs/en/monitoring.md) · [Notifications](docs/en/notifications.md) · [Backups](docs/en/backups.md) |
| Panel | [Settings](docs/en/settings.md) · [REST API](docs/en/api.md) · [Release signing](docs/en/release-signing.md) |
| Reference | [Glossary](docs/GLOSSARY.md) (in Turkish) · [New operating system](docs/en/new-operating-system.md) |

## Architecture

- **Panel:** a SvelteKit app that runs as the unprivileged `atc-panel` user (`atc-panel.service`).
- **Agent:** a small service with root rights (`atc-agent.service`). It talks to the panel over a Unix socket, and every request is validated against a schema.
- **Caddy:** the reverse proxy for the panel and the sites, with automatic HTTPS.
- Files: the app is in `/opt/atc-server`, the configuration in `/etc/atc-server`, the data in `/var/lib/atc-server`, and sites and apps in `/srv`.

## Development

Node 26 or later is required.

```bash
npm install
npm run dev          # http://localhost:5173
npm run check        # type check (panel and agent)
npm run lint         # prettier + eslint + dup-check
npm run test:unit    # unit tests
npm run test:affected  # only the tests the change affects
npx playwright test  # all end-to-end tests
```

Code layout, adding a new action or page, lint rules, queues and cutting a release: [docs/en/development.md](docs/en/development.md). Adapting to another operating system: [docs/en/new-operating-system.md](docs/en/new-operating-system.md).

For changes, see [CHANGELOG.md](CHANGELOG.md). For the plan, see [plan.md](plan.md). For the state, see [project_state.md](project_state.md). For decisions, see the pages in [docs/decisions](docs/decisions).

## License

MIT. For details, see the [LICENSE](LICENSE) file. The software used and its licenses: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

To report a bug, [open an issue](https://github.com/alitalipcalikoglu/atc-server/issues/new/choose). Do not report a security hole in public: [SECURITY.md](SECURITY.md).
