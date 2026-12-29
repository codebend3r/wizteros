# Changelog

All notable changes to wizteros, one section per released tag, newest first.

Versions here are release bookkeeping for a private stack with no downstream
semver consumers, so features and fixes both land as patch. Minor marks a
milestone the admin has to notice. See `.claude/skills/version-bumper/SKILL.md`
for the calibration.

Every tag is annotated, sits on a `WZ: Bump version to X.Y.Z` commit, and matches
the version recorded in the tree at that commit. That was not always true; the
history was rewritten on 2026-08-08 to make it so. See
[The 2026-08-08 history rewrite](#the-2026-08-08-history-rewrite).

## v0.5.4 (2026-12-29)

- Show each container's version on the Fleet page with a mark for current or
  update available, checked against ghcr.io and Docker Hub every 5 minutes
- Give every fleet card a status pill, adding `Needs attention` for hosts in
  a warning state
- Let the Fleet page span the full window, and keep the metric tabs in the
  full-screen chart
- Probe Balerion's GPU, and drop Plex from Caraxes, closing its open
  `plex:` incident
- Retry sign-in through short Supabase outages with a plain error message,
  and keep the Supabase project awake with a scheduled workflow
- `arr-stack-update` skips the `arr-runner` project and removes unused images
  and stale containers once a host verifies healthy
- Deploy note: fleet-monitor changed. Run `deploy-nas` so the NAS matches
  this tag

## v0.5.3 (2026-11-26)

- Add Balerion to the fleet as a sixth monitored host, with its own series
  colour on the Fleet charts
- Cap the Fleet host grid at three columns, so six hosts lay out 3 by 2,
  then 2 by 3, then one
- `arr-stack-update` skips whole non-media compose projects (`stripe-bridge`,
  `raven`) by project label, so Meleys updates again now that raven runs there
- PR bodies use `## What`, `## Why` and `## Verified` headings
- Deploy note: fleet-monitor changed. Run `deploy-nas` so the NAS matches
  this tag

## v0.5.2 (2026-11-07)

- Add disk and storage charts to the Fleet page, backed by a new
  `GET /fleet/disk`, and open any chart full screen in a native dialog
- Plot disk usage as used space rather than free, keep percent charts on a
  fixed 0 to 100% axis, and let each legend's checkboxes hide host lines
- Link each host card to its DSM login page in a new tab
- Add a dry-run-by-default cleanup script for SABnzbd's Complete folder on
  Vermithor, deleting only releases the arr apps already hold
- Update every dependency to latest (nx 24, stylelint 18, happy-dom 21),
  pin shared versions through Bun catalogs, and fail `check:repo` on any
  ranged version; stripe stays on the release for the bridge's API version
- Deploy note: the fleet-monitor changes were hand-copied to the NAS ahead
  of main. Run `deploy-nas` so the NAS matches this tag

## v0.5.1 (2026-10-25)

- Apply subscription tier rules across eligible, non-retired NAS servers,
  keeping Caraxes and private libraries excluded
- Reject identity links that would create chains or cycles, and build the
  member roster from canonical identities while retaining every payer
- Preserve billing cancellation outcomes when banning a member, and show
  actionable notices when individual Stripe cancellations fail
- Reconcile portal member actions with server state and keep optimistic
  rollbacks from overwriting unrelated changes
- Reuse recovery invitations after email delivery failures instead of
  minting another invitation when the same invoice is retried
- Deploy note: deploy the bridge before the updated portal so its billing
  outcome responses are available. The NAS requires a separate deployment

## v0.4.4 (2026-10-20)

- Read a member's ban and VIP standing across every address they use. Tags
  were written under the Plex address but read under the Stripe payer
  address, so a banned member was still renewed and a VIP was time-boxed and
  disabled on cancel. A redeemed invite now links a payer to its Plex account
  the way an admin link does, a ban covers every address, and reissue refuses
  a person banned under any of them
- Resolve members through one Wizarr snapshot in checkout, renewal, cancel,
  the dunning line, the expiry sweep and the stranded-VIP alarm, so a new
  signup reads `/api/users` once instead of twice. Checkout now reads Wizarr
  before the ban check, so a Wizarr outage defers the invite to Stripe's
  retry
- Reject a reissue for an unknown tier with a 400 instead of normalising it,
  acknowledge a failed-payment invoice that carries no customer instead of
  looking one up, and tag real tier-scope alarms `[TIER_SCOPE_ALARM]` so a dependency
  failure never matches them
- Rewrite the landing page in contribution terms: the hero lists server,
  storage and maintenance costs instead of content categories, and the status
  board drops its placeholder uptime and status figures for "Not connected"
  and "Unverified". The cost split is labelled illustrative
- In the portal, require every field of a member payload, treat a
  fleet-monitor 401 as signed out, and clear local session state and cached
  queries on sign-out even when Supabase's sign-out fails
- Stop maintaining the fleet monitor's `rollup_5m` and `rollup_1h` tables,
  its `coverage` mark and the `samples.kind` column, none of which were read.
  History still reads raw samples capped at seven days, and the seven-day
  prune still runs on a worker thread. The live `fleet.db` is untouched: no
  table or column is dropped, and the dead rollup rows simply stop being
  pruned
- Restructure the rest of the fleet monitor with no change to its API: one
  `initDb` shared by the API and both loops, one cadence helper for the
  loops, a transport that owns its result shape, and plexSync split into
  client, history and inventory modules behind one Plex client and pager. A
  200 whose body is a bare JSON `null` now fails as `bad_json` instead of
  reading as a successful sync. The one-round plexSync entrypoint moves from
  `dist/plexSync.js` to `dist/plexSync/index.js`
- Run PR checks on PRs only and every project's checks on each push to
  `main` (`main-checks.yml`), with the checks running concurrently on one
  runner and both images built and smoke-tested side by side. CI now also
  gates the tooling tests, version parity, the security scan and workflow
  linting
- Share the server TypeScript and lint configs (`tsconfig.server.json`),
  move the duplicated error, number and record helpers into
  `libs/server-common`, and leave the bridge's test helpers out of its
  production build
- Group both `.env.example` files into sections, document the variables they
  left out (commented, with their defaults), and mark `PUID`/`PGID` legacy
- Deploy note: this release changes the bridge and the fleet monitor, so the
  NAS needs `bun run deploy:nas` (now backed by the `deploy-nas` skill)

## v0.4.3 (2026-10-16)

- Move the Bun pin to 1.4.3 in `packageManager` and Netlify's `BUN_VERSION`.
  The NAS images install Bun from that pin, so this release rebuilds them
- Hash every `VITE_*` variable and the portal's `.env*` files into
  admin-portal's `build` cache key, so a Netlify env change no longer
  redeploys a cached bundle with the old values inlined

## v0.4.2 (2026-10-16)

- Read the fleet's addresses and the collector's ssh account from env
  (`FM_HOST_IPS`, `FM_SSH_USER`) instead of the source. The fleet monitor and
  the collector refuse to boot when either is missing or malformed, naming the
  variable but never echoing a value
- Move the portal's admin allowlist and footer contact to
  `VITE_ADMIN_ALLOWED_EMAILS` and `VITE_CONTACT_EMAIL`; the footer link hides
  when the contact is unset
- Scrub LAN addresses, the tailnet name, home paths and member emails from
  docs, tests and skills, and add the `security-audit` skill with
  `bun run security:scan` for the tree and the history
- Deploy note: the NAS `.env` needs `FM_HOST_IPS` and `FM_SSH_USER`, and
  Netlify needs `VITE_ADMIN_ALLOWED_EMAILS`, or admin login is locked out

## v0.4.1 (2026-10-09)

- Answer a wrong method on a known route with 405, `{"detail": "Method Not
  Allowed"}` and an `Allow` header in both servers, as the FastAPI services
  did, where the NestJS port had fallen through to 404. Lives in
  `libs/server-common` as `starletteMethodNotAllowed`
- Version every workspace package in lockstep: `fleet-monitor` and
  `server-common` now carry the release version, `scripts/version-markers.mjs`
  lists every marker, and `release.sh` and CI's version-parity job cover all of
  them plus `bun.lock`'s workspace entries

## v0.4.0 (2026-10-09)

- Move both servers from Python to NestJS 12 on Node 24 (Fastify, ESM), with
  one shared lib, `libs/server-common`, for the Supabase admin guard, env
  parsing, the per-unit-of-work SQLite helper and the row guards. Both keep the
  FastAPI wire the portal reads (snake_case fields, `{"detail": ...}` errors,
  Pydantic timestamps) and open the live `bridge.db` and `fleet.db` unchanged,
  with no data migration
- Port the stripe bridge: every module behind a `Bridge` of service ports, all
  321 Python tests ported (413 in total), and 61 of 61 admin GETs matching the
  Python bridge on a copy of the live `bridge.db`. Webhook deliveries are
  handled one at a time, since the Node handlers await between Wizarr and
  Stripe calls. `GET /version` now reads `apps/stripe-bridge/package.json`
- Port the fleet monitor, API and collector: 549 Vitest tests and 138 of 138
  routes matching the Python API on a copy of the live `fleet.db`. Compaction
  runs in a worker thread that is joined on shutdown, and the collector gets a
  60 second stop grace
- Remove the Python apps and their toolchain from the repo, Nx, CI and hooks
- Add a paged watch history table to the plays page, backed by a new
  `GET /plays/history`, with each row opening its viewer's or title's history
  and the plays tables restyled around server and type pills
- Redesign the fleet host cards to one reading per row, with `/fleet`
  reporting the watched volume's free space and mount
- Restructure all three apps for code quality without changing behaviour:
  one sign-out-on-401 handler in place of thirteen guards, the member page
  split from 1033 lines into five components and a hook, and shared chart,
  menu and spinner components replacing the copies
- Replace husky with lefthook for the git hooks, same gates in the same order

## v0.3.9 (2026-09-19)

- Add a Plex play history page to the admin portal, backed by a new collector
  in fleet-monitor that reads each of the five servers' own completed-play
  ledger: a year backfilled on first run, then polled every five minutes with
  a two day overlap, enriched with show, album and source quality, and
  inventoried for what has never been played
- Serve the history through six admin-gated fleet-monitor routes (overview,
  viewers, one viewer's history, most played, most rewatched, never played)
  plus sync status, all behind one filter bar for range, type, quality and
  server
- Exclude the Caraxes scratch libraries from play history, matching whole
  path segments under `FM_PLEX_EXCLUDED_PATHS`, and purge what was already
  stored for them
- Keep every play history view in the URL, page and search included, in
  place of the persisted prefs store, so a refresh, a bookmark and a shared
  link reopen the exact view
- Open any title's own play history, grouped the way the rankings group, with
  titles clickable from the rankings and a viewer's history, and the viewers
  in a title's history clickable back
- Push every play history change onto browser history, skipping a press that
  changes nothing, so the back button retraces the admin's steps
- Count a viewing Plex logged twice as one play: a completion the same viewer
  logs against the same item sooner than it runs for is dropped on every
  read, the ledger is left untouched, and the sync line counts through the
  same rule

## v0.3.8 (2026-09-18)

- Update every dependency to its latest release, majors included: React 19.3,
  Vite 8.3, TypeScript 7.0, `@vitejs/plugin-react` 6.1, Nx 23.2, and
  `@testing-library/jest-dom` 7, plus a ruff repin to 0.16.8 in both Python apps
- Drop the scss `api` option from the Vite config, which Vite 8 removed
- Freeze the clock per mount on the Income and User pages, moving the
  render-time `Date.now()` calls into lazy state initializers so the headline
  and the untouched expiry draft cannot drift while the page sits open
- Sign out before setting the rejection message in the login gate, so the
  message lands on the signed-out form instead of the screen being left
- Pin Bun to 1.4.2, with CI and Netlify both reading the pin from
  `packageManager` and the guard script rejecting a mismatched Bun

## v0.3.7 (2026-09-17)

- Sweep Stripe for missed payments on a schedule and mail the admin a dunning
  report, with a signup alert on every tier checkout
- Keep access when a member holds a second Stripe customer at the same address
  and that sibling subscription is still paying
- Surface missed payments and lost access on the member page, in its own
  callout component
- Make operator alerts never raise, so a mail failure cannot take down a webhook
- Move the sweeps into their own module and share one payment-state table
  between the sweep and the webhook, with the alert bodies pulled out of the
  dispatcher
- Scope the gold tier to the whole fleet minus the retired servers
- Rewrite the landing hero copy, deal the ticker in three tones, and swap the
  body and pixel faces to Nunito Sans and Doto
- Fix the arr stack pull failing silently, and label the CI workflows with emoji

## v0.3.6 (2026-09-04)

- Refine the fleet chart frame and axis: label the time axis at round minutes,
  capped at twelve and dated past a day, fetch a lead-in minute so each line
  enters from the frame edge, and size the value axis from its widest label
- Add a chart expand toggle to the fleet preferences, persisted like the rest
- Add an Icon primitive drawn on one 16px stroke grid and hidden from assistive
  tech, plus an IconTile that tints a square in the muted, healthy, or series
  tone, with a new small-chrome radius token
- Put icon tiles on the fleet controls and host cards: chart tabs stack a glyph
  over the title, the expand toggle becomes an icon-only button, the range
  picker and update slider lead with a mark, and host cards tile every reading
  in the host colour alongside the status pill and inventory rows

## v0.3.5 (2026-09-04)

- Add an income analytics dashboard to the admin portal, with current monthly
  contributions by tier, month-over-month growth and movement charts, an event
  timeline, and monthly summaries derived from member and action history
- Expose the complete member action log through the bridge admin API so the
  income view can reconstruct signups, tier changes, cancellations and outages
- Add durable member bans: disable access immediately, schedule Stripe billing
  cancellation, block later checkouts, invites, renewals and reconciliation,
  and surface the state and action throughout the admin portal
- Keep the member-table sort in the URL, default the list to lifecycle status,
  and leave alternate billing identities to the member detail page
- Share responsive chart measurement and scale helpers between the fleet and
  income views, with regression coverage across the portal and bridge

## v0.3.4 (2026-09-04)

- Drop stale Wizarr library names from every invite scope: Wizarr shares by
  library name from a cache only a manual scan refreshes, and a Plex rename
  ("33. Formula 1" to "22. Formula 1" on Meleys) made Plex reject every pending
  bronze, silver and gold invite whole. The bridge now reads each server's live
  sections from plex.tv, drops rows whose name no longer matches on the
  checkout, admin reissue and baseline paths, and names the stale rows in the
  hourly scope check and its alert; plex.tv being down trusts the cache, and
  retired servers are ignored
- Collapse the admin side menu behind a hamburger at every width, rendered only
  while open so a collapsed menu leaves no empty column and no hidden links in
  the tab order; the open flag persists under `wz-menu`
- Stop the fleet chart blanking a few seconds in: read each host's cadence once
  off the readings and carry one point onto the present, so an hour-open tab
  draws 121 rows instead of 3601

## v0.3.3 (2026-09-03)

- Recover access after a failed payment: `invoice.payment_failed` and
  `customer.subscription.updated` now land behind a new `payment_state` column,
  so access is never revoked while Stripe retries, and `invoice.paid` clears the
  flag, issues a tier-scoped invite when nothing resolves to extend, and alerts
  the operator instead of returning on a lone warning
- Link a member's paying address to the account they watch with: a
  `member_links` table, `POST /admin/link-address`, and a "same person" action
  beside the duplicate badge, honored by the renewal, cancel, and expiry paths
  so one person stops reading as two rows
- Keep a member's access when only one of their subscriptions ends, and never
  let a cancelled subscription take a VIP's access; a sweep alarm now mails when
  a VIP holds no records at all
- Stop the expiry sweep passing over members it can never anchor: re-anchor at
  the sweep when the signup window has already lapsed, never stamp a past date,
  and resolve records through `member_links`
- Close the expiry gap for members whose Plex address differs from their Stripe
  one, by falling back to the redeemed invite's `used_by`; the invite email now
  asks new members to create their Plex account with the address it was sent to
- Resolve Wizarr `used_by` reprs (`<User 281>`) to real member records, so
  redeemed invites resolve again in the bridge and in the `member-triage` and
  `stripe-reconcile` skill scripts
- Make a duplicated email resolve to one predictable customer row: a real `cus_`
  row outranks an admin placeholder, and the newest checkout wins among real ones
- Widen gold to every shareable library on Meleys, Vermithor, Vhagar and Syrax,
  and retire Caraxes outright behind `RETIRED_SERVERS`, so no tier can resolve
  one of its libraries
- Stop minting invite links Wizarr never expires (#51): Wizarr honors only
  `{1, 7, 30}` day expiries and silently falls back to "never", so an unhonored
  value now snaps up to the next honored one and logs the substitution
- Show payment failures and dual addresses on the admin pages: a Payment Failed
  status with its own filter pill on `/manage`, a Stripe address shown only when
  it differs from the Plex one, and a possible-duplicate badge for two addresses
  one edit apart or the same Gmail mailbox written with dots or a `+tag`
- Keep the members search in the url (#53), so a refresh, a bookmark, or a
  pasted `?search=` link lands on the same filtered list
- Add a second oxlint and oxfmt pair at the repo root (#52), covering the 15
  `.mjs` files under `scripts/` and `.claude/skills/`, the docs, and the root
  config files that nothing linted or formatted before
- Document the billing-failure runbook in `docs/billing-failures.md`, the sweep
  fallback in `docs/invite-flow.md`, and fleet-monitor in CLAUDE.md
- Match youth libraries by title in the tiers e2e, so regrouping the Plex
  libraries renumbers them without breaking the expectation

## v0.3.2 (2026-08-30)

- Rebuild the fleet host card: band it into identity, readings, and inventory,
  tint the name band with the host's series colour, meter the capacity
  readings, and move GPU and containers into a footer so every card shows the
  same four readings
- Hold the chart panel's shape while a kind or range has no cached payload, so
  switching tabs or ranges no longer collapses the panel and jumps the page
- Read the fleet chart against the clock: a 15 minute range, quarter-hour x
  axis labels, a dated tooltip, and the newest reading's age reported only
  once the collector is actually late

This tag was cut by a bare `npm version` outside `scripts/release.sh`, so it
sits on a commit that bumped only the root marker and predates this section;
the admin-portal and bridge markers caught up in a follow-up commit. It is the
one exception to the tag invariant above.

## v0.3.1 (2026-08-28)

- Chart the fleet over time: the collector now serves per-host CPU busy history
  (up to a week), and the `/fleet` page renders it per second across pickable
  ranges with per-host colours, an update-rate slider, and preferences persisted
  in a zustand store
- Add memory, GPU, and network charts beside CPU, selected by tabs, with
  per-metric scaling and copy
- Gate the fleet API behind the admin Supabase session: the collector verifies
  the session itself, the portal sends it with every read, and cross-origin
  reads are allowed so the Netlify-hosted portal can reach the NAS
- Deploy the fleet monitor beside the bridge on the NAS via `docker-compose.yml`
  and `scripts/deploy-nas.sh`
- Let an admin page opt out of the hard refresh, so the fleet page keeps its
  chart state
- Widen the fleet grid with a new wide max-width token, and fix the chart
  tooltip box and axis typography
- Replace gale with stylelint for SCSS linting, and run lint-staged against the
  files in the commit with per-app configs

## v0.3.0 (2026-08-23)

- Add the fleet-monitor app and fleet overview page (#46): a new Python service
  (`apps/fleet-monitor/`) that probes the five Synology hosts over SSH for
  system, process, and Docker state, rolls the samples up, and raises incidents,
  plus a `/fleet` page in the portal that renders it
- Harden fleet-monitor and move host judgments server-side (#49): health verdicts
  are now decided by the collector rather than the browser, so every client reads
  the same call
- Add the annual pricing preview and lead with the tiers (#48): a billing-period
  toggle, an annual preview page, and a landing page reordered to open on the
  tiers
- Ledger follows the selected tier (#45): the StatusBoard ledger now tracks the
  tier the visitor has selected instead of holding a fixed one
- Match the youth allowlist on library titles (#47): the youth tier resolves
  libraries by title with the `NN. ` ordering prefix stripped, so renumbering the
  Plex libraries no longer silently empties the tier

## v0.2.2 (2026-08-14)

- Implement the Marquee Ledger redesign (#44): refreshed Hero, Pricing, Footer,
  Support, User, and Manage surfaces, a new StatusBoard component, and a Design
  reference page
- Rotate and audit the baseline invitations (#43): the bridge now owns the four
  per-tier baseline invite links, rotating them daily and persisting them in the
  store

## v0.2.1 (2026-08-08)

- Keep tier card copy on infrastructure language (#40): feature rows and tier
  summaries now describe playback capability (resolution, audio, downloads,
  request queue) instead of naming libraries or catalog scope
- Track the release version in the bridge and expose it at `GET /version`, so
  the deployed container can report which release it is running

## v0.2.0 (2026-08-08)

Minor: the repository layout changed underneath both apps.

- Convert the repository to an Nx monorepo over bun workspaces (#31), moving
  `web/` to `apps/admin-portal/` and the bridge to `apps/stripe-bridge/`
- Share every tier from Meleys only and stop duplicate invites (#20)
- Split the NAS stack into two compose projects
- Add a version-bumper skill (#21) and a deploy-nas skill for the bridge
- Add a sanity-check workflow for merges to main

## v0.1.5 (2026-08-01)

- Mobile-ready pages and a warm admin snapshot (#18)
- Stripe customer links and a clean test suite (#16)
- Adopt oxlint, oxfmt, gale and tsgo (#15); gale was later dropped and SCSS
  linting moved back to stylelint
- Package the bridge, consolidate docs, bump React 19 (#14)
- Bump Netlify Node to 24 (#13)

## v0.1.4 (2026-07-27)

- Gate the admin pages behind a Supabase login (#8)
- Add the admin side menu and live plex.tv access (#7)
- Fix paid expiry windows and show real server and library counts (#12)
- Decouple Invited status from a real payment signal (#10)
- Migrate tooling to Bun and add VIP email copy buttons (#9)
- Show the invite date and its 14 day window on the member page
- Keep the test env hermetic against a local `.env`
- Add release scripts for version bumps

## v0.1.3 (2026-07-23)

- Add an allow-downloads toggle to the member page (#6)
- Rebrand the kids tier to youth (#5)
- Update deployment docs for the Stripe live switch

## v0.1.2 (2026-07-21)

- Add an `/invite` page for inviting a brand-new person (#4)
- Add a CI workflow for lint, web, and bridge checks on every push
- Keep access through the invite window and add a 14-day grace status
- Overhaul the `/user` member detail page: per-member action history, hard tier
  reset, datetime expiry controls, confirmation on every member-changing action
- Add member libraries and notes to the admin API, rendered as pills with counts
- Share the admin header and footer across all admin pages
- Email the invite link on admin reissue, and keep re-invited members on `/manage`
- Set the brand wordmark in Lily Script One; show the mascot logo in the header
- Normalize tier cards into a fixed feature checklist, relabel kids as Youth,
  drop Youth to $10, and widen the desktop layout to 80rem

## v0.1.1 (2026-07-17)

- Show all members, overhaul `/manage`, add the `/user` detail page (#3)
- Add `/manage` and `/reset-user` admin pages (#2)
- Scope checkout invites by subscription tier, with a tier rules module and
  library scoping in `WizarrClient`
- Replace the single price CTA with four pricing cards
- Style the invite email with a branded HTML template
- Switch public ingress from Cloudflare Tunnel to Tailscale Funnel, and serve
  the webhook at `/webhook` as well as `/stripe/webhook`
- Reset existing members at checkout for re-join
- Migrate the web app to bun with exact dependency versions
- Add ESLint, Prettier, and husky pre-commit and pre-push hooks
- Use the `@/` alias for all web TypeScript imports

## v0.1.0 (2026-07-13)

Opens the 0.1.x line that carried the Westeroz landing page. This tag and its
bump commit were added by the 2026-08-08 history rewrite; the original history
jumped from `v0.0.2` straight to `v0.1.1`, leaving the landing-page work
untagged. The release itself is a version bump only, so its contents are the
42 commits that follow it, listed under v0.1.1.

## v0.0.2 (2026-07-13)

- Scaffold the Westeroz landing page (Vite + React + TS) from a design spec
- Compose the landing page from Hero, Support, and Footer sections
- Add env-swappable site config
- Set the contribution price to $8 per month
- Darken the CTA accent for WCAG AA contrast
- Add Netlify config and landing page docs

## v0.0.1 (2026-07-13)

Initial release.

- Scaffold the Wizarr + Tautulli + Stripe bridge stack
- Implement the stripe-bridge paid-access service
- Add the stripe-bridge test suite and e2e harness

## The 2026-08-08 history rewrite

Every commit on `main` was rewritten on 2026-08-08 and every tag was recreated.
**Clones made before that date share no commits with the current `main`**; the
fix is a fresh clone, or `git fetch origin && git reset --hard origin/main` on a
branch with nothing worth keeping.

What was wrong, and what the rewrite did:

**The 1.0.x phantom.** Two accidental `npm version` runs had pushed the root
`package.json` to `1.0.1` and then `1.0.2`, while the tags placed on those
commits said `v0.0.1` and `v0.0.2`. The root stayed at `1.0.2` through `v0.1.1`
and `v0.1.2` as well, so for four consecutive tags the tag name and the recorded
version disagreed, and the bump commits carried subjects naming versions that
were never released. The rewrite set those trees to `0.0.1` and `0.0.2` and
corrected the two commit subjects. The commit that had reset the root to `0.1.2`
became a no-op once the phantom was gone and was dropped.

**`v0.1.0` did not exist.** The web app was scaffolded at `0.1.0` and carried
that version until the `0.1.1` bump, but no tag was ever cut, so the series
jumped from `v0.0.2` to `v0.1.1`. The rewrite inserts a real
`WZ: Bump version to 0.1.0` commit after `v0.0.2` and tags it.

**Root and app were out of lockstep until `v0.1.3`.** At `v0.1.1` the root read
`1.0.2` while the web app read `0.1.1`; same shape at `v0.1.2`. The rewrite moves
every version marker together at every bump commit, including `package-lock.json`
where it still existed, so lockstep now holds from `v0.0.1` onward.
`scripts/release.sh` refuses to release when the markers disagree.

**Tag creation order was not version order.** `v0.0.1`, `v0.0.2`, `v0.1.1`, and
`v0.1.2` had all been created on 2026-07-22, in the order `v0.1.1`, `v0.1.2`,
`v0.0.1`, `v0.0.2`, so sorting by creation date put the `0.0.x` pair last. Each
tag is now stamped with its own commit's date, so creation order, version order,
and commit order agree.

**Two tag types.** `v0.0.1` through `v0.1.2` were annotated; `v0.1.3` through
`v0.2.0` were lightweight and carried no tagger or message. All nine are now
annotated, and `scripts/release.sh` only ever creates annotated tags.

**Early tagging cadence was uneven, and still is.** `v0.1.0..v0.1.1` spans 42
commits and `v0.1.1..v0.1.2` spans 30, against 4 to 10 commits per tag from
`v0.1.2` onward. That is real history, not bookkeeping, so the rewrite left it
alone; those early tags remain too coarse to be useful rollback points.
