# Apps

The **Apps** page runs your own code: apps written with Node or PHP, programs that start with their own command, and built sites. For ready-made apps such as WordPress or n8n, see the [App store](store.md). For containers, Python and Go projects and repositories that have a Dockerfile, see the [Docker](docker.md) page.

## Apps

When you press an app in the list, its own page opens. Where the files come from, how it starts and its limits are in the **Settings** tab. Deploys are in the **Deploy** tab.

### Source

The files come from a connected Git account, from a Git address or from an archive you upload.

### Root folder

If the app is in a subfolder of the repository (for example `apps/web`), write it in the Apps › Settings › "Root folder" field. The deploy steps, the persistent paths and the start run in that folder. If the repository is an npm, pnpm, Yarn or Bun workspace, the packages are installed from the top of the repository.

### Submodules and Git LFS

- Submodules are downloaded at every deploy. Public ones that are written with an SSH address are read with https.
- For **private** submodules in the same account, turn on the "Download private submodules too" switch. It is off by default: someone who can write to the repository could add another repository that the account can read as a submodule and see its content.
- Files in Git LFS are downloaded from the repository's own server. If `git-lfs` is not there, it is installed the first time it is needed. After the files are written in place, `.git/lfs/objects` in the release folder is deleted. Only one copy of the big files stays in every release.
- If one cannot be downloaded, the deploy goes on. The line that starts with `!!` in the log tells you the reason.

### Deploy steps

A step is a single command and it runs directly. A step that contains `&&`, `|`, `>`, `$VARIABLE` or `NAME=value` at the start runs in the shell (`bash`). `npm run build && npm run seed` runs both, in order.

### Start

| Option | What it does |
| --- | --- |
| Found by itself | Looks in this order: the ecosystem file, the `start` script, the server that the framework produced, folders such as `dist`, `build` and `out` |
| A file | Starts the JavaScript file you write with Node |
| A command | Runs the command in the shell with the app's account (for example `python3 app.py`). The app must listen on the port in the `PORT` variable |
| Publish a folder as a static site | Publishes the build output with a small file server |

### PHP apps

In the "Runtime" field, choose **PHP**. If the "Inspect repository" button finds `composer.json` or `index.php`, it fills in this, the PHP version and the folder to publish by itself.

- **The folder to publish** is the folder where the `index.php` file is: `public` for Laravel and Symfony, empty for WordPress. Only this folder is visible from outside.
- **The deploy** starts with `composer install`. If there is no `composer.json`, this step is skipped. If there is a `package.json`, the npm steps run too, and this is how the built CSS and JavaScript files are produced.
- **Isolation:** every app runs with its own server account and its own PHP-FPM and nginx processes. One app cannot read another's files, sessions and cache. Neither of them is opened as a separate service on the server. Caddy still publishes the site.
- **Memory:** an idle app has no PHP process that handles requests. One starts at the first request. The product of "Memory per request" and "Requests at the same time" shows the most memory the app may ask for.
- **Environment variables** reach the PHP code with `getenv()` and `$_SERVER`. PHP errors go to the app's Logs tab, and they are not shown to the visitor.
- **Addresses:** an address that has no match in the folder goes to the `index.php` file. Files that start with a dot, `composer.json`, database dumps (`.sql`), logs and configuration files (`.yml`, `.ini`) are not served. PHP code runs only with the `.php` extension: `.PHP`, `.phtml`, `.phps` and `.inc` files are neither run nor shown. `.htaccess` files are not read. Write the redirects there in the site's [redirect settings](sites.md).

#### WordPress

In the "Runtime" field, choose **WordPress (PHP)**. The name, the database and the administrator details are enough. The panel downloads the latest release from wordpress.org, checks its checksum, opens a new MariaDB database if you want, and completes the setup wizard for you. The wizard is not left open: the first person who finds the address cannot become the administrator. If the installation is cut off halfway, what was created is undone.

- When it ends, open a site of the app type from the **Sites** page. The address is the domain name that visitors use. Changing the domain name later needs no setting in WordPress. To pin it, add the `WORDPRESS_URL` variable.
- All of WordPress's files are in a persistent path (`shared/wordpress`). Its own updates, themes and plugins are not affected by deploys.
- The database details are in the Environment tab. If you renew the database password, change the `WORDPRESS_DB_PASSWORD` value there too.
- Deleting the app does not delete the database. Delete it from the Databases page.
- For it to send email, install an SMTP plugin in WordPress: there is no program on the server that sends mail.
- WordPress in the app store runs in Docker. You can have both. This way does not use a container, and you reach the files from the Files tab.

#### Laravel and Symfony

- In a Laravel repository, "Inspect repository" produces a key in the right form for `APP_KEY`, writes the `APP_ENV` and `APP_DEBUG` values for production, and makes the `storage` folder a persistent path.
- To apply database changes at deploy, add `php artisan migrate --force` to the Deploy steps (`php bin/console doctrine:migrations:migrate --no-interaction` for Symfony).
- For Laravel's scheduler, on the Server › Scheduled tasks page add a `php artisan schedule:run` task for this app that runs every minute. The task runs with the app's PHP version and variables.

### Environment variables

In the app's Environment tab, write one `KEY=value` on each line. Lines that start with `#` are comments. The values are stored encrypted on the server, and the installation, the build and the running process see the same values.

- `PORT` is given by the panel and cannot be written here. The app must listen on this port.
- `NODE_ENV` comes from the run mode, and it cannot be written here either.
- The values that go into the build (for example `VITE_…`, `NEXT_PUBLIC_…`) change only at the next deploy.

- **A deleted variable** goes away with the next "Restart now…". The panel also renews the `.env` file that it wrote into the release. The `.env` file that you wrote is not touched.

### Persistent paths

Every deploy opens a new release folder. The files that the app writes into its release folder (uploads, a SQLite database) are not in the new release. When old releases are deleted, they go with them. Every folder or file that must stay between deploys is made a persistent path. It sits under `shared/` and is added to every release as a link.

- **If the app has not written to that path yet**, write the path in the Apps › Settings › "Persistent paths" field. It is linked at the next deploy. If the folder exists in the repository, its content becomes the first copy. If not, an empty folder is created. The app creates `.db`, `.sqlite` and `.sqlite3` files itself when it first starts.
- **If there are files on that path in the running release**, writing the name is not enough. The files need to be moved. Settings does not save such a path and shows the "Make persistent…" button. The same button is also in the "These files are lost on the next deploy" warning in the Overview tab. The button stops the app for a short time, moves the files under `shared/`, puts a link in their place, restarts the app and adds the path to the list.
- If the files of a persistent path are still inside the running release, the new deploy stops at the `shared` step and says which path it is. Nothing changes, and the running release keeps running. Make the path persistent and deploy again.
- **No file is deleted.** If a path has a full copy both in the release and under `shared/`, the copy that gives the path is put under `shared/.replaced/<release>/<path>`, and a line that starts with `!!` is written to the deploy log. When you go back to an earlier release, if under `shared/` there are only the repository's empty-folder files (`.gitkeep`, `.gitignore`, `.keep`), the files that the release you return to holds become the persistent copy. If an old release that is deleted still holds its own files in a persistent path, they too are put in the same folder before they are deleted.
- `shared/.replaced` is not cleaned by itself. After you put back what you need, you can delete the rest.
- If a folder is persistent, everything inside it is persistent with it. You do not need to write a path inside it separately (if you write one, it leaves the list when you save).
- Apps that replace the file with a new file when they save (small data libraries that write to a JSON file work like this) put a real file in the place of the link. The panel reports this at the next deploy as "the files are still in the running release". In such apps, make the folder that holds the file persistent, not the file.
- The names `.ssh`, `.replaced` and `.before-deploy` are reserved for the panel under `shared/`. They cannot be used as a persistent path.

### Process settings

The number of instances, the run mode and the memory limit are applied according to how the app is started:

| Start | Number of instances and mode | Memory limit |
| --- | --- | --- |
| The start file in Settings, a `start` script that starts with `node …`, the server that the framework produced | applied | applied |
| A `start` script that runs with npm (`next start`, `tsx …`), your own command | not applied. The deploy log says so | applied |
| An ecosystem file with a single process | applied if the file does not say it | applied if the file does not say it |
| An ecosystem file with more than one process | the one in the file counts | applied to the processes that the file does not say it for |

Every app gets an equal share of CPU, and it can run at most 2048 processes (threads included). An app that keeps opening processes or uses the CPU to the end runs into its own limit this way. The other apps, the sites and the panel keep running. When the CPU is idle, one app can use all of it: the share applies only when there is a squeeze.

Memory is measured together with the child processes that the process starts. The limit has two steps:

- A process that goes past the limit is started again within half a minute.
- At one and a half times the limit, the kernel ends a process of the app at once, pm2 starts the app again and the panel notifies you. An app that grows very fast cannot touch the memory of the others this way.

An app without a limit can use at most 80% of the server's memory. For a PHP app without a limit, the memory per request multiplied by the number of requests answered at the same time, plus 256 MB, applies. During a deploy the old and the new version run together for a while, and their shares add up.

Every process in the ecosystem file writes to its own log file (`logs/<process>.out.log`, `logs/<process>.err.log`).

### An app that crashes

A process that crashes is restarted at longer and longer intervals. The first wait is 100 ms, it gets longer with every crash and stops at 15 seconds. When the process stays up for 30 seconds, the wait is reset. If the ecosystem file has `exp_backoff_restart_delay`, `restart_delay`, `max_restarts` or `min_uptime`, the one in the file counts. The deploy log says which was applied.

### More than one instance

If the number of instances is greater than 1, a small runner of the panel manages the app. It and all the instances run with the app's own account.

- On a reload, the instances change one by one: the old one does not close until the new one is ready. The old instance is given 5 seconds to finish its answer.
- A connection that opens at the moment of closing may rarely be reset.
- Apps with more than one instance that were started before 1.33.1 move to this arrangement at the first restart or deploy from the panel.

### Logs and core dumps

- App logs (`logs/*.log`), container logs and pm2's own log are checked every five minutes. The last part of a file that goes over the limit (Settings › Maintenance) is kept as a copy, and the file is emptied. If the disk has no room for the copy, the file is emptied without a copy.
- Hosted apps do not leave a core dump (`LimitCORE=0`). A pm2 that started before the update runs with the old limit until it is restarted.
- At server start, apps start after the Docker and database services.

### Ownership of the app folder

The `/srv/apps/<app>` folder itself belongs to root. The app can write inside it, but it cannot change the folder's structure (`logs`, `releases`). Only the panel writes to the `logs` folder. An app that keeps its own log file should use the `shared` folder for it.

### Outgoing traffic

By default, an app can connect anywhere on the internet and in your network. The switch **Connect only to the addresses I write** in the **Outgoing traffic** card of the app's **Settings** tab limits this. An app that was taken over then cannot send your data to another server. Docker stacks have the same setting in the **Network access…** window of the row's menu. Apps made from a repository have it in their **Settings** tab.

- **Addresses**: on each line a name (`api.example.com`), an IP address or a range (`10.0.0.0/8`). With `:443` at the end, only that port is opened. Wildcard names (`*.example.com`) cannot be written. IPv4 and IPv6 are limited together.
- **What is not affected**: answers to visitors, name lookups (DNS), the databases and services on this server, the containers of the same stack and the steps of a deploy (such as `npm install`). The commands the app starts itself and its scheduled tasks are inside the limit. For a container whose Compose file names its own DNS server (`dns:`), add that address to the list.
- **Names whose address changes**: the server asks for the names again regularly and keeps the addresses it found open for a week. With big services that give another address each time, the first connection can be refused. Write the address range of such a service.
- **Sites that share an address**: the limit looks at the address, not at the name. Other sites on the same IP address as an allowed name (such as those behind a CDN) are open as well.
- **Refused connections**: the card shows what was refused in the last day. Click one to add it to the list.
- **What is not covered**: containers that use the network of the server itself or of another stack cannot be limited. The card names them. A container opened on its own, without a stack, does not have this setting. Open it as a stack.

When the server restarts, the rules are set before the apps start. If the panel is removed, the limits go too. The first limit installs the `nftables` package.

### Services on this server

Every app has an account of its own on the server; the other apps cannot see its folder, its processes or its temporary files. The card **Services on this server** on the **Settings** tab also closes the ports of the other apps and databases. For a newly added app or stack **Connect only to the services I pick** is on; those added earlier reach everything as before, and you turn the limit on.

- **Open by itself**: the app's own ports, the sites on this server (80 and 443), name lookups, the databases its environment variables name, and ports written like `localhost:6379`. For a stack, a database that the compose file or `.env` names is added to the list when you save.
- **Other services**: pick them in the list. Write the port of a program the panel does not know into **Other ports**. What was refused in the last day is on the card; a click adds it.
- **The steps of a deploy** (such as `npm install`) are inside the same limit.
- **Temporary files**: the app gets the folder `tmp` in its own folder through the variable `TMPDIR`. A file not used for ten days is deleted. What a program writes straight into `/tmp`, without looking at this variable, other accounts can read.
- **Processes**: if you updated from an older version, they are hidden once pm2 is renewed on the **Server › Updates** page. If the server is an LXC container, systemd may have switched this off; then it holds for the steps of a deploy only.
- **Not covered**: containers opened without a stack and programs installed on the server by hand are not limited. They can reach others; limited apps reach them only when allowed. A container without a stack appears in the list by its name after the first refused attempt. If a database connects to a limited stack itself (replication or `postgres_fdw`), pick that database in the list of the stack as well.

### Scheduled commands

The commands that run at set times in the app's folder and with its environment variables are created in the **Server › Scheduled tasks** tab: [App tasks](server.md#app-tasks).

## Deploy

A deploy prepares a new release folder, switches the app to that release and checks that it starts healthy. This section describes what is checked, when it goes back to the previous release and what cannot be undone.

### Health check

After the process starts, the panel sends a request to the app's own port (`127.0.0.1`) at the health check path. It tries five times a second for the first 5 seconds, and then once a second until the time is up.

- The app is healthy only if it answers with one of the **healthy response codes**.
  - Setting: Apps › Settings › Health check › "Healthy response codes".
  - Form: `200-399` or `200,204,301-302`.
- For new apps the default is `200-399`. An app that returns 404, 403 or 500 counts as unhealthy.
- Apps that were created before this setting existed start with `200-499`: at that time every answer below 500 counted as healthy. These apps appear in the list with the "Loose health check" label. The app's overview writes the code that came back in the last deploy. If the code is suitable, the range becomes `200-399` with one click.
- If the health check path is empty, no check is made. Then only the process staying up is looked at.

### Deploy without a gap

A deploy restarts the app on its own port. Incoming requests wait until the app starts, and if the start takes longer than 5 seconds, visitors see an error page. The **"Deploy without a gap"** switch in the Apps › Deploy tab removes this gap. It is for each app and is off by default. When it is on, the order is:

1. The new release is prepared, opened **next to** the running release on a temporary port, and put through the health check.
2. If the check does not pass, the new copy is removed and the deploy fails. The running release is not touched at all.
3. If it passes, the web server sends visitors to the new copy. It waits 5 seconds for the requests that are half done to finish.
4. The app's main process is started with the new release on its own port and goes through the same check. If it does not pass, the previous release is started again. Visitors are on the new copy meanwhile.
5. Visitors return to the app's own port, and the temporary copy is removed.

If neither the new release nor the previous one can start on the app's own port, the deploy fails, but visitors stay on the temporary copy that passed the check. The panel looks at the app's own port every half minute. When it gets an answer twice about half a minute apart, it returns the visitors there and removes the temporary copy. This continues even if the panel restarts. Restarting the app, or a new deploy, goes through the same check.

The same path is followed when going back to a previous release.

What you need to know:

- The health check path must be written. If it is not, the deploy restarts the app in place and writes this to the log.
- The app must listen on the port in the `PORT` variable. An app that writes the port fixed in its command cannot open a temporary copy, and the deploy fails. For such an app, turn the setting off.
- For a short time **two copies run together**: memory doubles, and both connect to the same database. Do not turn it on for apps that can run only one copy at a time (a chat bot, an app that has its own scheduled jobs).
- The temporary port of an app that is open only to the VPN is also closed with the same rule before the copy is opened. If it cannot be closed (the firewall is off), the app is restarted in place. The port stays closed until the temporary copy's process has really closed. This does not change even if the panel restarts meanwhile.
- If the temporary copy cannot be closed, visitors are still on the app's own port. The panel tries to close the copy again every half minute.
- Apps that start more than one process or a scheduled process (`ecosystem.config.cjs`) are restarted in place.
- Steps that change the database run before the new copy is opened. The old release still serves at that time. The change must not break the old release (first add the column, and remove the old one in a later deploy).
- Open WebSocket connections may drop at the switch. The client must connect again.
- The gap continues for those who connect to the app directly on its own port, not through the site.

### Going back to the previous release

If a deploy fails **before the switch** (download, installation, build, migration), the running release is not touched at all: the app does not restart, and if it was stopped, it stays stopped.

If the new release does not start after the switch, crashes at once or cannot pass the health check, the panel turns the `current` link back to the previous release and starts it.

- The release that is returned to goes through **the same checks**: the process must stay up and the health check must pass.
  - If both pass, the result of the deploy is "Rolled back".
  - If the previous release does not start healthy either, the result is "Failed", and the error detail says "the previous release did not come back healthy either". In this case the app is probably not answering. Look at the log.
- The previous release starts with the settings and the **environment variables** it ran with before the deploy. Variables you saved since are not deleted: the log names them, and they are used by the next deploy or restart. If one of them is the wrong one, correct it first.
- If you go back to an older release yourself with **Roll back…**, the environment variables stay as they are now, because the old ones may hold a password that was renewed since.
- If the app was stopped before the deploy, it is stopped after the return too.
- If the first deploy fails, there is no release to return to: the process that is not working and the `current` link are removed.
- The folder of a failed deploy is deleted.

### Stopping a deploy

The "Stop" button in the job window cuts the deploy. If it is stopped before the switch, the running release is not touched. If it is stopped after, it goes back to the previous release. The result is "Stopped", and no notification is sent.

### If the panel or the server shuts down in the middle of a deploy

When the panel starts, it finds the deploys that were left half done and writes the work to be done to the database. This record stays until the job has really ended. If the panel shuts down again meanwhile, it continues from where it was.

- **If the switch was made**, the panel goes back to the previous release. This return also goes through the start and the health check. If the app was stopped before the deploy, it stays stopped.
- **If the shutdown was before the switch**, the running release has not changed. The panel only deletes the folder that was half prepared.
- **If the first deploy was cut off after the switch**, the panel completes the deploy by starting and checking that release.
- If the agent starts late, the panel waits and tries again at longer and longer intervals (at most 5 minutes).
- **If the agent restarts while the panel is open**, and the deploy cannot return to the previous release because of this, the same record is written at that moment. When the agent answers, the return is made.
- When a release folder is deleted, the panel looks not at the record but at the `current` link on the disk: the folder that the link points to is not deleted. If the link cannot be read, no folder is deleted.
- The result is reported. If the app cannot be made to run, a red warning appears on its page and goes away at the next successful deploy.
- For static sites, the switch is the last step of the deploy: the site is whatever `current` points to. If the switch step gives an error, the link is read. If it points to the new release, the deploy counts as complete. If it cannot be read, the new folder is left in place.

### Database changes (migrations) are not undone

Going back to the previous release brings back only **the files**: the code, the build output and `node_modules`.

- The database changes that run in the new release's deploy steps (for example `prisma migrate deploy`, `knex migrate:latest`) are not undone. SQLite files that are in the shared folders (`shared/`) also stay in the new schema.
- If the old release can work with the new schema, it starts without a problem. If it cannot, the return also cannot pass the health check, and the deploy ends as "failed".
- The safe way: write migrations to be **backward compatible**. First add the new column or table, and remove the old one in a later deploy, only when no release uses it.
- The panel recognizes the steps that change the database (Prisma, Drizzle, Knex, Sequelize, TypeORM and similar; also those inside `package.json` scripts). The rollback window shows the deploys that changed the database after that release.

#### Backup before a deploy

The **"Back up the database before a deploy"** switch in the Apps › Deploy tab is for each app and is off by default. When it is on, the following are saved before the steps run:

- The panel databases whose address appears in the app's environment variables. The backup appears on the database's own page and is restored from there.
- The SQLite files in the `shared/` folder (`.db`, `.db3`, `.sqlite`, `.sqlite3`, `.s3db`). The copies are put in the `shared/.before-deploy/<release>` folder, and the last 5 copies are kept. The copying is done with SQLite's own backup function, so a whole copy is made even while the app is running.

The following are not in this backup:

- A database on another server, or one that the panel does not manage. Back it up with its own tool; if you want, as the first step of the deploy.
- SQLite files outside `shared/`, deeper than six folders, or with an extension that is not in the list. The log of the deploy says which files were copied.

If the backup cannot be taken, the deploy stops without changing anything. The panel does not restore the database by itself. Whether to do it or not is your decision.

Of the database backups taken before deploys, the last 5 for each database are kept, and the panel deletes the older ones itself. Their file names start with `deploy-`. The backups that you took and uploaded yourself are not touched.

### Retrying the build

A failed build runs at most three times, but only when a retry can change the result: when there is a trace of a network error in the output (`ETIMEDOUT`, `ECONNRESET`, `EAI_AGAIN`, 5xx), or when the cause is not recognized. For a type error, a syntax error, a missing module, a missing environment variable, a lock file mismatch, or lack of memory or disk, the build runs once.

### Package manager cache

While a deploy is building, the app's folder is the account's home folder. npm, pnpm, yarn and bun keep the packages they download there (`.npm`, `.cache`, `.local/share/pnpm`, `.bun`, `.yarn`). The cache speeds up later deploys, but old package versions are not deleted by themselves, and the room is taken from the app's disk limit.

- The Apps › Releases tab shows the size of the cache, and **"Clear cache…"** deletes it. The releases, the app's files and its settings are not touched. The app is not restarted.
- When the **"Package cache limit"** in Settings › Maintenance (1024 MB by default) is exceeded, the night maintenance empties that app's cache. An app whose deploy is in progress waits until the next night.
- The cleanup is done with the app's own account and only in the known cache folders.

The first deploy after a cleanup takes longer, because it downloads the packages again.

### Setting up automatic deploy

The **Deploy on push** switch in the **Deploy** tab produces a webhook address and a secret value. The secret value is shown only once. If a connected GitHub account has enough permission, the panel can add the webhook to the repository itself. If not, enter it by hand:

| Repository | Where |
| --- | --- |
| GitHub | Repository › Settings › Webhooks › Add webhook. Content type `application/json`, event "Just the push event". |
| GitLab | Project › Settings › Webhooks. The secret value goes in the "Secret token" field, the trigger is Push events. |
| Gitea, Forgejo | Repository › Settings › Webhooks › Gitea. The trigger is Push. |

The repository server must be able to reach the panel from outside. If a deploy does not start, first look at the answer of the last delivery on the webhook page in the repository: 401 shows that the secret value does not match, and a timeout shows that the panel cannot be reached.

### The automatic deploy (push) queue

Every push that comes from the repository is first written to the queue in the database. The record stays in the queue until the deploy it started has ended.

- If a new push comes to the same target while a deploy is in progress, **one more** deploy is made when it ends, and the newest commit is taken. The new push does not join the running deploy, which read the commit before it.
- If the panel shuts down during a deploy, the record in the queue stays, and the deploy starts again when the panel starts.
- The queue runs **at least once**: a deploy that falls on a shutdown may be made a second time. Because a push deploy deploys the newest commit every time, the repeat does no harm.
- Deploys that are started by hand do not enter the queue. If they are cut off at a shutdown, they are marked as "interrupted" and do not restart by themselves.
- A hook starts at most 30 deploys a minute. Pings, other events and pushes to other branches are not counted. A push that goes over the limit is not lost: it is written to the queue and deployed when the limit opens.
- The body of a webhook call can be at most 2 MB and must arrive within 30 seconds. The bodies of at most 8 calls are held in memory at the same time. An address that gets locked because of calls with a wrong signature, and a call that finds the queue full, get 429 and `Retry-After`.
- Most repository servers do not send again a call that they could not reach, or that got 429. For this reason the panel looks at the branch's last commit itself once an hour (when it starts, if it was off). If it finds a commit that arrived since its last look and was never deployed, it deploys it. The starting point is the commit that is on the branch at the moment you turn on automatic deploy. If the repository server does not answer at that moment, it is the running release's commit. If there is none, it is the commit seen at the first look.

## Git accounts

You add one in the Apps › Git accounts tab with an access key. The key is stored encrypted, and the apps cannot see it.

| Server | Permission enough to read | For the panel to set up the webhook |
| --- | --- | --- |
| GitHub | Metadata: read, Contents: read (`repo` for a classic key) | Webhooks: read/write |
| GitLab | `read_api`, `read_repository` | `api` |
| Gitea, Forgejo, Codeberg | `user` and `repository`: read | `repository`: write |

For a GitLab or Gitea on your own server, write the server address with `https://`. Its certificate must be from an authority that the server recognizes.

## Versions

The Node and PHP versions that apps can choose are installed and removed in this tab.

### Node versions

For production, prefer the long-term support (LTS) versions. An installation does not affect the running apps. The version is chosen from the app's settings.

- An app that has no version chosen is **pinned** to the panel's Node version at that moment in its first deploy, and it runs with its own copy under `/opt/atc-server/runtimes`. Panel updates do not change this version. To change it, choose another version in Settings.
- If the version cannot be downloaded (a server with no way out), nothing is written. The deploy goes on with the panel's own Node, and the log says so.
- A Node version cannot be removed while an app has chosen it, or while a process still runs with it. If you changed the app's version, restart the app before you remove the old version.
- The "Newer patch" column in the Node versions table shows a newer patch of the same major version. It is looked at once a night.

### Verifying the downloaded version

The Node version chosen for an app is downloaded from nodejs.org. The panel first gets the checksum list of that version (`SHASUMS256.txt`) and its signature. If the signature was not made with one of the Node release team's keys that come with the panel, nothing is downloaded. If the signature matches, the archive's SHA-256 digest is compared with the one in the list. An archive that does not match is not installed. The `gpgv` program checks the signature. It comes with the installation, and if it is not on the server, the panel installs it.

- The key list comes with every release of the panel. A release signed by someone who recently joined the Node team is not installed on an old panel that does not know that key. The job log writes the key. Update the panel or choose another Node version.
- Old releases signed with a key that has expired since are installed. Releases signed with a revoked key are not installed.

### PHP versions

More than one PHP version is installed side by side. Every app runs with the version it chose in its settings. If the app's version is not installed, the first deploy installs it.

- The packages come from the packages.sury.org repository, because the system's own repository does not have all the versions. The repository's signing key is compared with the fingerprint written inside the panel. If it does not match, nothing is installed. This repository does not replace other packages on the server: only PHP and a few libraries it needs are taken from there.
- Common extensions (`gd`, `intl`, `mbstring`, `mysql`, `pgsql`, `redis`, `zip`…) and [Composer](https://getcomposer.org) are installed with the version. Add another extension with a command such as `sudo apt install php8.4-imagick` and restart the app.
- The security patches are installed with the server's daily automatic patches. All of them appear in the **Server › Services › Package updates** tab. When PHP, one of its extensions, nginx or a system library they use is updated, the app restarts by itself within half an hour.
- No security patch comes out for a version that says "End of life". Install it only for an old project, and plan to move the project to a new one.
- A version that an app chose, or that a process still runs on, cannot be removed. When the last version is removed, the repository record and the nginx package are removed too. PHP packages and nginx that you installed before the panel are not touched.
