#!/usr/bin/env bash
# Update the *arr media stack containers on the Synology docker hosts to their
# latest images: pull, recreate only what actually changed, prove each service
# answers again, and roll a service back to its previous image if it does not.
# Sonarr, Radarr and Lidarr follow the beta channel (BETA_SERVICES below).
#
# Deliberately excluded from the default service set (live state, or not ours):
#   wizarr        - live member DB + healed library-name cache; snapshot first
#                   (nas-state-backup) and prefer the wizarr-upgrade skill
#   tautulli      - live history DB; snapshot first (nas-state-backup)
#   stripe-bridge - built from this repo, not pulled; owned by the deploy-nas skill
#
# Targets /bin/bash 3.2 (what macOS ships): no associative arrays, no mapfile.
set -euo pipefail

DOCKER_BIN="/usr/local/bin/docker"   # not on the non-interactive PATH; sudoers matches this literal
# How snippets invoke docker on the current host. On a NOPASSWD host the rule
# covers only the docker path, not bash, so the remote shell stays unprivileged
# and sudo wraps each docker call; set per host right after probe_host.
DOCKER="$DOCKER_BIN"
SSH="ssh -o BatchMode=yes -o ConnectTimeout=10"
KEYCHAIN_SERVICE="${WZ_NAS_KEYCHAIN:-synology-nas}"
REPO="${WZ_REPO:-$(cd "$(dirname "$0")/../../../.." && pwd)}"

# Only these three boxes run docker. Each keeps its media stack in one compose
# project, discovered at runtime from container labels rather than hardcoded.
ALL_HOSTS="meleys vermithor vhagar"
STATEFUL="wizarr tautulli"
# Compose projects that share a host with the media stack but are not it, matched
# on the project label so a container added to one needs no edit here.
# stripe-bridge (bridge, fleet monitor and collector, on Meleys) is built from this
# repo, so compose pull has nothing to fetch and deploy-nas owns it; raven (Meleys
# and Vhagar) is a separate app; arr-runner (Vermithor) is a GitHub Actions runner.
# Any one left in trips the one-project check.
OTHER_PROJECTS="stripe-bridge raven arr-runner"
# Services that follow the beta channel, whose LinuxServer tag is `develop`. A
# compose file still naming another tag for one of these is moved over on the next
# run. Their database is copied aside before each recreate, because a beta can
# migrate it to a schema the previous image refuses to open.
BETA_SERVICES="sonarr radarr lidarr"
BETA_TAG="develop"
SNAPSHOT_DIR="backups-pre-update"

# A service is "up" if it answers at all — some *arr UIs 200, some redirect to a
# login, some 401. Only a connection failure or a 5xx means broken.
OK_CODES="200 201 204 301 302 303 307 308 400 401 403"

CHECK_ONLY=0; INCLUDE_STATEFUL=0; PRUNE=1; ROLLBACK=1; READY_TIMEOUT=120
HOSTS=""; ONLY_SERVICES=""

usage() {
  cat <<'EOF'
usage: update-arr-stack.sh <host|all> [flags]

  host            meleys | vermithor | vhagar | all

  --check                 Pull images and report what is newer; do not recreate
  --services "a b"        Update only these compose services
  --include-stateful      Also update wizarr and tautulli (snapshot them first)
  --keep-images           Skip the cleanup that runs once a host verifies healthy
  --no-rollback           Leave a failing service on the new image
  --timeout <seconds>     Readiness wait per service (default 120)
EOF
}

say()  { printf '%s\n' "$*"; }
step() { printf '\n▸ %s\n' "$*"; }
die()  { printf '\n✗ %s\n' "$*" >&2; exit 1; }

# Returns 0 when the first argument appears in the remaining ones.
in_list() {
  needle="$1"; shift
  for item in "$@"; do [ "$item" = "$needle" ] && return 0; done
  return 1
}

# Maps a host alias to its ssh target. scripts/nas-host.sh builds it from the
# repo's .env (FM_SSH_USER plus the host's slot in FM_HOST_IPS), and
# WZ_MELEYS_SSH, WZ_VERMITHOR_SSH or WZ_VHAGAR_SSH override it for one host.
ssh_target() {
  case "$1" in
    meleys|vermithor|vhagar) "$REPO/scripts/nas-host.sh" "$1" ;;
    *) die "unknown host: $1 (docker runs only on meleys, vermithor, and vhagar)" ;;
  esac
}

while [ $# -gt 0 ]; do
  case "$1" in
    meleys|vermithor|vhagar) HOSTS="$HOSTS $1" ;;
    all)                HOSTS="$ALL_HOSTS" ;;
    --check)            CHECK_ONLY=1 ;;
    --services)         shift; ONLY_SERVICES="${1:-}" ;;
    --include-stateful) INCLUDE_STATEFUL=1 ;;
    --keep-images)      PRUNE=0 ;;
    --prune)            PRUNE=1 ;;  # the default now; kept so older invocations still parse
    --no-rollback)      ROLLBACK=0 ;;
    --timeout)          shift; READY_TIMEOUT="${1:-120}" ;;
    -h|--help)          usage; exit 0 ;;
    *)                  usage >&2; die "unknown argument: $1" ;;
  esac
  shift
done

[ -n "${HOSTS// /}" ] || { usage >&2; die "no host given"; }

# ─── remote execution ─────────────────────────────────────────────────────────
HOST_NOPASSWD=0
HOST_PW=""

# Reads the current host's sudo password from the login keychain, where the
# `nas` helper stores it. Each NAS has its own password; they are not shared.
host_password() {
  host="$1"
  if [ -z "$HOST_PW" ]; then
    var="WZ_NAS_PASSWORD_${host}"
    pw="$(eval "printf '%s' \"\${$var:-}\"")"
    [ -n "$pw" ] || pw="$(security find-generic-password -s "$KEYCHAIN_SERVICE" -a "$host" -w 2>/dev/null || true)"
    [ -n "$pw" ] || pw="$(security find-generic-password -s "$KEYCHAIN_SERVICE" -a "$(ssh_target "$host" | cut -d@ -f1)" -w 2>/dev/null || true)"
    [ -n "$pw" ] || die "$host needs a sudo password and none is stored. Run: nas setpw $host  (or set WZ_NAS_PASSWORD_${host})"
    HOST_PW="$pw"
  fi
  printf '%s' "$HOST_PW"
}

# Runs a shell snippet on a host. The snippet is base64-encoded in transit so
# quoting, newlines, and Go template braces survive the trip. On a NOPASSWD
# host the shell runs as the login user and $DOCKER carries the sudo; on a
# password host the whole snippet runs under sudo -S instead.
run_remote() {
  host="$1"; snippet="$2"
  b64="$(printf '%s' "$snippet" | base64 | tr -d '\n')"
  if [ "$HOST_NOPASSWD" = 1 ]; then
    $SSH "$(ssh_target "$host")" "echo $b64 | base64 -d | bash"
  else
    # sudo -S eats one line of stdin for the password; bash reads the script
    # from the temp file, so the two do not fight over the same stream.
    host_password "$host" | $SSH "$(ssh_target "$host")" \
      "f=\$(mktemp); echo $b64 | base64 -d >\$f; sudo -S -p '' bash \$f; rc=\$?; rm -f \$f; exit \$rc"
  fi
}

docker_on() { host="$1"; shift; run_remote "$host" "$DOCKER $*"; }

probe_host() {
  host="$1"
  $SSH "$(ssh_target "$host")" true 2>/dev/null \
    || die "cannot reach $host ($(ssh_target "$host")) over SSH. Is the NAS up, are you on the LAN?"
  HOST_PW=""
  if $SSH "$(ssh_target "$host")" "sudo -n $DOCKER_BIN ps -q >/dev/null 2>&1"; then
    HOST_NOPASSWD=1
    DOCKER="sudo -n $DOCKER_BIN"
  else
    HOST_NOPASSWD=0
    DOCKER="$DOCKER_BIN"
    host_password "$host" >/dev/null   # fail fast, before anything is pulled
  fi
}

SUMMARY=""
EXIT_CODE=0

note() { SUMMARY="${SUMMARY}$*
"; }

# ─── beta channel ─────────────────────────────────────────────────────────────
# Prints the image the compose file names for each given service, one per line in
# the order given, NONE for a service without one. Read from the normalised config
# rather than the containers: a container keeps the tag it was created from, which
# is the old one right after a channel move.
compose_images() {
  host="$1"; workdir="$2"; shift 2
  run_remote "$host" "cd '$workdir' && $DOCKER compose config | awk -v wanted='$*' '
    /^[^ ]/ { section = \$1 }
    section != \"services:\" { next }
    /^  [^ ]/ { svc = \$1; sub(/:\$/, \"\", svc) }
    /^    image:/ { image[svc] = \$2 }
    END {
      n = split(wanted, names, \" \")
      for (i = 1; i <= n; i++) print (names[i] in image ? image[names[i]] : \"NONE\")
    }'"
}

# Points the given beta services at the beta tag in the compose file, after
# copying the file to $backup. A LinuxServer image is named after its service, so
# one expression covers them all. Puts the file back if compose does not then
# agree that every one of them moved.
move_to_beta() {
  host="$1"; workdir="$2"; file="$3"; backup="$4"; shift 4
  if run_remote "$host" "cp -p '$file' '$backup' && sed -E 's#^( *image: *[^ ]*/($(printf '%s' "$*" | tr ' ' '|'))):[^ ]+#\\1:$BETA_TAG#' '$backup' > '$file'" \
    && moved="$(compose_images "$host" "$workdir" "$@")" \
    && ! grep -qv ":$BETA_TAG\$" <<<"$moved"; then
    return 0
  fi
  restore_compose "$host" "$file" "$backup"
  return 1
}

restore_compose() { run_remote "$1" "cp -p '$3' '$2'"; }

# Stops each given service and copies its database and config.xml to
# <project>/backups-pre-update/<service>, replacing the copy from the run before.
# Leaves them stopped for the recreate; if any copy fails, starts them all again.
copy_databases() {
  host="$1"; workdir="$2"; shift 2
  run_remote "$host" "
    cd '$workdir' || exit 1
    copy_one() {
      cfg=\$($DOCKER inspect -f '{{range .Mounts}}{{if eq .Destination \"/config\"}}{{.Source}}{{end}}{{end}}' \$($DOCKER compose ps -aq \$1))
      dest=$SNAPSHOT_DIR/\$1
      [ -f \"\$cfg/\$1.db\" ] || { echo \"no \$1.db in \$cfg\"; return 1; }
      rm -rf \$dest.new && mkdir -p \$dest.new || return 1
      $DOCKER compose stop -t 60 \$1 >/dev/null 2>&1 || return 1
      cp -p \"\$cfg/config.xml\" \"\$cfg/\$1.db\"* \$dest.new/ || return 1
      rm -rf \$dest && mv \$dest.new \$dest && echo \"\$1: \$(du -sh \$dest | cut -f1) copied to $workdir/\$dest\"
    }
    for svc in $*; do
      copy_one \$svc || { $DOCKER compose start $*; exit 1; }
    done"
}

# ─── cleanup ──────────────────────────────────────────────────────────────────
# What can never run again, and nothing else. Untagged images no container uses:
# a re-pull leaves the superseded :latest untagged, and nothing can start it by
# name, which is also why deploy-nas (whose rollback image is captured inside
# its own run) loses nothing here. And stopped containers of the media project
# that compose will never start again: a service gone from the compose file, or
# a finished one-off `compose run`. Stopped containers of other projects stay,
# because raven's idle blue/green slot is stopped by design and starts again.
cleanup_host() {
  host="$1"; project="$2"; workdir="$3"
  step "Cleaning up what will never run again"

  defined="$(run_remote "$host" "cd '$workdir' && $DOCKER compose config --services" 2>/dev/null)" \
    || { say "  · could not read the compose file; containers left as they are"; defined=""; }
  stale=""
  if [ -n "$defined" ]; then
    stopped="$(docker_on "$host" "ps -a --filter 'label=com.docker.compose.project=$project' --filter status=exited --filter status=created --filter status=dead --format '{{.Names}}|{{.Label \"com.docker.compose.service\"}}|{{.Label \"com.docker.compose.oneoff\"}}'")"
    while IFS='|' read -r name svc oneoff; do
      [ -n "${name:-}" ] || continue
      # shellcheck disable=SC2086
      if [ "${oneoff:-}" = "True" ] || ! in_list "${svc:-}" $defined; then
        stale="$stale $name"
      fi
    done <<<"$stopped"
  fi
  if [ -n "$stale" ]; then
    say "  · removing stopped containers:$stale"
    docker_on "$host" "rm$stale" 2>&1 | sed 's/^/    /' || true
  else
    say "  · no stopped containers to remove"
  fi

  pruned="$(docker_on "$host" "image prune -f" 2>&1 || true)"
  reclaimed="$(printf '%s\n' "$pruned" | sed -n 's/^Total reclaimed space: //p')"
  say "  · removed unused images, ${reclaimed:-0B} reclaimed"
  containers="$(printf '%s' "$stale" | wc -w | tr -d ' ')"
  note "$host: cleanup removed $containers stopped containers and ${reclaimed:-0B} of images"
}

# ─── per host ─────────────────────────────────────────────────────────────────
update_host() {
  host="$1"

  say "═══════════════════════════════════════════"
  say "arr-stack-update — $host"
  say "═══════════════════════════════════════════"
  [ "$CHECK_ONLY" = 1 ] && say "mode:  CHECK (pull only, containers untouched)"

  step "Preflight"
  probe_host "$host"
  say "  · reachable; docker sudo $([ "$HOST_NOPASSWD" = 1 ] && echo 'passwordless' || echo 'via stored password')"

  # ─── discover the stack from container labels ───────────────────────────────
  step "Discovering the compose stack"
  # Fields are '|'-separated, not tab: tab is IFS whitespace, so bash collapses a
  # run of them and every field after an empty label shifts left. A container with
  # no compose labels then yields svc="<image name>", which compose rejects with
  # "no such service" and the whole pull aborts having fetched nothing. The label
  # filter drops those containers at the source; '|' keeps the rest aligned anyway.
  inventory="$(docker_on "$host" "ps -a --filter 'label=com.docker.compose.service' --format '{{.Names}}|{{.Label \"com.docker.compose.service\"}}|{{.Label \"com.docker.compose.project\"}}|{{.Label \"com.docker.compose.project.working_dir\"}}|{{.Label \"com.docker.compose.project.config_files\"}}|{{.Ports}}'")"

  names=(); services=(); ports=(); workdir=""; compose_file=""; media_project=""; host_failed=0
  while IFS='|' read -r name svc project dir file portspec; do
    [ -n "${svc:-}" ] && [ -n "${dir:-}" ] || continue
    if in_list "${project:-}" $OTHER_PROJECTS; then
      say "  · skipping $svc (in the $project project, not the media stack)"
      continue
    fi
    if [ -n "$ONLY_SERVICES" ]; then
      in_list "$svc" $ONLY_SERVICES || continue
    elif [ "$INCLUDE_STATEFUL" = 0 ] && in_list "$svc" $STATEFUL; then
      say "  · skipping $svc (live state — use --include-stateful, and snapshot it first)"
      continue
    fi
    # One compose project per run. Meleys really does host two, so a stray service
    # from the other one would silently send the pull to the wrong directory.
    if [ -n "$workdir" ] && [ "$dir" != "$workdir" ]; then
      die "$host: selected services span two compose projects ($workdir and $dir). Narrow with --services, or add the other project to OTHER_PROJECTS."
    fi
    workdir="$dir"
    compose_file="$file"
    media_project="$project"
    port="$(printf '%s' "${portspec:-}" | sed -n 's/.*0\.0\.0\.0:\([0-9]*\)->.*/\1/p' | head -1)"
    names[${#names[@]}]="$name"
    services[${#services[@]}]="$svc"
    ports[${#ports[@]}]="${port:-}"
  done <<<"$inventory"

  if [ ${#names[@]} -eq 0 ]; then
    say "  · nothing to update on $host"
    note "$host: no matching services"
    return 0
  fi
  say "  · project dir: $workdir"
  say "  · services: ${services[*]}"

  # ─── which image each service should run ────────────────────────────────────
  images=(); off_beta=""; compose_backup=""
  refs="$(compose_images "$host" "$workdir" "${services[@]}")"
  while IFS= read -r ref; do
    s="${services[${#images[@]}]}"
    [ "$ref" != "NONE" ] || die "$host: $s has no image in $compose_file"
    if in_list "$s" $BETA_SERVICES && [ "${ref##*:}" != "$BETA_TAG" ]; then
      off_beta="$off_beta $s"
      [ "$CHECK_ONLY" = 1 ] || ref="${ref%:*}:$BETA_TAG"
    fi
    images[${#images[@]}]="$ref"
  done <<<"$refs"

  if [ -n "$off_beta" ] && [ "$CHECK_ONLY" = 1 ]; then
    say "  · not on the beta channel yet, a real run moves them to :$BETA_TAG:$off_beta"
    note "$host: not on the beta channel yet:$off_beta"
  elif [ -n "$off_beta" ]; then
    compose_backup="$compose_file.bak-$(date +%Y%m%d-%H%M%S)"
    move_to_beta "$host" "$workdir" "$compose_file" "$compose_backup" $off_beta \
      || die "$host: could not move$off_beta to :$BETA_TAG in $compose_file. Nothing was pulled or recreated; the original is $compose_backup"
    say "  · moved to :$BETA_TAG:$off_beta (previous compose file: $compose_backup)"
    note "$host: moved to the beta channel:$off_beta"
  fi

  # ─── record the rollback point ──────────────────────────────────────────────
  # One line per container, NONE on failure, so the output stays index-aligned
  # with the arrays above even when a container is missing.
  old_ids=()
  before="$(run_remote "$host" "for c in ${names[*]}; do $DOCKER inspect -f '{{.Image}}' \$c 2>/dev/null || echo NONE; done")"
  while IFS= read -r id; do old_ids[${#old_ids[@]}]="$id"; done <<<"$before"

  # ─── pull ───────────────────────────────────────────────────────────────────
  step "Pulling latest images"
  # Never swallow this. A pull that aborts leaves every image ID unmoved, which
  # the comparison below cannot tell apart from a genuinely up-to-date stack — so
  # a silent failure gets reported as "already current" and nothing ever updates.
  if ! pull_log="$(run_remote "$host" "cd '$workdir' && $DOCKER compose pull ${services[*]}" 2>&1)"; then
    printf '%s\n' "$pull_log" | sed 's/^/  /'
    [ -z "$compose_backup" ] || restore_compose "$host" "$compose_file" "$compose_backup"
    die "$host: compose pull failed, so nothing was fetched. Do NOT read the comparison below as 'up to date' — fix the above and rerun."
  fi
  printf '%s\n' "$pull_log" | grep -Ei 'pulled|error|denied|not found' | sed 's/^/  /' || true

  # ─── which tags actually moved ──────────────────────────────────────────────
  changed=""
  after="$(run_remote "$host" "for r in ${images[*]}; do $DOCKER image inspect -f '{{.Id}}' \$r 2>/dev/null || echo NONE; done")"
  i=0
  while IFS= read -r new_id; do
    if [ "$new_id" != "NONE" ] && [ "$new_id" != "${old_ids[$i]:-}" ]; then
      changed="$changed ${services[$i]}"
    fi
    i=$((i + 1))
  done <<<"$after"
  changed="${changed# }"

  step "Comparing"
  i=0
  while [ "$i" -lt ${#services[@]} ]; do
    if in_list "${services[$i]}" $changed; then
      say "  · ${services[$i]}: NEW image available"
    else
      say "  · ${services[$i]}: already current"
    fi
    i=$((i + 1))
  done

  if [ -z "$changed" ]; then
    say ""
    say "✓ $host: every service is already on the latest image. Nothing recreated."
    note "$host: already current (${#services[@]} services)"
    if [ "$PRUNE" = 1 ] && [ "$CHECK_ONLY" = 0 ]; then
      cleanup_host "$host" "$media_project" "$workdir"
    fi
    return 0
  fi

  if [ "$CHECK_ONLY" = 1 ]; then
    say ""
    say "✓ $host: newer images pulled for — $changed"
    say "  Containers were NOT recreated (--check)."
    note "$host: updates available — $changed (checked only)"
    return 0
  fi

  # ─── recreate ───────────────────────────────────────────────────────────────
  beta_changed=""
  for s in $changed; do
    if in_list "$s" $BETA_SERVICES; then beta_changed="$beta_changed $s"; fi
  done
  if [ -n "$beta_changed" ]; then
    step "Copying databases aside:$beta_changed"
    copy_databases "$host" "$workdir" $beta_changed 2>&1 | sed 's/^/  · /' \
      || die "$host: a database could not be copied, so nothing was recreated and the apps were started again."
    note "$host: pre-update databases in $workdir/$SNAPSHOT_DIR:$beta_changed"
  fi

  step "Recreating: $changed"
  run_remote "$host" "cd '$workdir' && $DOCKER compose up -d $changed" 2>&1 | sed 's/^/  /' \
    || die "$host: compose up failed. Containers may be partly recreated — inspect before rerunning."

  # ─── verify, and roll back only what failed ─────────────────────────────────
  step "Verifying"
  i=0
  while [ "$i" -lt ${#names[@]} ]; do
    if ! in_list "${services[$i]}" $changed; then i=$((i + 1)); continue; fi
    n="${names[$i]}"; s="${services[$i]}"; p="${ports[$i]}"; ok=0; code=""

    state="$(docker_on "$host" "inspect -f '{{.State.Status}}' $n 2>/dev/null || echo missing" | tr -d '[:space:]')"
    if [ "$state" != "running" ]; then
      say "  · $s: container state $state ✗"
    elif [ -z "$p" ]; then
      say "  · $s: running (no published port to probe)"
      ok=1
    else
      waited=0
      while [ "$waited" -lt "$READY_TIMEOUT" ]; do
        code="$($SSH "$(ssh_target "$host")" "curl -s -o /dev/null -m 5 -w '%{http_code}' http://localhost:$p/ || true" | tr -d '[:space:]')"
        in_list "${code:-000}" $OK_CODES && { ok=1; break; }
        sleep 5; waited=$((waited + 5))
      done
      if [ "$ok" = 1 ]; then
        say "  · $s: running, :$p -> HTTP $code ✓"
      else
        say "  · $s: running, :$p -> ${code:-no response} after ${waited}s ✗"
      fi
    fi

    if [ "$ok" = 1 ]; then
      version="$(run_remote "$host" "$DOCKER logs --tail 400 $n 2>&1 | grep -oE 'Version [0-9][0-9.]*' | tail -1" | tr -d '\r' || true)"
      say "    ${version:-version not reported in logs}"
      note "$host/$s: updated${version:+ ($version)}"
    else
      EXIT_CODE=1; host_failed=1
      old="${old_ids[$i]:-NONE}"
      if [ "$ROLLBACK" != 1 ] || [ "$old" = "NONE" ]; then
        say "    ✗ not rolled back. Logs: ssh $(ssh_target "$host") 'sudo $DOCKER_BIN logs --tail 80 $n'"
        note "$host/$s: FAILED, left on the new image"
      else
        say "    rolling back to ${old#sha256:}"
        run_remote "$host" "cd '$workdir' && $DOCKER tag $old '${images[$i]}' && $DOCKER compose up -d --force-recreate $s" 2>&1 | sed 's/^/      /' \
          || die "$host: ROLLBACK FAILED for $s — intervene manually."
        note "$host/$s: FAILED health check, ROLLED BACK"
      fi
    fi
    i=$((i + 1))
  done

  # Only once every recreated service answered: until then the superseded images
  # are the rollback path, and a failure is worth inspecting with them in place.
  if [ "$host_failed" = 1 ]; then
    say ""
    say "  A service failed on $host, so nothing was cleaned up; the old images stay for inspection."
  elif [ "$PRUNE" = 1 ]; then
    cleanup_host "$host" "$media_project" "$workdir"
  else
    say ""
    say "  Superseded images kept (--keep-images)."
  fi

  say ""
  say "✓ $host complete."
}

for h in $HOSTS; do
  update_host "$h"
  say ""
done

say "═══ summary ═══"
printf '%s' "${SUMMARY:-nothing to report
}"
if [ "$EXIT_CODE" != 0 ]; then
  say ""
  say "✗ One or more services failed verification — see above."
fi
exit "$EXIT_CODE"
