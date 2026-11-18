#!/usr/bin/env bash
# Zero-downtime deploy of s5-api (16 Nov 2026).
#
#   s5-api-deploy.sh               build the image from the source, then hand over
#   s5-api-deploy.sh --no-build    hand over to the image already built
#   s5-api-deploy.sh --image REF   hand over to an earlier image (a rollback),
#                                  e.g. s5_staging-s5-api:before-20261116-1530
#   s5-api-deploy.sh --check       run the safety checks only
#
# How (see s5-api src/runtime/leadership.js and /opt/s5/staging/door):
#   1. a second API copy starts beside the running one ("stand-in"); it gets
#      the database ready and warms its caches one at a time while the disk
#      is quiet, but takes no requests and runs no background work;
#   2. the running copy is told to stop: it stops its background work, saves
#      its caches, lets go of the lead, waits until the stand-in has taken it,
#      then finishes the requests it has and exits;
#   3. the stand-in takes the lead, starts accepting connections and starts
#      the background work. The front door (s5-api-door, 127.0.0.1:8181)
#      passes every new connection to whichever copy accepts, so nginx and the
#      browsers never see a gap.
# If the stand-in fails before it takes over, it is removed and nothing has
# changed. If it fails after, the previous copy is started again and takes
# back over the same way.
#
# The safety checks are the restart rules (user, 4 Nov 2026): no night-review
# pass running or due, a quiet disk, not 06:45-07:15 or 18:30-19:30, the API
# not started in the last 60 min, no backup running. Override, only when the
# user explicitly approves deploying now: S5_RESTART_APPROVED=1.
set -euo pipefail
export TZ=Asia/Kuala_Lumpur

SOURCE=/opt/s5/source/s5_main_server
PROJECT=${S5_DEPLOY_PROJECT:-s5_staging}
SERVICE=${S5_DEPLOY_SERVICE:-s5-api}
read -r -a COMPOSE_FILES <<< "${S5_DEPLOY_COMPOSE_FILES:-$SOURCE/docker-compose.yml /opt/s5/staging/docker-compose.staging.yml}"
COMPOSE=(docker compose -p "$PROJECT")
for f in "${COMPOSE_FILES[@]}"; do COMPOSE+=(-f "$f"); done
IMAGE=${S5_DEPLOY_IMAGE:-s5_staging-s5-api}
DB_CONTAINER=${S5_DEPLOY_DB_CONTAINER:-s5_staging-postgres-1}
DOOR_URL=${S5_DEPLOY_DOOR_URL:-http://127.0.0.1:8181/api/health}
# The throwaway rehearsal (scratchpad zdtest): its own project, no live checks.
REHEARSAL=${S5_DEPLOY_REHEARSAL:-0}
WARM_LIMIT_S=900       # stand-in must be warm within 15 min
TAKEOVER_LIMIT_S=120   # and take over within 2 min of the stop

log() { echo "[$(date +%H:%M:%S)] $*"; }
die() { log "STOPPED: $*"; exit 1; }

api_copies() {
  docker ps --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=$SERVICE" --format '{{.Names}}' | sort
}
psql_at() { docker exec "$DB_CONTAINER" psql -U postgres -d s5db -Atc "$1"; }

mode=build
ref=""
while [ $# -gt 0 ]; do
  case "$1" in
    --no-build) mode=nobuild ;;
    --image) mode=image; ref="${2:?--image needs an image}"; shift ;;
    --check) mode=check ;;
    *) die "unknown option $1" ;;
  esac
  shift
done

# --- the safety checks ------------------------------------------------------
checks() {
  local problems=() now hm started started_s age util load cpus running pass_since
  now=$(date +%s)
  hm=$((10#$(date +%H%M)))
  mapfile -t copies < <(api_copies)
  [ "${#copies[@]}" -eq 1 ] || problems+=("expected one running API copy, found ${#copies[@]}: ${copies[*]:-none}")
  if [ "${#copies[@]}" -ge 1 ] && [ "$REHEARSAL" != 1 ]; then
    started=$(docker inspect -f '{{.State.StartedAt}}' "${copies[0]}")
    started_s=$(date -d "$started" +%s)
    age=$(( (now - started_s) / 60 ))
    [ "$age" -ge 60 ] || problems+=("the API started ${age} min ago; not before $(date -d "@$((started_s + 3600))" +%H:%M)")
  fi
  local lead
  lead=$(psql_at "select count(*) from pg_stat_activity where application_name = 's5-api-lead'" 2>/dev/null || echo "?")
  [ "$lead" = "1" ] || problems+=("the running copy does not hold the lead lock (found ${lead}); is it older than the handover code?")
  local t0 t1
  t0=$(awk '$3=="sda"{print $13}' /proc/diskstats); sleep 3; t1=$(awk '$3=="sda"{print $13}' /proc/diskstats)
  util=$(( (t1 - t0) / 30 ))
  [ "$util" -le 50 ] || problems+=("the disk is ${util}% busy (over 50%)")
  load=$(cut -d' ' -f1 /proc/loadavg); cpus=$(nproc)
  awk -v l="$load" -v c="$cpus" 'BEGIN{exit !(l > 2*c)}' && problems+=("the load average is ${load} (over $((2 * cpus)))")
  running=$(psql_at "select count(*) from pg_stat_activity where state <> 'idle' and query ilike '%WITH switch_on AS%' and pid <> pg_backend_pid()" 2>/dev/null || echo "?")
  [ "$running" = "0" ] || problems+=("a night-review pass is running (or the check failed: ${running})")
  pass_since=""
  if [ "$hm" -ge 705 ] && [ "$hm" -lt 815 ]; then pass_since="$(date +%Y-%m-%d)T07:05:00+08:00"; fi
  if [ "$hm" -ge 920 ] && [ "$hm" -lt 1030 ]; then pass_since="$(date +%Y-%m-%d)T09:20:00+08:00"; fi
  if [ -n "$pass_since" ] && [ "${#copies[@]}" -ge 1 ] && [ "$REHEARSAL" != 1 ]; then
    docker logs --since "$pass_since" "${copies[0]}" 2>&1 | grep -q 'night-daily\].*pass generated' ||
      problems+=("the night-review pass due at ${pass_since:11:5} has not logged \"pass generated\" yet")
  fi
  if [ "$REHEARSAL" != 1 ]; then
    if [ "$hm" -ge 645 ] && [ "$hm" -lt 715 ]; then problems+=("it is the morning switch-off (06:45-07:15)"); fi
    if [ "$hm" -ge 1830 ] && [ "$hm" -lt 1930 ]; then problems+=("it is the evening switch-on (18:30-19:30)"); fi
    pgrep -f '/opt/s5/backups/bin/s5-backup.sh' >/dev/null && problems+=("the nightly backup is running")
  fi
  if [ "${#problems[@]}" -gt 0 ]; then
    printf '  - %s\n' "${problems[@]}"
    return 1
  fi
  log "checks passed (disk ${util}%, load ${load}, API up ${age:-?} min)"
}

log "s5-api zero-downtime deploy ($mode)"
if ! checks; then
  if [ "$mode" = check ]; then exit 1; fi
  if [ "${S5_RESTART_APPROVED:-}" = 1 ]; then
    log "checks failed but S5_RESTART_APPROVED=1: going on (the user approved deploying now)"
  else
    die "not safe now (see above). Only with the user's explicit OK: S5_RESTART_APPROVED=1"
  fi
fi
[ "$mode" = check ] && exit 0

old=$(api_copies | head -1)
old_image=$(docker inspect -f '{{.Image}}' "$old")
keep_tag="before-$(date +%Y%m%d-%H%M)"
docker tag "$old_image" "$IMAGE:$keep_tag"
log "running copy: $old (image ${old_image:7:12}, kept as $IMAGE:$keep_tag for a rollback)"

# --- 1. the image ------------------------------------------------------------
case "$mode" in
  build)
    log "building the image"
    (cd "$SOURCE" && "${COMPOSE[@]}" build "$SERVICE") || die "the build failed; nothing changed"
    ;;
  image)
    docker image inspect "$ref" >/dev/null || die "no image $ref"
    docker tag "$ref" "$IMAGE:latest"
    log "handing over to $ref"
    ;;
esac
new_image=$(docker image inspect -f '{{.Id}}' "$IMAGE:latest")
[ "$new_image" != "$old_image" ] || log "note: the new image is the same as the running one"

# --- 2. the stand-in ---------------------------------------------------------
log "starting a stand-in copy beside $old"
("${COMPOSE[@]}" up -d --no-deps --no-build --no-recreate --scale "$SERVICE=2" "$SERVICE") ||
  die "could not start a stand-in; nothing changed"
new=$(api_copies | grep -vx "$old" | head -1)
[ -n "$new" ] || die "the stand-in did not appear"
log "stand-in: $new; warming up (at most $((WARM_LIMIT_S / 60)) min)"

remove_new() { docker rm -f "$new" >/dev/null 2>&1 || true; }
deadline=$(( $(date +%s) + WARM_LIMIT_S ))
until docker logs "$new" 2>&1 | grep -q '\[lead\] warm; waiting'; do
  if [ "$(docker inspect -f '{{.State.Running}}' "$new" 2>/dev/null)" != true ]; then
    docker logs --tail 30 "$new" 2>&1 | sed 's/^/    /'
    remove_new
    die "the stand-in stopped while warming up; removed it, $old still serving"
  fi
  if docker logs "$new" 2>&1 | grep -q '\[lead\] this copy holds the lead'; then
    remove_new
    die "the stand-in took the lead at start ($old did not hold it); removed it"
  fi
  [ "$(date +%s)" -lt "$deadline" ] || { remove_new; die "the stand-in was not warm within $((WARM_LIMIT_S / 60)) min; removed it"; }
  sleep 5
done
docker logs "$new" 2>&1 | grep '\[stand-in\] warm in' | tail -1 | sed 's/^/    /'

# A night pass must not have started meanwhile (it would be cut off).
running=$(psql_at "select count(*) from pg_stat_activity where state <> 'idle' and query ilike '%WITH switch_on AS%' and pid <> pg_backend_pid()" || echo "?")
[ "$running" = 0 ] || { remove_new; die "a night-review pass started meanwhile; removed the stand-in, try again after it"; }

# --- 3. the handover -----------------------------------------------------------
log "telling $old to stop; $new takes over"
stop_started=$(date +%s)
docker stop -t 90 "$old" >/dev/null &
stopper=$!
deadline=$(( stop_started + TAKEOVER_LIMIT_S ))
until docker logs "$new" 2>&1 | grep -q '\[lead\] took over'; do
  if [ "$(date +%s)" -ge "$deadline" ] || [ "$(docker inspect -f '{{.State.Running}}' "$new" 2>/dev/null)" != true ]; then
    wait "$stopper" || true
    log "the stand-in did not take over; starting $old again"
    remove_new
    docker start "$old" >/dev/null
    die "handover failed: $old restarted (a cold start). Check its health."
  fi
  sleep 1
done
log "$new took over after $(( $(date +%s) - stop_started )) s"
wait "$stopper" || true
log "$old stopped after $(( $(date +%s) - stop_started )) s"
docker logs "$old" 2>&1 | grep '\[stop\]' | tail -8 | sed 's/^/    /'

# --- 4. check through the front door ---------------------------------------------
health=""
for _ in 1 2 3 4 5 6; do
  health=$(curl -sf -m 10 "$DOOR_URL" || true)
  echo "$health" | grep -q '"role":"lead"' && break
  sleep 5
done
if ! echo "$health" | grep -q '"role":"lead"'; then
  log "health through the door is not right: ${health:-no answer}"
  log "rolling back: $old warms up as a stand-in and takes back over"
  docker start "$old" >/dev/null
  deadline=$(( $(date +%s) + WARM_LIMIT_S ))
  until docker logs --since "$stop_started" "$old" 2>&1 | grep -q '\[lead\] warm; waiting'; do
    [ "$(date +%s)" -lt "$deadline" ] || die "rollback stand-in not warm in time; both copies left running, check by hand"
    sleep 5
  done
  docker stop -t 90 "$new" >/dev/null
  docker rm "$new" >/dev/null
  die "rolled back to $old"
fi
log "health through the door: $(echo "$health" | grep -o '"lead":{[^}]*}')"
docker rm "$old" >/dev/null
log "done: $new is serving (image ${new_image:7:12}); the previous image is $IMAGE:$keep_tag"
