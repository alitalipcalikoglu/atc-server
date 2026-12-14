# shadcn-svelte

Checked 2026-12-14. Sources: https://shadcn-svelte.com (docs, served as Markdown at `/docs/<page>.md`, index at https://shadcn-svelte.com/llms.txt), https://github.com/huntabyte/shadcn-svelte, npm registry.

## Versions (npm registry, 2026-12-14)

| Package | Latest | Notes |
|---|---|---|
| `shadcn-svelte` (CLI) | 1.8.2 (2026-11-25) | peer `svelte ^5` |
| `bits-ui` (headless primitives) | 2.24.1 (2026-12-11) | peer `svelte ^5.33.0`, `@internationalized/date ^3.8.1` |
| `formsnap` | 2.1.0 | peer `sveltekit-superforms ^2.19 \|\| ^3` |
| `sveltekit-superforms` | 3.1.0 (2026-10-29) | peer `@sveltejs/kit ^2.12 \|\| ^3`, `zod ^3.25 \|\| ^4`, `svelte ^5.56.4` |
| `mode-watcher` | 1.1.0 (2025-06-28) | peer `svelte ^5.27` |
| `svelte-sonner` | 1.2.3 | |
| `@tanstack/svelte-table` | 9.3.2 | the docs use this (v9), not `table-core` |
| `@tanstack/table-core` | 9.3.1 | |
| `layerchart` | 2.17.0 (2026-12-14) | peer `svelte ^5.57` |
| `tailwind-variants` | 4.1.0 | |
| `tw-animate-css` | 1.4.0 | replaces `tailwindcss-animate` |
| `cn` | 0.5.2 | replaces `clsx` + `tailwind-merge` since CLI 1.7.0 |
| `@lucide/svelte` | 1.91.0 | default icon library |
| `paneforge` 1.0.2, `vaul-svelte` 0.3.2, `embla-carousel-svelte` 8.6.0 | | used by Resizable, Drawer and Carousel |

## Compatibility

- The current docs target **Svelte 5 + Tailwind v4**. Older docs: Svelte 5 + TW3 at https://tw3.shadcn-svelte.com, Svelte 4 at https://svelte-4.shadcn-svelte.com (https://shadcn-svelte.com/docs/legacy.md). The components use runes (`$props`, snippets such as `{#snippet child({ props })}`), and every element has a `data-slot` attribute (https://shadcn-svelte.com/docs/migration/tailwind-v4.md).
- Tailwind v4 setup uses `@tailwindcss/vite` with no PostCSS and no `tailwind.config`. The CSS starts with `@import "tailwindcss"; @import "tw-animate-css"; @custom-variant dark (&:is(.dark *));` (https://shadcn-svelte.com/docs/installation/manual.md).
- **SvelteKit 3**: CLI support was added in PR #2852 (https://github.com/huntabyte/shadcn-svelte/pull/2852). The CLI detects Kit 2 or Kit 3. On **Kit 3 its default aliases are `#lib`, `#lib/components`, `#lib/components/ui`, `#lib/utils`, `#lib/hooks`**. On Kit 2 and non-Kit projects they stay `$lib`. Aliases already in `components.json` are kept.
  - CLI 1.7.2 runs `svelte-kit sync` when `node_modules/$app` is missing. Before that fix, npm removed `node_modules/$app` during installs and `add` then failed with `File '$app/tsconfig' not found` (#2849, #2953). **Use CLI ≥ 1.7.2.**
  - The `form` dependency chain failed on Kit 3 while superforms 2.x only declared a `kit 1.x || 2.x` peer. That is fixed by superforms 3.x (#2915, fixed in #2941).
  - **Contradiction:** the docs site and the examples still show `$lib/...` imports. The docs app runs on Kit 2. "docs: update docs for SvelteKit 3" (#2864) and "Update import examples for SvelteKit 3" (#2917) are still open. When you copy snippets from the docs into a Kit 3 project, rewrite `$lib/` to `#lib/`.

## CLI

All commands below come from https://shadcn-svelte.com/docs/cli.md.

- `npx shadcn-svelte@latest init` installs the dependencies, adds the `cn` util, writes the CSS variables and creates `components.json`. It **overwrites the global CSS file** you name (default `src/routes/layout.css` in current docs, `src/app.css` in older docs).
  - Flags: `--preset <preset\|style>`, `--base-color`, `--css`, `--lib-alias`, `--components-alias`, `--utils-alias`, `--hooks-alias`, `--ui-alias`, `--no-deps-install`, `--skip-preflight`, `-c/--cwd`, `--proxy`.
  - Use the flags for a non-interactive scaffold.
- `npx shadcn-svelte@latest add <names...>` takes `-a/--all`, `-y/--yes`, `-o/--overwrite`, `--no-deps-install`. Components are copied as source into the `ui` alias, so `sidebar` lands in `src/lib/components/ui/sidebar/` with an `index.ts` barrel. Import style: `import * as Dialog from "$lib/components/ui/dialog/index.js"` (or `#lib/...` on Kit 3).
- `apply <preset> [--only theme|font]` and `registry build` also exist.
- There are 8 upstream styles: `luma lyra maia mira nova rhea sera vega`. They are pulled verbatim from shadcn/ui, and `init`/`apply` accept a style name as the preset (CLI 1.8.0) (repo `docs/src/lib/registry/styles/README.md`).

### components.json

Schema: https://shadcn-svelte.com/schema.json. Docs page: https://shadcn-svelte.com/docs/components-json.md.

```json
{
  "$schema": "https://shadcn-svelte.com/schema.json",
  "tailwind": { "css": "src/routes/layout.css", "baseColor": "neutral" },
  "aliases": { "lib": "$lib", "utils": "$lib/utils", "components": "$lib/components",
               "ui": "$lib/components/ui", "hooks": "$lib/hooks" },
  "typescript": true,
  "registry": "https://shadcn-svelte.com/registry"
}
```

- Other fields: `iconLibrary` (`lucide|tabler|hugeicons|phosphor|remixicon`), `menuColor`. `style` and `tailwind.config` are marked "DEPRECATED IN TAILWIND v4" in the schema, yet the CLI now has styles and presets (see Contradictions).
- `baseColor` "cannot be changed after initialization".
- Aliases must also resolve in SvelteKit config.
- `typescript: false` gives JS components, and only through the CLI (https://shadcn-svelte.com/docs/javascript.md).

## Theming

Source: https://shadcn-svelte.com/docs/theming.md.

- CSS variables use `oklch()` values. Light values go in `:root` and dark values in `.dark`.
- Naming is a `background`/`foreground` pair, and the `-background` suffix is dropped: `--primary` + `--primary-foreground` → `bg-primary text-primary-foreground`.
- Standard set: `background foreground card popover primary secondary muted accent destructive border input ring chart-1..5 sidebar*`, plus `--radius`.
- To add a custom token, define it in both blocks and map it in `@theme inline`:
  ```css
  :root { --warning: oklch(0.84 0.16 84); --warning-foreground: oklch(0.28 0.07 46); }
  .dark { --warning: oklch(0.41 0.11 46); --warning-foreground: oklch(0.99 0.02 95); }
  @theme inline { --color-warning: var(--warning); --color-warning-foreground: var(--warning-foreground); }
  ```
  You can then use `bg-warning text-warning-foreground`. This fits the project's "theme tokens, no `dark:` palette variants" rule.

### Dark mode (mode-watcher)

Sources: https://shadcn-svelte.com/docs/dark-mode/svelte.md and https://github.com/svecosystem/mode-watcher.

- Put `<ModeWatcher />` in the root `+layout.svelte`. Control the mode with `toggleMode()`, `setMode("light"|"dark")`, `resetMode()` (system) and `mode.current`.
- It toggles `.dark` and `color-scheme` on `<html>`. Props: `track`, `defaultMode`, `themeColors`, `disableTransitions`, `darkClassNames`, `modeStorageKey`, and **`nonce` and `disableHeadScriptInjection`**.
- **CSP gotcha:** to prevent a flash, mode-watcher injects an inline `<head>` script, and the plan says "CSP, no inline". Either pass SvelteKit's CSP nonce via `nonce`, or set `disableHeadScriptInjection` and set the class server-side (cookie, then `transformPageChunk` in `hooks.server`).
- The Sonner `Toaster` wrapper imports `mode` from mode-watcher. Drop the `theme` prop if you don't use mode-watcher (https://shadcn-svelte.com/docs/components/sonner.md).

## Components

The full list has 66 entries (https://shadcn-svelte.com/docs/components):

Accordion, Alert, Alert Dialog, Aspect Ratio, Attachment, Avatar, Badge, Breadcrumb, Bubble, Button, Button Group, Calendar, Card, Carousel, Chart, Checkbox, Code Block, Collapsible, Combobox, Command, Context Menu, Data Table, Date Picker, Dialog, Drawer, Dropdown Menu, Empty, Field, Hover Card, Input, Input Group, Input OTP, Item, Kbd, Label, Marker, Menubar, Message, Message Scroller, Native Select, Navigation Menu, Pagination, Popover, Progress, Questionnaire, Radio Group, Range Calendar, Resizable, Scroll Area, Select, Separator, Sheet, Sidebar, Skeleton, Slider, Sonner, Spinner, Switch, Table, Tabs, Textarea, Toggle, Toggle Group, Tooltip, Trace, Typography.

There is also an "AI Elements" pattern set. **Form is no longer in the component list** (see below).

### Components that matter for ATC Server

- **Sidebar** (`add sidebar`):
  - Structure: `Sidebar.Provider` (wraps the app) → `Sidebar.Root` / `Header` / `Content` / `Group` / `Menu` / `MenuItem` / `MenuButton` / `Footer`, plus `Sidebar.Inset` for the `inset` variant and `Sidebar.Trigger`.
  - Width: `SIDEBAR_WIDTH` = 16rem and `SIDEBAR_WIDTH_MOBILE` = 18rem in `constants.ts`, or the `--sidebar-width` CSS var through `style`. Keyboard shortcut `b` (Ctrl/Cmd+B).
  - `useSidebar()` returns a reactive class instance, so **do not destructure it**. It must be called during component init.
  - On mobile it renders as a Sheet.

  Source: https://shadcn-svelte.com/docs/components/sidebar.md.
- **Data Table**: a guide, not a component. You `add table` and `npm i @tanstack/svelte-table`, and the docs target **TanStack Table v9**.
  - v9 declares features explicitly, e.g. `tableFeatures({ rowSortingFeature, rowPaginationFeature, ..., sortedRowModel: createSortedRowModel() })`. Unregistered features are tree-shaken. There are no `get*RowModel` options.
  - Cells render through `FlexRender`.
  - v8-era tutorials (`createSvelteTable`, `getCoreRowModel`) are obsolete.

  Source: https://shadcn-svelte.com/docs/components/data-table.md.
- **Forms**: moved to a guide at https://shadcn-svelte.com/docs/forms.md, with two alternatives: `/docs/forms/tanstack-form.md` and `/docs/forms/formisch.md`.
  - Steps: `add field input textarea input-group button card`, then `npm i -D formsnap sveltekit-superforms zod`. You then **create the `src/lib/components/ui/form/` wrappers by hand**. The guide gives `Form.Field`, `Label`, `Description`, `FieldErrors`, `Fieldset`, `Legend`, `ElementField` and a re-export of `Control`. Each one wraps Formsnap plus the new `Field` component.
  - Zod 4 is supported:
    - server: `superValidate(zod4(schema))` from `sveltekit-superforms/adapters`
    - client: `superForm(data.form, { validators: zod4Client(schema) })`
  - Note from the docs: add `novalidate` if the schema should own all validation.
  - **Contradiction:** issue #2915 (Oct 2026) shows `add form` still installing a `form` component, but the current docs list no Form component. Treat the guide as authoritative and expect `add form` to be absent or legacy.
- **Dialog / Alert Dialog**: Bits UI Dialog and AlertDialog. AlertDialog has `size="sm"`, `AlertDialog.Media`, and a destructive `AlertDialog.Action`. Use AlertDialog for the themed destructive confirm.
- **Sonner**: `add sonner`, put `<Toaster />` once in the root layout, then call `toast.success()` etc. from `svelte-sonner`.
- **Command**: Bits UI `Command` (cmdk-style). Use it for a Ctrl+K palette.
- **Tabs**: Bits UI Tabs, `Tabs.Root value=...`, with `orientation="vertical"` supported.
- **Chart**: `add chart`, then use LayerChart directly (e.g. `import { BarChart } from "layerchart"`) plus the shadcn `Chart.Container` / `Chart.Tooltip` and a chart config.
  - "We do not wrap LayerChart". Upgrade LayerChart by following its own path.
  - Docs link https://next.layerchart.com (LayerChart 2.x).

  Source: https://shadcn-svelte.com/docs/components/chart.md.

## Bits UI, accessibility, bundle size

- The primitives come from Bits UI 2.x (https://bits-ui.com), which provides the ARIA roles, focus trapping, keyboard navigation and portals. Other primitives: Formsnap (form a11y: `aria-describedby` and `aria-invalid` wiring), Paneforge, Vaul Svelte (https://shadcn-svelte.com/docs/about.md).
- Field docs: put `aria-invalid` on the input itself. `Form.FieldErrors` keeps an empty container mounted so `aria-describedby` stays valid (https://shadcn-svelte.com/docs/forms.md).
- Bundle size: there is no runtime "shadcn" package. You ship only the components you copy, plus Bits UI (tree-shakable per component), `cn` and `tailwind-variants`. The heavier optional dependencies are LayerChart (with d3 modules), `@internationalized/date` (Calendar/Date Picker) and Embla. TanStack v9 tree-shakes unregistered features.

## Gotchas

- `init` overwrites the global CSS file. Run it first, before writing your own styles.
- **Two-UI-kit conflict:** the global `ui-rules` skill for this environment mandates its own UI kit and a dup-check lint (PageHeader/Card/SettingRow, Input/NumberInput/SecretInput, DataTable/ListRows). The coordinator has to reconcile this: either build those kit components on top of shadcn-svelte primitives, or override the rule in the project CLAUDE.md.
- **CSP:**
  - Bits UI and floating positioning set inline `style` through JS. CSSOM changes are allowed by CSP.
  - SSR-rendered `style="..."` attributes in markup (e.g. `Sidebar.Provider style="--sidebar-width..."`) need `style-src-attr 'unsafe-inline'`, or should be avoided. Verify with the real CSP in phase 0.
  - The mode-watcher head script needs a nonce (see above).
- Combobox is reported "incredibly slow" with large lists (open issue #3002). Use virtualization or Command with server-side filtering for long lists (users, units, packages).
- Components are your code: there are no automatic updates. `add -o` overwrites local edits, so keep local changes minimal or wrap them.
- `@internationalized/date` is a required peer of bits-ui even if you don't use calendars.

## Contradictions

- Base colors:
  - The components.json docs list `gray, neutral, slate, stone, zinc`, and the init prompt example answers "Slate".
  - The CLI `--base-color` choices are `neutral, stone, zinc, mauve, olive, mist, taupe` (https://shadcn-svelte.com/docs/cli.md).

  Pass an explicit `--base-color neutral`.
- The schema marks `style` as deprecated in TW4, but the CLI ships 8 styles through `--preset`.
- The Tailwind v4 migration page still says "deprecating the `default` style; new projects use `new-york`", which predates the 8-style presets.
- The manual install docs use `cn` (since 1.7.0), while older pages and blog posts use `clsx` + `tailwind-merge`.
