# ATC Server — project rules

Overrides of the global rules (`~/.claude/CLAUDE.md`) for this project:

- §2 pm2: the panel and the root agent run as systemd services, not pm2. pm2 is only for hosted user apps. `npm run start|stop|logs` wrap systemctl/journalctl.
- §2 configuration: the product is installed by `install.sh`; per-server config lives in `/etc/atc-server/` (written by the installer and the setup wizard), not in a committed `ecosystem.config.cjs`.

Source of truth: `plan.md`, `project_state.md` (state and phase table), `docs/decisions/YYYY-MM.md` (decision log, newest first; overrides the global rule that keeps it in `project_state.md`).
- §3/§4 UI kit: components come from shadcn-svelte (`src/lib/components/ui`, added with its CLI), not hand-built. Project-level wrappers (PageHeader, SettingRow, ConfirmButton…) compose shadcn-svelte parts; the §4 rules still apply on top.
- §4.1 one primary button: counted per form and per page header. A tab made of setting cards has one form per card, each with its own primary save; `dup-check` (`multi-primary`) counts a Button or LoadingButton without `variant` as primary.
- §4.1 tabs: a tab shows one category; its groups of settings may be several cards (up to 6, `dup-check` `tab-cards`). A tab with more, or with unrelated categories, is split into views (`PageTabs` with `?view=`, as Server › Services and Server › Settings).
- Dark is the panel's default theme; every screenshot is taken in it; README pictures are 1920x1080.
- README and `docs/ekran-goruntuleri/` pictures are made by `npm run screenshots` (clean throw-away system with public sample projects, never a real server). A change that alters how a page or window looks reruns it before the release (paused by the owner since 2026-12-24: run only when asked); a new page or window gets its line in `SHOTS` (`scripts/screenshots/shots.mjs`) in the same commit.
- Screenshots are not sent to the user unless asked (overrides §1); they are still taken and reviewed.
