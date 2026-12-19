# Canonry Dashboard Design System

This file is the durable UI contract for humans and coding agents. Read it with
`PRODUCT.md` before changing `apps/web`. The [dashboard build guide](docs/dashboard-design.md)
shows how to apply these rules to analytics, setup and configuration screens.

Canonry uses Vercel's [Geist typography](https://vercel.com/geist/typography),
[colors](https://vercel.com/geist/colors),
[materials](https://vercel.com/geist/materials), and
[control guidance](https://vercel.com/geist/button) as its visual foundation.
The foundation lives in `apps/web/src/geist.css`; `apps/web/src/styles.css`
and the shared React components apply it. Fonts are bundled locally; React, Tailwind, Radix, and Lucide remain
our implementation libraries. Geist's visual guidance does not replace the
product hierarchy, measurement semantics, or interaction rules below.

## Scene and register

Canonry is a professional desktop analytics tool used by an operator scanning
dense evidence on a monitor for extended periods. The default dark theme must
remain restrained, high contrast, and quiet. Design serves the task. Prioritize
desktop density and keyboard use; mobile is a compatibility check, not the design
target.

## Information hierarchy

Design the first screen around one decision. A person comparing results in a
dim office should be able to scan the change, read its basis and find the
first supporting row without opening a menu. Give the trend the strongest
weight and reserve color for signals, state and selection.

| Task | Start here | Continue here |
| --- | --- | --- |
| Monitor or investigate | Title, one scope bar, primary trend and a related comparison | Searchable evidence, then supporting analysis |
| Triage a problem | Severity or impact and one way to narrow the list | Ordered findings, affected objects and evidence |
| Manage records | Search and filters above a bounded list | Inspect or edit one item and return to the same row |
| Set up | Checklist beside the current step | Review the effects before starting paid work |
| Configure | Searchable index beside one editor | Save, verify, then show affected projects |

On desktop, identify the project in the breadcrumb and use the selected
section as the title. Give each choice one control. A report filter applies
to its entire measurement. Put table search beside the table. Label an
independent history period locally. Preserve the originating selection when
opening evidence and restore focus on return.

Use `ReportFrame` for a primary figure with an optional comparison. Use the
full width when the chart already makes the comparison. The frame owns its
edge and padding. Group the headline, base, change and plot inside it. Align
numbers and headings to a common left edge. Use whitespace between tasks,
short dividers within a task and flat tables for the evidence. Leave the
chart out of an empty report.

### Comparing measurements

Use a line for repeated checks, a ring for shares of one complete whole and
bars for independent rates. Pair the line with totals for the same period.
Keep the project first, names readable and units in the headings. A narrower
layout stacks these views in reading order. The graph needs at least one
comparable pair. A trend line never breaks: draw one line through every
measured check, give a missing check no point, mark a setup change where it
happened and say on hover why a check can't be compared. Retain a table of
observations. Keep blue for mentions and teal for citations across Overview,
AI Visibility and the check tables. Bar lengths always use the full scale.

When the data confirms an optional breakdown is unconfigured, let the
neighboring report use the space. Put setup with the records it changes.
Keep a zero, an empty period, an unavailable measurement and a failed read
visually distinct. Keep filters in place when a search returns no rows.
Use a short explanation inside the results area with a recovery action
where available. Hide pagination when no smaller page would need it.

## Copy

- Page subtitles are optional, one sentence, and normally no more than 90
  characters.
- Do not restate the heading in the subtitle.
- Labels use customer language: `Recent jobs`, not process commentary;
  `Connections`, not authentication architecture.
- If copy explains methodology or implementation, put it in an `InfoTooltip`,
  a `details` disclosure, or documentation.
- Empty and error states may contain the minimum copy needed to recover.
- Avoid acronyms until the expanded product name has established the context.
- Do not use em dashes in UI copy.
- Measured-report headers describe the displayed run and its date. Keep future assignment counts and revision mechanics out of the results header; configuration changes do not make saved results incomplete. When tracking changed after the displayed run, one status line below the header, on the default latest view only, may say when it changed, which results show, and when new numbers arrive.
- Status headers show only decision-relevant state. Next-run headers use the schedule-local calendar date; keep time, weekday, year, team ownership, and explanatory prose out of the header.

## Typography and contrast

- Geist Sans is the UI face; Geist Mono is reserved for code, IDs, paths, and
  tabular numerics. Both variable fonts are self-hosted through Fontsource.
- Use a complete `text-heading-*`, `text-label-*`, `text-copy-*`, or
  `text-button-*` preset. Each owns size, line height, weight, and tracking.
  Do not rebuild a preset with separate font-size, weight, leading, and tracking
  utilities. Use a different preset when its role changes.
- Headings introduce a page or section. The full Geist heading scale is
  available, but dashboard sections normally use 16 or 20; compact headings
  use 14. Page titles use `text-heading-page` at 24px with slightly more space
  between letters than the display heading. Large metric values may use 32.
- Labels name controls, navigation, table columns, and short metadata. Use 14
  normally, 13 for secondary labels, and 12 for tertiary metadata. No dashboard
  text is smaller than 12px, including chart ticks and tooltip copy.
- Copy styles are for multiline content: `text-copy-14` normally,
  `text-copy-13` for dense secondary detail, and `text-copy-16` for spacious
  dialog explanations. Meaningful body and recovery text is at least 13px.
- Strong label and copy variants carry their preset's emphasis. Use the
  `-mono` variants for compact code and identifiers, and `tabular-nums` for
  aligned numerical columns. Do not apply mono to ordinary prose.
- On dense desktop tables, give the primary name `text-copy-14-strong` and
  secondary context `text-copy-13`. Aim for 46px single-line query rows.
  Let long names wrap. Use subtle header fills and light dividers. Show
  shared context once above the rows and keep exceptions beside the data.
- Button text uses `text-button-14`, or `text-button-16` in a large action.
  `text-button-12` is reserved for a tiny action inside an input field.
- `text-secondary` is the minimum contrast for meaningful supporting copy.
- `text-muted` and `text-faint` are only for nonessential metadata, timestamps,
  table labels, and disabled context. Never put instructions or recovery steps
  in them.
- `text-secondary`, `text-muted`, and `text-faint` are semantic roles that all
  resolve to Geist gray-900 in both themes to preserve readable contrast.
  They are not three visual contrast levels; use the typography presets,
  placement, and spacing to distinguish supporting copy from metadata.
- Body prose is capped at 65-75 characters per line.

## Color and themes

- Use semantic utilities such as `bg-bg`, `bg-surface`, `border-default`,
  `text-primary`, and `text-secondary`. Their values resolve through the Geist
  palette for the active theme. Avoid literal Tailwind palette colors in UI.
- Use the shared Geist neutral tokens. Dark mode has a cool charcoal canvas
  and light mode uses white. Background 1 is the primary surface. Use
  Background 2 for an inset surface when separation is necessary.
  Gray steps 1–3 express component states, 4–6 borders, and 9–10 readable text.
- Positive uses green, caution amber, negative red, and informational accents
  blue. Use `ToneBadge` and semantic tone tokens instead of choosing a shade
  independently in each component.
- Gray-alpha is for translucent effects. Resting surfaces and floating panels
  are opaque; underlying data must not show through a menu or tooltip.
- The shared topbar offers a compact Sun/Moon/Monitor segmented toggle for
  Light, Dark, and System on every standalone page,
  including Simple and Advanced portfolios. Dark is the initial default.
  Each icon retains its accessible name and tooltip; arrow keys move the choice.
  Save the preference in this browser, across projects and reloads; System
  follows live OS changes. A blocked storage write must not prevent switching.
- Apply the resolved mode at the document root before the first paint, including
  native `color-scheme` and browser `theme-color`, so charts and body portals
  change together. Synchronize other open tabs. Embeds retain their configured
  theme (dark when unspecified), custom colors, and chromeless layout.
- Provider colors identify engines. Chart series and the Agent Readiness state
  palette retain their separate analytical meanings; they are not decorative
  aliases for button or badge colors.

## Controls

- Pills are reserved for non-interactive tags and semantic status badges.
- Navigation uses underline tabs or standard links.
- Project selection uses the sidebar. Measurement scope uses the shared
  group-first scope picker, a searchable disclosure, because a flat select
  cannot express Group drill-down.
- A small mutually exclusive time range may use one rectangular segmented
  control with `rounded-md`, never a rack of separate pills.
- Chart series use a checkbox-style legend.
- Actions use the shared rectangular `Button` component and its standard desktop
  sizes: small 32px, default 36px, and large 40px. Small/default controls use a
  6px radius; large controls use 8px. Preserve usable touch targets on mobile.
  Do not add blanket 44px minimum heights to desktop actions or list rows.
- Keep Canonry's existing sentence-case product labels. Button styling does not
  require renaming actions or changing accessible names.
- Active filters use compact rectangular tokens only when the filter value must
  remain visible; otherwise keep state in the originating control.
- Every control needs default, hover, focus, active, disabled, and loading
  behavior where applicable.
- Filters for one dataset belong in one compact bar. A multi-option status
  filter uses a select, not a separate row of action-sized buttons.
- A disclosure always has a visible expansion indicator. A flex-styled native
  summary needs an explicit chevron because flex removes its browser marker.
- Put help buttons beside headings, outside the heading element, so the
  heading and its section retain a short accessible name.
- Tab groups support arrow keys, Home and End, with only the selected tab in
  the tab sequence. Closing details restores the control that opened them.
- Hover fills must remain distinct and keep normal-text contrast in both
  themes. Canonry deepens the dark destructive hover fill to retain readable
  white labels.

## Surfaces and data

- Choose a named material for a bounded surface. The preset owns the fill,
  outline, radius, and layered shadow; do not add a second border or shadow
  that doubles its edge. Spacing remains the component's responsibility.

  | Material | Use | Radius |
  | --- | --- | --- |
  | `material-base` | Resting cards and bounded table surfaces | 6px |
  | `material-small` | Slightly raised inline content | 6px |
  | `material-medium` | Raised panels | 12px |
  | `material-large` | Prominent raised content | 12px |
  | `material-tooltip` | Floating help | 6px |
  | `material-menu` | Menus and scope pickers | 12px |
  | `material-modal` | Dialogs and drawers | 12px |
  | `material-fullscreen` | Inset takeovers | 16px |

- Use the lowest appropriate elevation and a matching stacking order. A sheet
  attached to a viewport edge keeps that edge square. Tooltips alone may use a
  triangular stem. Keep dialog roles, keyboard dismissal, focus management,
  and accessible names on the existing interactive wrapper.
- Cards are for a bounded interpretation, readiness state, or callout. They are
  not the default page container.
- Never nest cards. Avoid grids of identical cards.
- Use section dividers for page structure and tables for three or more
  structured records.
- One chart or table should dominate a section. Secondary detail collapses.
- Radial/progress gauges require a real bounded scale. Raw event counts,
  sessions, hits, and totals use flat KPI rows without synthetic progress.
- Status color communicates state; it is not decoration.

## Navigation and naming

- Global surfaces and project surfaces must be named by scope. Source
  administration is not the same as project analysis.
- The sidebar label and destination page title must match.
- Do not repeat a global collection link and collection heading with the same
  label in one navigation group.
- Keep project identity in the topbar breadcrumb. With the desktop sidebar
  open, show the selected section as the page heading. Keep the project
  switcher above the section links. In the tab layout the project name is
  the page heading, visible below md and in embeds. Project settings owns
  domains, aliases, locations and engine choices.

## Accessibility and responsive behavior

- Normal text must meet WCAG AA contrast. Interactive controls have visible
  focus states and keyboard access. Keep desktop controls compact; increase
  standalone touch targets for coarse pointers where needed.
- Do not communicate state through color alone.
- Agent Readiness graph states use the dedicated color-vision-safe
  `--chart-site-health-*` palette plus matching status glyphs in labels, search,
  and the legend. Node size remains reserved for internal-link importance.
- Dense tables may scroll horizontally; controls and headings must reflow
  without clipping at narrow widths.
- Respect reduced-motion preferences. Motion only explains state changes.

## Canonry-specific invariants

- `ToneBadge` remains the status vocabulary.
- Mention and citation labels must preserve their independent data semantics.
- Recharts is the only chart library and is consumed through
  `ChartPrimitives.tsx`.
- Embed mode remains read-only and may hide chrome, actions, or disallowed tabs.
  The one exception is the client Queries tab: when the agency lets a
  dashboard's clients manage their own queries, they can add and remove that
  project's queries there, and nothing else.
- Keep each distinct user task and its evidence reachable. Consolidate
  duplicated figures, controls and explanations. Retire decorative, misleading
  or redundant UI and record what replaced it. A hidden diagnostic must never
  be the only indication of missing data, risk, or a permission boundary.
- The top level of a list, row, or summary strip shows the simplest summary:
  one figure per signal. Per-provider detail opens on expand. Never add a
  column or a name per provider at the top level, so the layout does not grow
  as providers are added.

## Review checklist

- Can the page purpose be understood without reading supporting copy?
- Is there one obvious primary action?
- Did any implementation detail leak into the default view?
- Is any meaningful text below 13px or using `text-muted`/`text-faint`?
- Are text presets intact, with no text below the 12px metadata minimum?
- Does each bounded surface use one material without duplicated chrome?
- Do colors, native controls, charts, and floating layers work in both themes?
- Is a pill being used for navigation, filtering, or an action?
- Are multiple cards competing at the same visual weight?
- Does every empty or failure state offer a truthful recovery path?
- Can someone verify the result, inspect exceptions and act without losing
  context? Did we remove duplicate choices and document any retired UI?
- Do the screenshots show the empty and zero states of every figure that moved?
- Were focused tests, typecheck, lint, build, and representative visual states
  checked?

## Rendered acceptance

Before changing a surface, inventory its routes and states, including Simple
and Advanced paths. Inspect actual desktop screenshots and operate the controls;
source inspection, a clean detector, and passing component tests cannot approve
visual hierarchy. Check the complete page, not only the edited fragment.

For changed surfaces, inspect normal data, empty and single-record states,
unavailable data and recovery, expanded details, long labels, and keyboard
return focus. Check the default and light themes at desktop widths. Keep
before/after evidence for layout changes and record any unexercised state.
A dashboard-wide review covers every routed page family, shared overlays and
onboarding transitions, with an explicit coverage matrix rather than a sample
of the main overview. Review independently before sharing detector findings.
