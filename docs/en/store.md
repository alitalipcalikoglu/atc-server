# App store

The **App store** (with the same name in the menu) installs apps such as WordPress, Nextcloud, n8n and Grafana as a Docker Compose stack after a few questions. Every app is a **template**: the panel asks its questions, generates the passwords, installs the stack and, if you want, opens the HTTPS site with your domain name. The data stays in named volumes and is included in the Docker backup.

## Apps

### Built-in templates

51 templates come with the panel: Actual Budget, Audiobookshelf, Beszel, BookStack, changedetection.io, code-server, Directus, Docmost, draw.io, Etherpad, Firefly III, Forgejo, FreshRSS, Ghost, Gitea, GlitchTip, Gotify, Grafana, HedgeDoc, Immich, Jellyfin, Joomla, Kavita, Keycloak, Kimai, linkding, Linkwarden, listmonk, Matomo, Mealie, Memos, Metabase, Miniflux, n8n, Navidrome, Nextcloud, NocoDB, Node-RED, ntfy, Paperless-ngx, PLANKA, Pocket ID, Restic Server, Roundcube, Stirling-PDF, Umami, Uptime Kuma, Vaultwarden, Vikunja, Wiki.js and WordPress. You filter by category and search by name.

### Installation

In the window that opens with **Install…**:

- **Stack name**: lowercase letters, digits, hyphens and underscores. It goes at the start of the names of containers and volumes.
- **Domain**: optional. If you give it, a site is opened with this name. The domain name must point to this server. If HTTPS is ticked, the certificate is obtained automatically. Some apps work only on their own domain name. For them, the domain name is required. It can also be added later (see **Web access**).
- **Open the site to me alone at first**: appears for apps whose administration is open to whoever comes first, to a known password or to everyone, and it is on by default. The site stays closed to others until you are ready (see **The site opens to you first**).
- The questions of the template. For the password fields you leave empty, a strong password is generated. Database and cache passwords that are part of a connection address can only have letters without accents, digits and `. _ ~ -`.

The generated passwords are shown **once** after installation. Copy them before you close the window. The stack appears under **Docker › Stacks**.

### Where the answers are kept

An answer is one line of at most 500 characters. Quotes and the `$` sign can be used, except in the passwords that go into a connection address (described above). The answers are in the stack's `.env` file, written so that Compose does not interpret them. Only root on the server can read the file. In the panel's database, the answers are stored encrypted with `APP_KEY`.

### Web access

Web access to the app is given only through a **site**: the site is connected to the container and opens with HTTPS. Templates do not publish the web port to the server's ports. The template's own extra environment variables `ATC_DOMAIN`, `ATC_URL`, `ATC_HTTPS` (`true` or `false`) and `ATC_STACK` are given by the panel.

To give the domain name after installation, choose **Add a domain…** from the app's menu in the **Installed** tab. The panel opens the site (if you opened a site for that app by hand, it connects it), writes the address into the `.env` file and restarts the app. If you change the site's domain name or its HTTPS setting later, the row says **The app does not know its new address**. **Write the address into the app…** in the same menu restarts the app with the new address. If the app does not start with the new address, the old setting comes back. The DNS record of the domain is added only after the app has started with the new address.

Some apps keep their address in their own database (Nextcloud, WordPress, BookStack, Matomo). The new address is written into those as well. A different address that you set by hand in the app stays as it is.

In some apps anyone who knows the address can still sign up after the first account. The installation window asks about it with the **Sign-up** question; where it cannot be asked, the note of the app says how to close it. If only you use the app, choose closed sign-up or [protect the site with a password](sites.md).

### The site opens to you first

In some apps the first person who comes becomes the administrator, some come with a password everyone knows, and some ask for no password at all. The site is open to the internet the moment you give a domain name, so somebody else can be there before you. For these apps the site opens to you alone at first:

1. Open the site from the window that appears after the installation, or from the page of the site. Your browser is let in. Others see a page that says the site is not open yet (403).
2. Set up your administrator account or change the preset password. If the app asks for no password, set a site password on the **Access** tab of the site.
3. On the page of the site, choose **Open the site to everyone…**.

- **The link is like a key:** everyone who opens it is let in, so do not share it. After seven days it runs out and the site is closed to everyone. **Renew the link…** on the page of the site gives a new one; the old link and the browsers it let in stop working at that moment. The link also ends when the site is opened to everyone.
- **It is not safe without HTTPS:** the link, the cookie and the password you set up cross the network unencrypted. The panel warns you; turn HTTPS on first, then renew the link.
- **It closes the site alone:** if your own template opens a port outside the server (`ports:`, `network_mode: host`), the app is seen there too. The panel does not install such a template with this choice and names the port; bind the port to `127.0.0.1`. A port opened later is shown on the page of the site. None of the built-in templates opens a port.

A phone app or another program can connect to the site only after it is opened to everyone.

## Installed

### Updating

- Every day at 04:41, the panel looks at the images of the installed apps and at the source of the templates that came from a source. For the tags, only a HEAD request goes to the image registries. If one of an installation's images is new, the row shows the **New image available** label, and the first time the installation finds a new image, a **New image for a store app** notification is sent once (see [Notifications](notifications.md)). You can also look by hand with **Check the source now**.
- When a new version is found in the source, the template does not change by itself. **Review the new version…** shows the **difference** in the compose file. New variables are added as questions, and questions whose rule or default changed in the file follow it. The window names both. The questions you changed stay as they are. You say **Take the new version**, and if you confirm, the template moves to the new version. An update is offered to the installed apps, and they do not change until you update.
- **Installed › Update…**: the images of the new version are pulled while the app is running. Then the stack's file is written with the template's new version, and the containers that changed are created again. There is a short outage. Your answers and your data are kept. If the new version needs an answer that has no default value, or an old answer is not valid any more, the window asks for those fields only. The update does not start until you fill them in. While the images are being pulled, you can leave the job with **Stop**. Nothing has changed up to that point.
- If you edited the stack's file by hand after installation, the window says so and shows the difference. If you confirm, the current file and `.env` are kept in the stack's folder with the `.previous` extension. The values you changed by hand in `.env` stay in the new version: the panel writes only its own address lines, the answers the window asks for and new lines the file does not have yet. An update that only renews the images of the same version does not touch the file.
- If the **Back up first (to every repository)** option is ticked, a backup is taken before the update. If the backup ends incomplete or failed, the update does not start. If there is no backup repository at all, the update is made without a backup, and the window says so. If you asked for a backup and the repository was deleted in the meantime, the update does not start.
- A tag in a template (such as `postgres:17`) can be renewed in the image registry, so one template can install different images on different days. The panel records the digest (`sha256`) of the installed images. Going back and restoring use this digest.
- If the update fails (including when the new version closes as soon as it starts, or when its page answered before the update and does not answer within 10 minutes after it), or if the panel shuts down in the middle of the update, the previous compose file and settings are written back with the digests of the previous images, and the app is restarted. The data is not undone: if the new version changed the database before it closed, the old version may not start. In that case restore the stack's backup from before the update ([Backups](backups.md)).
- If the web page of the new version is at another service or port, the sites of the app move there too. If the version is taken back, the sites go back to the old place. A site that you pointed at another port yourself does not change. If the new version has no web page at all and a site leads to it, the update does not start and names the addresses.
- Every address that opened before the update has to open in the same way after it. If one does not open, or says "not found", the panel goes back to the old version.
- If the images that run cannot be read, the update does not start. Nothing is changed until the panel knows that it can go back to exactly today's version.
- If an update or a change of the address does not end and cannot be taken back either, the row says **Left half done**. The panel tries again each time it starts. To try without waiting, choose **Take back what did not end…** from the menu.
- **Show how it stands…** asks for the containers, the health check, the app's own page and each of its public addresses, one by one, with the certificate and the DNS record of each address. If an address is behind a proxy (Cloudflare, for example), its DNS record shows as leading to another address; that is normal. The panel tries the addresses from inside the server and cannot see a firewall outside of it. When the containers run but the app does not open, this shows where the problem is.
- An app whose template was deleted in its source or in the panel keeps running but gets no updates ("Template gone from its source").

### Removing an app

**Remove…** stops and deletes the stack's containers, and removes its files (and its site, if there is one). If **Delete the data too** is not ticked, the volumes and the data that the app wrote to its own folder stay. Its passwords are kept in the panel. If you install the same template again with the same name, the app is installed with those passwords and continues where it left off. If there is old data whose passwords the panel does not know, the installation says so: write the passwords, choose another name, or delete the volumes first. If it is ticked, the databases and the uploaded files are deleted for good. The copies in the backup stay.

## My templates

### Your own templates

In the **My templates** tab, you write your own template with **Add a template…**. There can be at most 100 templates. A template has two parts:

- `app.json`: JSON. The fields are `id`, `name`, `description`, `category`, `version`, `color`, `website`, `fields` (the questions), `web` (the web service and its port) and `notes`. If the administration of the app is open to whoever comes first or to a preset password, write `"unclaimed": "first"` in `web`; if it asks for no password at all, write `"unclaimed": "always"`. The site then opens first only to the person who installs it.
- `compose.yaml`: it reads the answers from variables that have the same name as the question key.

While you save, the preview shows what will be asked. Keep the data in named volumes. Privileged settings and mounting outside the project folder are refused. If you raise the version, an update is offered to the apps installed from that template. If you delete the template, the apps installed from it keep running but get no updates.

### Add from source

**My templates › Add from source…** prepares a template from an address. In the single box, write one of these:

| Source | What happens |
| --- | --- |
| A Docker Hub page or an image name (such as `ghcr.io/organization/app:1`) | It is read from the image registry. A template with a single service comes out. The TCP port that is exposed becomes the web port, the UDP ports are published, and the volumes that the image defines become named volumes. If the image has no version for this server's CPU architecture, it is refused. |
| A public Git repository (GitHub, GitLab, Gitea, Codeberg…) | The compose file in the repository is read. If the file is not at the top of the repository, give the address of the file or of the folder it is in. |
| The address of a compose file that starts with `https://` | The file is read directly. |

The panel prepares the template and opens it in the **editor**. You look at the questions, the description and the category, and save. The source is kept with the template. The compose file can be at most 64 KB and can read at most 30 variables.

#### What is converted

- Folder mounts such as `./data` and folder variables such as `${UPLOAD_LOCATION}` are turned into a **named volume**, so they are included in the Docker backup and no question is asked.
- The `container_name:` line is removed (so that two installations do not clash).
- The web port is not published on the server. It is moved under `expose:` and served through a site. If the file publishes no port, the web port is taken from the image's `EXPOSE` information.
- The `${VARIABLE}` expressions in the file turn into installation questions. Comments, order and quotes stay as written.

#### What is refused

- A service built from source code with `build:` (only images pulled from an image registry are installed).
- A service that has no image.
- **File mounts** that mount a file next to the compose file (such as `./nginx.conf`). A template carries only the compose file.
- An `env_file:` other than the stack's own `.env` file.
- A file with no service.
- The source cannot be reached, the repository is not public, or the address is not a Git repository.

A **security review** is shown before a template that someone else wrote is installed. It lists the root user, `privileged`, the host network, `pid`/`ipc: host`, extra capabilities, devices, security options, the Docker socket and folder mounts on the server. Some of these are marked **Refused** (those that give a container root rights on the server). The panel does not run that file. The others are shown as **Note**: using another app's volume or network, and images that are not pinned by digest, are among them. The review is made on the file as Compose has resolved it, and with the rules that are applied at installation. A part that cannot be read before installation is marked **Not read** and is checked again during the installation. Settings that the panel does not know, and files that take files from outside their own folder (`include`, `extends`), are refused.
