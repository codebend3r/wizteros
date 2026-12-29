---
name: arr-stack-update
description: Use when the media stack containers on the Synology docker hosts need to move to their latest images — Sonarr, Radarr, Sabnzbd, Prowlarr, Lidarr, Seerr, Audiobookshelf, Bookshelf, or Jellyfin. Triggers include "update the arr stack", "update sonarr and radarr", "pull the latest images on Meleys", "are the containers out of date", "update docker images on the NAS", "the arr apps are stale", "update Jellyfin on Vhagar". Covers Meleys, Vermithor, and Vhagar. Only applies to the wizteros repo.
---

# Update the *arr stack

## Overview

Moves the media-stack containers on the two Synology docker hosts to their latest
images: pull, recreate **only what actually changed**, prove each service answers
again, and roll a service back to its previous image if it does not.

**Sonarr, Radarr and Lidarr always run the latest beta**, on every host: LinuxServer's
`:develop` tag, listed in the script's `BETA_SERVICES`. A run moves any of them still on
another tag over to it, so never "fix" one back to `:latest`.

Everything else tracks its own floating tag (`:latest`, or `:hardcover` for bookshelf),
so "update" means _repull the tag and recreate the container_. There is no version to
bump anywhere in this repo.

**Scope: the media stack only.** `stripe-bridge` is built from this repo rather than
pulled, and belongs to the `deploy-nas` skill. `wizarr` and `tautulli` hold live state
and are excluded by default — see Stateful Services below.

## The stacks

Meleys and Vermithor each keep their stack in one compose project, discovered at runtime
from container labels — never hardcode the paths, they have moved before.

| Host        | Project    | Directory                  | Services                                                                                 |
| ----------- | ---------- | -------------------------- | ---------------------------------------------------------------------------------------- |
| `meleys`    | `westeroz` | `/volume1/docker/westeroz` | sonarr, radarr, sabnzbd (+ wizarr, tautulli)                                             |
| `vermithor` | `essoz`    | `/volume1/docker/essoz`    | sonarr, radarr, lidarr, prowlarr, sabnzbd, seerr, audiobookshelf, bookshelf (+ tautulli) |
| `vhagar`    | `jellyfin` | `/volume1/docker/jellyfin` | jellyfin                                                                                 |

Meleys and Vermithor both run a `sonarr`, a `radarr` and a `sabnzbd`. **Always name the host** — never
say "the sonarr container".

**Meleys and Vhagar both also run `raven`** (`/volume1/docker/raven`), its own compose project and
not part of the media stack. The script skips it through `OTHER_PROJECTS`; without that, the
one-project check stops both hosts at discovery. Vermithor's `arr-runner` (`/volume1/docker/arr-runner`,
a GitHub Actions runner) is skipped the same way, and for the same reason. Vhagar's docker sudo uses the stored keychain
password, like Vermithor.

**Jellyfin's bind mounts are CIFS remote folders** (`/volume1/Vhagar/{Caraxes,Meleys,Syrax,Vermithor}`).
After a fleet-wide reboot (a DSM update) Vhagar mounts them before the other boxes serve SMB, the
mounts fail once and are never retried, and a recreate then fails with `Bind mount failed:
'/volume1/Vhagar/Caraxes/Media' does not exist`, leaving Jellyfin down. Check
`mount -t cifs` first; `sudo /usr/syno/bin/synomount --resume` remounts every record, then
`docker start jellyfin`. Never use `synomount --all`, which deletes non-automount records.
Its first boot on a new release can sit at `Degraded` for several minutes while it migrates.

Full inventory, ports, and volume layout: `docs/arr-stack.md`.

## Running It

```bash
.claude/skills/arr-stack-update/scripts/update-arr-stack.sh meleys
.claude/skills/arr-stack-update/scripts/update-arr-stack.sh all --check
```

| Flag                 | Meaning                                                                |
| -------------------- | ---------------------------------------------------------------------- |
| `--check`            | Pull images and report which are newer; leave containers running as-is |
| `--services "a b"`   | Update only these compose services                                     |
| `--include-stateful` | Also update wizarr and tautulli — snapshot them first                  |
| `--keep-images`      | Skip the cleanup that runs once a host verifies healthy                |
| `--no-rollback`      | Leave a service that fails its health check on the new image           |
| `--timeout <s>`      | Readiness wait per service, default 120                                |

Run it as one Bash invocation so the user sees the whole transcript. Reach for
`--check` first when the user is asking _whether_ anything is stale rather than telling
you to update it.

## What It Does

1. **Preflight** — SSH reachable, and works out whether that host's docker sudo needs a
   password.
2. **Discovers the stack** from `com.docker.compose.*` labels: service names, project
   directory, published ports. Filters out the stateful and non-pulled services.
   Rewrites the compose file, after backing it up beside itself, when a beta service names
   another tag; `--check` only reports it.
3. **Records a rollback point** — the image ID each container is currently running.
4. **Pulls** the tags for the selected services, and **aborts the whole run if the pull
   fails** — see Hard-Won Details, a swallowed pull failure is indistinguishable from an
   up-to-date stack.
5. **Compares** each tag's image ID before and after. Exits early when nothing moved,
   which is the common case on a stack updated last week.
6. **Copies the database aside** for each changed beta service: stops it, then copies its
   `.db` and `config.xml` to `<project>/backups-pre-update/<service>`, replacing the copy
   from the run before. A failed copy aborts before anything is recreated.
7. **Recreates only the changed services** — `compose up -d <changed>`. Untouched
   services keep their uptime.
8. **Verifies** each recreated service: container `running`, then its published port
   answers over HTTP within the timeout.
9. **Rolls back** just the services that failed, by re-tagging the previous image ID and
   forcing a recreate. Healthy services are left on the new image.
10. **Cleans up** once every recreated service on the host answered (or nothing needed
    recreating): stopped media-stack containers compose will never start again, and every
    untagged image no container uses. Skipped on a host where anything failed.
11. **Reports** the version each app logged on boot, and the space the cleanup reclaimed.

## Stateful Services

`wizarr` and `tautulli` are in these same compose projects but excluded from the default
set, because their bind mounts are live production state — Wizarr's member DB and healed
library-name cache, Tautulli's watch history.

Before ever passing `--include-stateful`:

- **REQUIRED:** snapshot first with the `nas-state-backup` skill.
- For Wizarr specifically, prefer the `wizarr-upgrade` skill, which judges whether a
  given release is safe to take and knows the rollback shape.

`stripe-bridge`, `fleet-monitor` and `fleet-collector` are filtered out unconditionally, as
their whole `stripe-bridge` compose project is in `OTHER_PROJECTS`. They are built from this
repo, `compose pull` has nothing to fetch for them, `deploy-nas` owns their lifecycle, and on
meleys their project directory would otherwise clobber the media project's.

## Hard-Won Details (do not "simplify" these away)

- **A failed pull must be loud, or nothing ever updates.** This is the one that bit
  hardest. `compose pull` is all-or-nothing: give it one bad service name and it aborts
  having fetched _nothing_. Every image ID then sits unmoved — which the comparison step
  cannot tell apart from a genuinely current stack, so it cheerfully prints "already
  current" for all of them and exits 0. The pull's exit status is checked and `die`s on
  failure for exactly this reason. Never restore the old `| grep … || true` shape that
  swallowed both the error text and the exit code.
- **Distrust a blanket "every service is already on the latest image."** On a stack that
  has not been touched in weeks that verdict is far more likely to be a silent pull
  failure than the truth. Confirm by rerunning one service with `--services`: if that
  reports NEW, the full-stack pull was broken, not the stack.
- **Discovery fields are `|`-separated, and tab would be a bug.** Tab is IFS _whitespace_,
  so bash collapses a run of tabs into one delimiter. A container with empty compose
  labels — `fleet-docker-proxy` has none on both hosts — therefore shifts every field
  left, and `svc` comes out holding the image name `tecnativa/docker-socket-proxy`. That
  bogus name is what aborted the pull above. The `--filter label=com.docker.compose.service`
  drops such containers at the source; the `|` separator keeps the survivors aligned even
  if a label is empty. Do not "tidy" either back to tabs.
- **Meleys hosts two compose projects, not one.** `westeroz` is the media stack;
  `stripe-bridge`, `fleet-monitor` and `fleet-collector` live in `/volume1/docker/stripe-bridge`,
  are built from this repo rather than pulled, and belong to `deploy-nas`. Their project is in
  `OTHER_PROJECTS`, matched on the compose project label. It was not always, and the loop's
  last-wins `workdir` assignment then pointed the pull at the wrong directory. The script now `die`s if the selected services span two
  project dirs rather than guessing.
- **`sudo` needs the literal path `/usr/local/bin/docker`.** Docker is not on the
  non-interactive `PATH`, so a plain `ssh host docker ps` returns `command not found`,
  and the socket is `root:root` so every call needs sudo.
- **The two hosts do not share a sudo setup.** Meleys has a NOPASSWD rule for that exact
  docker path; **Vermithor does not** and needs a password, read from the login keychain
  (service `synology-nas`, account = hostname) where the `nas` helper stores it. Run
  `nas setpw vermithor` once if it is missing. The passwords are per-box, not shared.
- **macOS ships bash 3.2.** The script avoids associative arrays and `mapfile` for that
  reason. Do not "modernize" it unless you also change the shebang.
- **Recreate only what changed.** `compose up -d` with no service list would restart the
  stateful containers too, and bounce services whose image never moved.
- **A 302 or a 401 is healthy.** Sonarr redirects to its login, some apps 401 unauth'd.
  Only a connection failure or a 5xx means broken.
- **Rollback is best-effort for an app that already migrated its DB.** Sonarr and Radarr
  run schema migrations on first boot of a new major; re-tagging the old image gets the
  old binary back, but it may refuse a migrated `*.db`. If a rollback container also
  fails to start, stop it and put back the database from
  `<project>/backups-pre-update/<service>`; the image alone is not enough.
- **Leaving the beta channel needs the old database too.** Switching a tag back to
  `:latest` hands an older app a newer schema, so restore a copy taken before the move.
- **Superseded images are the rollback path only until the health check passes.** The
  cleanup therefore runs after verification, and never on a host where a service failed,
  so a bad update keeps its old image for the rollback and for inspection.
- **The cleanup removes only what can never run again.** Untagged images no container
  uses (a re-pull leaves the old `:latest` untagged, so nothing can start it by name;
  `deploy-nas` captures its own rollback image inside its run, so it loses nothing), and
  stopped containers of the media project whose service is gone from the compose file, or
  that were one-off `compose run`s. Never widen it to `docker system prune` or
  `container prune`: raven's idle blue/green slot is a stopped container by design, and
  `container prune` would delete it.
- **The first cleanup is the big one.** The 2026-12-15 run, the first with cleanup on,
  reclaimed about 44 GB across the three hosts.
- **SABnzbd survives a recreate mid-download.** Queue and incomplete data live in the
  bind-mounted config and downloads dirs, and it resumes. It is still worth checking the
  queue is moving afterwards if a large download was in flight.

## Reporting Back

Summarize per service: what moved (old image age → new), the version now running, and
the health-check result. Call out explicitly anything that was **skipped** (stateful) or
**rolled back**, and the space the cleanup reclaimed (or that it was skipped, and why).

If the user asked about only one host, do not silently update the other.

## Red Flags

- Reporting "already current" for an entire stack without having seen a `… Pulled` line
  per service in the pull step → the pull did not run. Do not report it as up to date.
- About to pass `--include-stateful` with no snapshot taken → STOP, run `nas-state-backup`.
- Reaching for this skill to ship `stripe-bridge` → wrong skill, use `deploy-nas`.
- A service fails its health check and the instinct is to rerun with `--no-rollback` to
  "get past it" → find out why first; read the container logs.
- Running `--keep-images`, or skipping cleanup, to "be safe" on a healthy host → nothing it
  removes can run again; only a host with a failed service needs its old images.
- Reaching for `docker system prune` or `container prune` → deletes raven's idle slot.
- Hardcoding `/volume1/docker/westeroz` into anything new → discover it from the labels.
