# Development

For people who change ATC Server's code. What the product does is in the other documents.

## Where the code is

| Folder | What is in it |
| --- | --- |
| `src/routes/(app)/<page>` | Pages. `+page.server.ts` reads, and passes form actions to the functions in `src/lib/server`. |
| `src/routes/api/v1` | The REST API. It calls the same functions as the pages. |
| `src/lib/components/ui` | shadcn-svelte components. They are not changed by hand. |
| `src/lib/components/app` | The panel's own components (header, card, table, confirmation window…). |
| `src/lib/components/<topic>` | Topic components that more than one page uses: `account`, `apps`, `backup`, `disk`, `dns`, `docker`, `files`, `journal`, `notify`, `pwa`, `search`, `service`, `store`, `system`, `terminal`, `update`, `usage`, `vpn`, `walls`. |
| `server` | The Node entry that starts the panel (`server/index.mjs`): address check, body limit, the visitor's address, the terminal's WebSocket connection. It is not built. Security starts here. |
| `src/lib/server` | The panel's business rules, one folder for each topic. In the root there are only the settings, the log and the encryption that everyone uses. |
| `src/lib/server/agent` | The client that connects to the agent, and those that answer in its place in tests. |
| `src/lib/server/api` | The REST API's keys, limits and document. |
| `src/lib/server/platform` | Shared parts that have no topic: jobs, the scheduler, queues, form and error answers, the audit log. |
| `src/lib/server/panel` | The panel itself: update, maintenance, address, search, home page. |
| `src/lib/server/host` | The server: files, disks, services, tasks, terminal, measurements. |
| `src/lib/server/<topic>` | `apps`, `sites`, `docker`, `images` (an app from a Dockerfile in a repository), `databases`, `backup`, `git`, `mail`, `depot` (the backup service), `servers`, `vpn`, `dns`, `notify`, `store`, `uptime`, `security`, `auth`, `caddy`, `walls` (where the apps may connect to), `standby` (the copy of a database of another server, and taking over). |
| `src/lib/server/db` | The database schema (`schema.ts`). The migrations are in `drizzle/`. |
| `src/lib/shared` | Pure code that the panel and the agent use together. |
| `src/lib/*.ts` | Pure code that the panel server and the pages use together: types, constants, rules. The requests that a page makes to the panel are in a separate file. |
| `src/lib/api-replies.ts` | The types of the answers that the panel gives to its own pages. The endpoint is tied to the same line with `satisfies`, and the page with `getJson`. |
| `src/lib/shared/agent/ops` | Every action the agent can do: its name, parameter and result schema. |
| `agent/src/ops` | The part of those actions that runs with root rights. |
| `agent/src/os` | Everything particular to a distribution (package manager, firewall, paths). |
| `install`, `install.sh` | The installation, update and removal scripts, the systemd units. |
| `caddy` | The source of the panel's own Caddy build (with request limit and WAF). `scripts/caddy-build.sh` builds it, and its digests are in `src/lib/shared/caddy-filter.ts`. |
| `scripts` | The `npm run` commands, lint, release, and the scripts that test the whole system. |
| `drizzle` | Database migrations. They are not changed by hand. |
| `messages`, `project.inlang` | The interface texts, Turkish and English, and the settings of the tool that compiles them. |
| `static` | Files served as they are: icons. |
| `docs` | Product documents. The decisions are in `docs/decisions`, and the research is in `docs/research`. The English documents are in `docs/en`. |
| `.github` | GitHub Actions workflows. |
| `.vscode` | The extensions the editor suggests. |
| `e2e` | Browser tests against a fake server. They change nothing on the machine they run on. |
| `e2e-real` | Tests with a real Docker, restic, Caddy and mail server. They run in CI. The trial of the store apps (`store-apps.store.spec.ts`) takes over an hour: after you add or change a template, start the **Store apps** workflow in the Actions tab, or run `ATC_STORE_APPS=id npx vitest run -c vitest.real.config.ts`, by hand. After you change how PHP is installed or served, start the **PHP versions** workflow: every version is tried on five systems and both processor kinds (`scripts/os-test/php.sh`). |
| `e2e-live` | Browser tests on an installed server that only read. |

**Who loads whom.** `db`, `agent` and `platform` are lower layers: they load nothing from the topic folders. `notify/events.ts` and `notify/text.ts` are used only to raise alerts, and `auth` for the user in the session. Topic folders can load each other. Files cannot form a cycle (`import-cycle`). The folders are not layers: many of them load each other, and a change in one folder is made by looking at the other folder too. The number of mutual pairs is in `scripts/folder-pairs.mjs`, and it only goes down (`folder-pair`). Pages carry no business rules.

A unit test is next to the file it tests (`x.ts` → `x.spec.ts`, `x.test.ts` in the agent). The tests of the files in `server/` and `install/` are in `scripts/` (`*.test.mjs`). They run without a build, with Node's own test tool.

### Which job is where

| Job | Where it starts |
| --- | --- |
| The panel's start, picking up the jobs that were left half done | `src/lib/server/panel/boot.ts` |
| The session and permission check that every request passes | `src/lib/server/auth/handle-auth.ts` |
| The paths, tabs and actions that a read-only account can reach | `src/lib/access.ts` (a new path is written here, or `access.spec.ts` fails) |
| App deploy, and the automatic return when the health check does not pass | `src/lib/server/apps/deploy.ts` (`runDeploy`, `bringBack`) |
| The user going back to an old release | `src/lib/server/apps/release-actions.ts` (`rollbackAction`) |
| A deploy left half done when the panel shuts down | `src/lib/server/apps/deploy-recovery.ts` |
| Static site deploy | `src/lib/server/sites/site-deploy.ts` |
| The sites' access log | `src/lib/server/sites/visits.ts`, `agent/src/ops/caddy-access.ts` |
| Producing and loading Caddy's configuration | `src/lib/server/caddy/config.ts`, `src/lib/server/caddy/load.ts` |
| Taking a backup | `src/lib/server/backup/backups.ts` |
| Restoring from a backup | `src/lib/server/backup/restore-item.ts`. The panel's records: `src/lib/server/backup/restore-panel-parts.ts`, each defined beside the code that owns its tables (`*-restore.ts`) |
| The panel's update and return | `src/lib/server/panel/updates.ts`, `install/update.sh`, `install/update-txn.sh` |
| Alerts and their delivery | `src/lib/server/notify/events.ts` |
| Night jobs | `src/lib/server/panel/maintenance.ts` |
| Undoing a firewall and SSH change that was not confirmed | `agent/src/undo.ts` |
| Menu and search | `src/routes/(app)/+layout.svelte`, `src/lib/search-pages.ts` |

## Commands

| `npm run …` | What it does |
| --- | --- |
| `dev`, `preview` | The development server. A trial of the built panel. |
| `build`, `build:agent` | Builds the panel and the agent. Builds only the agent. |
| `check`, `check:watch` | Type check: panel and agent. |
| `lint`, `lint:changed` | Format, ESLint and the rules below. `lint` runs ESLint side by side in three groups and needs up to 6 GB of memory. On a small machine, `lint:changed` runs in parts. |
| `format` | Formats all the files. |
| `test:unit`, `test:coverage` | Unit tests. With which lines are tested. |
| `test:affected` | Only the tests that the change affects. |
| `test:e2e`, `test:budget` | Browser tests. The limits of what the page downloads and asks. |
| `test:e2e:remote` | When the browser is on another machine: `PW_HOST` is the address of the tests, and `PW_WS` is the address of the browser. |
| `test:real` | Tests with a real Docker, restic and Caddy. They need root and a machine that can be thrown away. |
| `test:live` | Tests on an installed server that only read. |
| `test:perf`, `budget` | Query times. The memory and CPU that the installed panel uses when idle. |
| `test:os` | Tests the installation and all the actions on every distribution. It takes long. |
| `screenshots` | Produces the screenshots in the documents again. |
| `tour` | Goes through the whole interface on an installed panel and measures it. It is described [below](#ui-tour). |
| `db:generate`, `db:migrate`, `db:push`, `db:studio` | drizzle-kit commands. A migration is made only with `db:generate`. |
| `setup`, `start`, `stop`, `logs`, `doctor`, `update`, `backup`, `restore`, `recover` | Commands of the installed server. They are also called with `sudo atc …`. |

Two more long tests are run by hand (they need Docker and root). `scripts/os-test/disaster.sh` restores the backup of a full system onto an empty one, then cuts off the agent, the panel, Docker and the network in the middle of a job. `scripts/os-test/scale.sh` measures the panel with 10, 100 and 500 applications.

## UI tour

`npm run tour` goes through an installed panel like a user: every page in the menu, every tab, every window that the buttons and row menus open. It never runs by itself. It is part of neither the release check nor the GitHub checks.

```bash
TOUR_PASSWORD='…' npm run tour -- http://server.example admin
```

If two-step verification is on in the account, the current code is given with `TOUR_CODE`. Nothing changes on the server. Only the buttons that end with "…", that is, the ones that open a window, are pressed. Every request that is not a read is stopped in the browser, and the terminal connection is not made. One of every kind of record, such as an app, a site and a database, is entered.

The report is written into the `tour-report` folder, in a folder opened with its date. What looks abnormal (an error, slowness, overflow, shifting, a repeated request, a big answer) comes with screenshots, the times of the steps, and the number, time and size of every API call. If there is an earlier tour of the same server, the times are compared with it. The limits are in `scripts/tour/verdict.mjs`.

## A new action that needs root rights

1. In `src/lib/shared/agent/ops/<topic>.ts`, write its name, its `.strict()` parameter schema and its result schema.
2. In `agent/src/ops/<topic>.ts`, make it with `defineOp`. It gives the error with `AgentError`, with one of the fixed codes. An action that changes a specific resource is written in the `agent/src/resource-lock.ts` table. One that does not is written in the list in the test of the same file. An action that is in neither makes the test fail.
3. Decide how the action will run with the table below. None of them is asked by itself.
4. In the panel, call it with `agent.call(…)`. If another job can run on the same resource, pass it through the guard in the [Queues and locks](#queues-and-locks) table.
5. For browser tests, add its fake answer. The panel's code does not know this, and it calls the agent as usual. The place of the answer is chosen by the state that it holds:
   - An action that holds the state of a topic (Docker, backup, security, services) is answered in the topic's `*-fake.ts` file and written in the `src/lib/server/agent/stand-ins.ts` table.
   - An action tied to the file tree, processes, jobs or mail is answered in the `e2e/fake-*.ts` files. The shared entry is the `e2e/fake-ops.ts` file.
   - A unit test uses both sets with `src/lib/server/agent/stand-ins-testing.ts`.
   The fake answer is also checked with the same schema.
6. The agent's test calls the action with `callOp`. The panel's test gets a small imitation in place of `agent`.

| If the action… | Where to write it (in `agent/src`) |
| --- | --- |
| changes a container, image, volume, stack, app or service | `resource-lock.ts`, `resourcesOf`: which resource it holds |
| is a long read | `limiter.ts`, `HEAVY_OPS`: at most four run at once, the others wait |
| may clash with a job that an old agent left behind | `limiter.ts`, `LEFTOVER_CONFLICTS`: it is refused until that job ends |
| uses a lot of memory or CPU | `worker-process.ts`, `WORKER_OPS`: it runs in a separate, limited process. `memory-guard.ts`, `HUNGRY`: it does not start if there is no free memory |
| fills the disk | `disk-guard.ts`, `GROWING`: it is stopped before the room runs out |
| reads a path that the user gave | `disk-alive.ts`, `USER_READS`: it does not wait on a disk that does not answer |

The firewall, SSH, fail2ban and remote disk actions have no lock in the agent. The panel keeps the order.

## A new database engine or notification channel

- **Engine:** add a file to the table in `src/lib/databases.ts` and to the `src/lib/server/databases/engines/` folder. The file answers every question in the `DatabaseEngine` contract. The engine's name is looked at nowhere else.
- **Channel:** add its name to the `CHANNEL_KINDS` list in `src/lib/shared/notify.ts`. The schema of the settings is in `notify/channels/types.ts`. The adapter that reads the form and sends the message is in its own file in the same folder.

TypeScript shows every answer you leave out when you build.

## A new page or window

1. Add the texts to the `messages/tr.json` and `messages/en.json` files. For terms, see [GLOSSARY.md](../GLOSSARY.md) (in Turkish).
2. A page starts with `PageHeader`, and its topics are split into tabs. A window that offers a job of a page uses that page's component, and no second one is written.
3. Every window that has fields is its own component. The fields start from the component's properties when it opens. If the component stays in place when the window closes, all the fields are in a single object, and that object is built again from the start at every opening (`form = start(…)`). No `$effect` that resets field by field is written, because a new field is forgotten there. Only windows that just ask are together in the page's `…Dialogs.svelte` file. A window that starts a job gives the job with `onjob`.
4. Until new data comes, the old stays in place. A window, tab or chart does not empty or change its height while it loads.
5. Every button that deletes, stops or restarts opens a confirmation window. The window says what will be lost, what will stop and what will stay.
6. The page's place is written in the menu in `src/routes/(app)/+layout.svelte`, the words it will be searched with in the `src/lib/search-pages.ts` list, and the address that will be checked in the `e2e/pages.ts` list.
7. The page does not slide sideways at 390 pixels width. `e2e/sweep.ts` measures this on all pages.
8. An administrator action is written to the audit log (`audit`).
9. A new page or window gets its line in the `SHOTS` list in `scripts/screenshots/shots.mjs`.
10. Every page in the menu has a document in `docs/`, and the document has a section for every tab, with the same name and in the same order. The document's place is written in the `src/lib/docs-links.ts` and `docs/README.md` lists. `docs-links.spec.ts` compares both with the menu and leaves no broken link. Every document has an English one in `docs/en/`; the headings of both must follow the same pattern, so change the two together.

## Queues and locks

Most of the bugs in the last releases came from two jobs done at the same time on the same thing. For this reason, everything has a single guard. A new job that touches that thing passes through the same guard. A second guard is not written for the same thing.

| What | Guard | A second job | If called from inside itself |
| --- | --- | --- | --- |
| Build, backup, restore, big file jobs | the heavy job places (`platform/heavy-jobs.ts`), two jobs at the same time | waits | it is part of the first job |
| Taking a backup and restoring from a backup | `besideNoBackup` (`backup/backup-gate.ts`) | waits | it is part of the first job |
| Backup repository | `inTurn` (`backup/repo-turn.ts`) | waits | **not called**, it waits for itself |
| A job that wants the mail server alone | `holdMail` (`mail/turn.ts`) | is refused | it is part of the first job |
| A change on the mail server | `inMailTurn` (`mail/turn.ts`) | waits | **not called**, it waits for itself |
| The app's processes and where its visitors go | `inAppTurn`, `appTurnLater`, `changeProcess` (`apps/app-turn.ts`) | waits | it is part of the first job |
| The copy of a Git repository | `mirrorTurns` (`git/git-access.ts`) | waits | it is part of the first job |
| Database | `withDatabase`, `databaseJob`, `shareDatabase` (`databases/holds.ts`) | is refused. A backup waits | it is part of the first job |
| Folders and files | `claimRealPaths`, `withPaths` (`apps/path-claims.ts`) | is refused | **not called** |
| A site's rules | `ruleTurns` (`sites/site-rules-actions.ts`) | waits | **not called** |
| Trusted proxy servers | `proxyTurn` (`sites/site-front-actions.ts`) | waits | **not called** |
| Caddy settings | `optionsTurn` (`sites/site-front-actions.ts`) | waits | **not called** |
| The panel's address | `addressTurn` (`panel/panel-domain.ts`) | waits | **not called** |
| Caddy's files and configuration | `caddyTurn` (`caddy/load.ts`) | waits | **not called** |
| Requesting a certificate | `certTurn` (`sites/certs.ts`) | waits | **not called** |
| Firewall and VPN | `firewallTurn` (`security/security.ts`) | waits | **not called** |
| What the apps may reach | `inTurn` (`walls/limits.ts`) | waits | **not called** |
| Container registry accounts | `accountsTurn` (`docker/registry-accounts.ts`) | waits | **not called** |
| Changing a scheduled task | `turns` (`host/task-actions.ts`) | waits | **not called** |
| Writing the timers of the tasks | `turns` (`host/tasks.ts`, inside `syncTasks`) | waits | **not called** |
| Reading task records | `collectTurn` (`host/task-runs.ts`) | waits | **not called** |

**While the panel updates.** The moment it sees that no job is left running, the update closes the panel to new work (`platform/new-work.ts`). From that moment until the restart, new jobs, uploads and changes are refused. Scheduled tasks wait and run after the restart.

**Order.** A job that wants more than one takes the guards from the top of the table to the bottom. It is not done the other way round. Two jobs that take the same two in the opposite order wait for each other forever. The only separate case is restoring with a backup: it first holds the mail server, apps, databases and folders that it will put in place, then takes their backup, and enters the repository's queue only then. No other job that holds the repository's queue waits for these, so there is no deadlock: backups are already in the `besideNoBackup` queue. A job that is started from inside a queue and is not waited for does not own that queue. It takes its own turn.

The agent also refuses a second action on the same resource by itself (`agent/src/resource-lock.ts`). This is the last defense. A job that sees that refusal has not passed the panel's guard. The actions that change accounts, administrator rights, SSH keys and the SSH settings are not refused. They enter a single queue (`agent/src/ops/accounts-turn.ts`). Each of them looks at "will an administrator who can sign in be left", and this look is right only when it is alone.

`src/lib/server/platform/turns.spec.ts` gives an error when a guard that is not in this table is written, and tries the order with the real guards. `app-turn.spec.ts` gives an error in code that starts or stops an app's process other than with `changeProcess`.

## Tests

`npm run test:affected` finds, along the import chain from the changed files, which pages are affected. It runs only the end-to-end tests that open those pages, and the sweep only for those pages. Among the unit tests, it runs those that depend on the changed files. When `server/`, `install/`, `install.sh` or `scripts/` change, `scripts/*.test.mjs` run; for `caddy/` and `e2e-real/` nothing runs locally, and it says so. For what has happened since a release: `node scripts/affected-tests.mjs --base v1.34.0 --run`. When shared parts change (the root layout, `hooks.server.ts`, the test infrastructure, the build settings, the interface kit), all the tests run.

On every push, GitHub Actions splits all the tests into jobs that run at the same time. Browser tests run in 8 parts. The phone tests on WebKit run in 4 parts (two parts on every machine, each with its own server and database: `scripts/e2e-side-by-side.mjs`). The real Docker and backup tests run in 6 parts. Installation, update and rollback run on separate machines. The files are spread over the parts according to their durations measured earlier. The measurements are renewed by `scripts/e2e-durations.mjs` and `scripts/real-parts.mjs --measure`. `scripts/ci-browsers.sh` installs the browsers: it terminates a stuck download together with the `apt-get` that is left behind, and tries again. It takes about seven minutes, and a release does not go out until they pass. On some of GitHub's machines, GitHub's own program (`outbound-proxy`) holds port 443, and the installation rightly refuses such a machine. If a run failed only for this reason, `rerun-busy-port.yml` runs the failed jobs again on other machines, at most three times. The load test, the 1 GB memory test and the other distributions take long. They are in `nightly.yml` and `os-matrix.yml`. Both have been off on GitHub since 2026-12-24. If you want to try a change with them, first turn them on (`gh workflow enable nightly.yml`).

In the phone view, the layout files, notifications and the VPN run in full, and from the other tests those labeled `@phone` run.

**Type check.** The agent and `src/lib/shared` are checked with `noUncheckedIndexedAccess`. The panel is not. In the panel, an array item is read almost everywhere after the length is checked or inside a `map`, and the setting would add useless checks in hundreds of places. ESLint finds unused variables on both sides.

## When a change is done

- `npm run check`, `npm run lint` and `npm run test:unit` pass, and so do the end-to-end tests of the affected pages.
- Every bug that was found has a test that fails without the fix.
- If the look changed, the page is looked at in the dark theme at 390 and 1440 pixels width.
- `CHANGELOG.md` and the related document are updated in the same commit. A lasting decision is written in that month's file in `docs/decisions`, each decision on its own line.
- A new table is added to the `backup-coverage.ts` file, a newly installed package to the **Dependencies** list, and a new night job to the `maintenance.spec.ts` file. The tests tell you what is missing.
- Migrations go only forward: `npx drizzle-kit generate --name <name>`. The panel applies them at start. A migration that is cut off halfway leaves the database as it is.

## Before a stable release

`nightly.yml` and `os-matrix.yml` are switched off, so they do not run for every release. A release reaches the servers that use **Offer settled releases only** after seven days. For a release that is to stay for long, this is done within those seven days. If a step finds a problem, the release is made a pre-release (see below) and the fix comes out with a new number:

1. The two workflows are enabled one by one, started with `gh workflow run <file> --ref v1.2.3`, and disabled again when they end (`gh workflow disable <file>`).
2. `scripts/os-test/disaster.sh` and `scripts/os-test/scale.sh` are run. In the first one, every line of the `faults` part must say `OK`. In the second one, the memory and p95 values are compared with the last measurement in `docs/decisions`.
3. The release stays up for at least 24 hours on a server with real work on it. At the start and at the end, the memory of the panel and of the agent, the number of open files, the size of the database and the errors in the system journal are written down. Steady growth counts as a problem.
4. Installation, update and restore from a backup are tried once on a real server with an AMD64 processor. If mail or DNS code changed, sending, receiving and adding a record are also tried with a real domain name.

A step that is not done is written into the release's line in `docs/decisions`, with the reason.

## Cutting a release

1. Raise the release number in `package.json` and `package-lock.json`, and add the heading of the same release to `CHANGELOG.md`. If there is a `### Security` section, it must say "Update."
2. Push to the `main` branch and wait until `ci.yml` and `webkit.yml` end.
3. `scripts/release.sh --publish` pushes the tag. GitHub publishes the source and the package built for the two processors (`scripts/prebuilt.sh`) with their SHA-256 digests. A commit that has not passed the tests is not published.

If a release that does harm came out, make it a pre-release to stop it from being offered to servers:

```
gh release edit v1.2.3 --prerelease
gh release edit v1.2.2 --latest
```

From then on the panels and the installation command take the release before it as the newest. Servers that have moved to that release do not go back by themselves: publish the fix as a new release with a higher number. Do not delete the release and do not move its tag.

## Dependencies

`pins.yml` looks every day at the versions and known vulnerabilities of the pinned Node, restic, rclone, Caddy and WAF rules. `outdated.yml` looks every week at the new major versions that our range cannot reach. A run that fails is a reminder, and it does not stop a release. The ones that are held on purpose:

| Package | Why | When it is lifted |
| --- | --- | --- |
| `yaml` | This package reads the Compose file before Docker does, and the security decision is made accordingly. A release that changes how it reads must not come in unnoticed. | It is not lifted. When you upgrade, `compose-raw.spec.ts` and `compose-risk.spec.ts` are run. |
| `typescript` | typescript-eslint does not accept a version newer than 6.0. | When typescript-eslint supports the new major version. |
| `pm2 > js-yaml` | The old version that pm2 asks for has a known vulnerability. | When pm2 itself asks for the fixed version. |
| `pm2 > semver` | The old version that pm2 asks for has a known vulnerability. | When pm2 itself asks for the fixed version. |
| `pm2 > ws` | The old version that pm2 asks for has a known vulnerability. | When pm2 itself asks for the fixed version. |
| `@esbuild-kit/core-utils > esbuild` | drizzle-kit's loader brings an old esbuild with a known vulnerability. | When drizzle-kit drops this loader. |

To upgrade the Caddy build: in `caddy/`, upgrade the modules with `go get` and run `go mod tidy`. In `src/lib/shared/caddy-filter.ts`, raise the build number, and write the release that will come out in `release`. `scripts/caddy-build.sh <folder>` tells you the new digests. Write them too. The release workflow adds the files to that release, and `e2e-real/caddy-front.real.spec.ts` and `caddy-filter.real.spec.ts` test the build.

## Lint rules

`scripts/dup-check.mjs` inside `npm run lint` checks these rules. The rules are in `scripts/lint/`, and a new rule is also written in the `scripts/lint/rules.mjs` list. A needed exception is given by writing `dup-check: allow <rule>` above the line, with the reason.

| Rule | What it ensures |
| --- | --- |
| `agent-imports` | The agent takes only what is in `src/lib/shared` from the panel. |
| `server-imports` | The `src/lib/*.ts` files that the server reads do not import page state (`*.svelte.ts`) or components, even through files in between. |
| `app-link` | Links inside the panel go through the component that puts the language prefix itself. |
| `bare-poll` | Code that refreshes the page at intervals uses `visible.ts`. A tab that is not visible does not tire the server. |
| `card-refresh` | A card that shows data that changes on the server has a refresh button. |
| `checkbox-label` | A checkbox comes from the shared component, with its label. |
| `class-const` | A class list is not kept in a constant. It is made a component. |
| `confirm-native` | The browser's `confirm` and `alert` windows are not used. |
| `cookie-options` | Cookies are written from one place. The `secure` setting cannot be forgotten. |
| `danger-direct` | A button that deletes does not do the job without confirmation. |
| `dark-variant` | Colors come from the theme variable. They are not written twice with `dark:`. |
| `db-cast` | A function called from inside a database action takes `DbOrTx`. |
| `duplicate-key` | A text key is found once in a file. |
| `early-load` | A library that few servers use is loaded the first time it is needed. |
| `error-message` | The error text is taken with `errMessage`. |
| `fake-branch` | Panel code does not ask whether it runs in a browser test. The places that remain are in `scripts/fake-branches.mjs` with their reason, and their number only goes down. |
| `fake-import` | The stand-in code of the browser tests (`*-fake.ts`) is not loaded at the top of a module. It is called with `import()` where it is used. If not, each panel reads it into memory at start. |
| `folder-pair` | Topic folders that load each other are in `scripts/folder-pairs.mjs`. No new pair is added, and the list only gets shorter. |
| `field-row` | The button next to a field is in the field's own row. |
| `folder-direction` | The `db`, `agent` and `platform` folders load nothing from the topic folders. A part that everyone uses does not stay tied to one topic. |
| `glossary` | The terms in the glossary are used in texts. |
| `guard-table` | Every guard against work at the same time is in the table of this document, with its file. |
| `hand-sleep` | A wait is written with `node:timers/promises`. It shows whether it delays the panel's shutdown. |
| `header-actions` | The buttons in a card header are always of the same kind and in the same order. |
| `hint-misuse` | The question mark is only for extra information. Information that is needed is written visibly. |
| `import-cycle` | Modules do not load each other in a cycle. |
| `label-dash` | A label does not start with a hyphen or a minus icon. |
| `label-wrapper` | A field label is not written by hand. |
| `lonely-form` | A setting with a single switch is not a form. It is a switch that applies when it changes. |
| `long-file` | A source file over 500 lines has its reason in `scripts/long-files.mjs`. If it has more than one topic, it is split. Over 800 lines, the entry also says how long it may get. |
| `unit-state` | The state of a systemd unit is asked through one file (`agent/src/os/units.ts`). |
| `own-envelope` | Who did it, the line of the audit log and the shape of the answer come from one file (`platform/action-kit.ts`). |
| `loose-rename` | So that no half-written file is left, a file is put in place with a single helper. |
| `lost-doc` | There are no two explanation comments one after the other. A comment stands above the thing it explains. |
| `menu-dots` | An option in a row menu that opens a window ends with "…". One that does not end with it does the job at once. |
| `multi-primary` | There is a single main button in a form and in a page header. |
| `notice-literal` | A notification text is also a translated text. |
| `one-way-open` | Whether a window is open is bound in both directions. Otherwise a window that closes does not open again. |
| `op-table` | The agent's action table is not sent to the browser. |
| `os-specific` | A name particular to a single distribution is only in `agent/src/os`. |
| `own-lookup` | Name resolution is done from one place, with a time limit. |
| `page-tabs` | A page with three or more topics is split into tabs. |
| `palette-tone` | The theme variable is used instead of a color tone. |
| `partial-agent` | The real test that runs the agent's actions loads all of them. When a file is split, no action is lost. |
| `process-turn` | A process changes only in the turn of its application (`changeProcess`). |
| `raw-action` | Row buttons are sent with `RowActions`. |
| `raw-action-url` | The form address is written with `act()`. The open tab is kept. |
| `raw-alert` | An alert box is a `Notice` or `FormError` component. |
| `raw-card` | A card is the `SectionCard` component. |
| `raw-element` | An HTML element that has a component is not written directly. |
| `raw-filter` | A list filter is inside `RecordTable`. |
| `raw-muted` | Faint text is written with `<Muted>`. |
| `raw-row-menu` | A row menu is the shared component. |
| `raw-submit` | A form is sent with `FormSubmit`. The button closes while it waits. |
| `raw-switch` | A switch is the shared component. |
| `raw-table` | A table is the shared component. |
| `raw-tabs` | Tabs are the `PageTabs` component. |
| `record-key` | A record's page is wrapped with `{#key}`. When you move to another record, nothing of the old one stays. |
| `record-table` | A record list is not drawn by hand. |
| `remove-checkbox` | Removal is a separate action, not a checkbox next to the save button. |
| `report-tag` | A comment says the reason. It does not point to a review report that the reader cannot open. |
| `search-address` | A search in a list is kept in the address. The link can be shared. |
| `signed-in` | The user in the session is taken with `signedIn()`. |
| `small-control` | A touched item is not shorter than 36 pixels. |
| `solid-danger` | Text on a red background can be read in the dark theme. |
| `strict-input` | Everything that comes with a request passes through a `.strict()` schema. |
| `icon-twice` | Two buttons of one component that do different things do not carry the same icon. The refresh arrows belong to `RefreshButton` only. |
| `tab-cards` | There are at most six cards in a tab. |
| `test-twin` | The shared helper of browser tests is not written separately in two files. It is in `e2e/fixtures.ts`. |
| `text-white` | Text on the accent color is written with the theme variable. |
| `tiny-text` | Text is not smaller than 12 pixels. |
| `ui-literal` | There is no untranslated text in a component. |
| `undeclared-package` | The package that is used is written in `package.json`. |
| `unnamed-field` | Every field has a visible label. |
| `new-password` | A new password is asked for twice, through `NewPasswordFields`. Every password can be shown while it is typed. |
| `unused` | An unused function, component and text is deleted. |
