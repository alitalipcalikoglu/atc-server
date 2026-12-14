# ATC Server — project rules

Overrides of the global rules (`~/.claude/CLAUDE.md`) for this project:

- §2 pm2: the panel and the root agent run as systemd services, not pm2. pm2 is only for hosted user apps. `npm run start|stop|logs` wrap systemctl/journalctl.
- §2 configuration: the product is installed by `install.sh`; per-server config lives in `/etc/atc-server/` (written by the installer and the setup wizard), not in a committed `ecosystem.config.cjs`.

Source of truth: `plan.md`, `project_state.md`.
- §3/§4 UI kit: components come from shadcn-svelte (`src/lib/components/ui`, added with its CLI), not hand-built. Project-level wrappers (PageHeader, SettingRow, ConfirmButton…) compose shadcn-svelte parts; the §4 rules still apply on top.
