#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
runner="$root/scripts/supervise-tailnet.sh"
session=${PI_DISH_TMUX_SESSION:-pi-dish}
window=${PI_DISH_TMUX_WINDOW:-server}
env_file=${PI_DISH_ENV_FILE:-"$HOME/.config/pi-dish/env"}
legacy_root=${PI_DISH_LEGACY_ROOT:-}
# Always manage the default tmux server. Callers inside another tmux server
# otherwise inherit its socket through TMUX and inspect or mutate the wrong one.
unset TMUX

target="=$session:=$window"

require_tmux() {
  if ! command -v tmux >/dev/null 2>&1; then
    echo "pi-dish-tmux.sh: tmux is required" >&2
    exit 127
  fi
}

managed_window_exists() {
  tmux has-session -t "$target" 2>/dev/null
}

# A running instance is a supervisor plus the node server it keeps alive. Both
# are found by scanning /proc rather than by tmux window: a supervisor started
# against a different tmux socket - or none at all - respawns the server every
# few seconds just the same, and one left behind by `stop` busy-loops on
# EADDRINUSE for as long as the replacement instance lives.
service_pids() {
  local proc_dir cwd
  local -a argv

  for proc_dir in /proc/[0-9]*; do
    argv=()
    mapfile -d '' -t argv 2>/dev/null < "$proc_dir/cmdline" || true
    ((${#argv[@]} >= 2)) || continue
    # A supervisor is identified by the script it runs, which is already
    # root-scoped; its cwd is not load-bearing. Matching argv[1] exactly also
    # keeps the tmux server that launched it (runner at a later argv slot) out.
    if [[ ${argv[1]} == "$runner" ||
          (-n $legacy_root && ${argv[1]} == "$legacy_root/scripts/supervise-tailnet.sh") ]]; then
      printf 'supervisor %s\n' "${proc_dir##*/}"
      continue
    fi
    cwd=$(readlink -- "$proc_dir/cwd" 2>/dev/null) || continue
    [[ $cwd == "$root" || (-n $legacy_root && $cwd == "$legacy_root") ]] || continue
    [[ ${argv[0]##*/} == node ]] || continue
    [[ ${argv[1]} == server.js || ${argv[1]} == "$cwd/server.js" ]] || continue
    printf 'server %s\n' "${proc_dir##*/}"
  done
}

stop_service_processes() {
  local kind pid alive
  local -a supervisors=() servers=() pids=()

  while read -r kind pid; do
    case $kind in
      supervisor) supervisors+=("$pid") ;;
      server) servers+=("$pid") ;;
    esac
  done < <(service_pids)

  # Supervisors first: killing a server while its supervisor lives only buys a
  # restart a few seconds later.
  pids=("${supervisors[@]}" "${servers[@]}")
  ((${#pids[@]})) || return 0

  kill -TERM "${pids[@]}" 2>/dev/null || true
  for _ in {1..50}; do
    alive=0
    for pid in "${pids[@]}"; do
      if kill -0 "$pid" 2>/dev/null; then
        alive=1
        break
      fi
    done
    ((alive)) || return 0
    sleep 0.1
  done
  kill -KILL "${pids[@]}" 2>/dev/null || true
}

stop_service() {
  if managed_window_exists; then
    tmux kill-window -t "$target"
  fi
  stop_service_processes
}

load_endpoint() {
  if [[ -f $env_file ]]; then
    set -a
    # shellcheck disable=SC1090
    source "$env_file"
    set +a
  fi

  PORT=${PORT:-3333}
}

healthy() {
  load_endpoint
  # Probe loopback, not $HOST: the server binds a loopback alias whenever it
  # serves a specific address, so host-local health never depends on the
  # tailnet. A wedged tailscaled is then "unreachable from the fleet", not
  # "pi-dish unhealthy" — the update timer restarts pi-dish on the latter.
  curl --fail --silent --max-time 2 "http://127.0.0.1:$PORT/api/host" >/dev/null
}

wait_until_healthy() {
  for _ in {1..100}; do
    if healthy; then
      printf 'pi-dish is healthy at http://%s:%s in tmux %s:%s\n' \
        "${HOST:-127.0.0.1}" "$PORT" "$session" "$window"
      return 0
    fi
    sleep 0.1
  done

  echo "pi-dish-tmux.sh: server did not become healthy" >&2
  tmux capture-pane -p -t "$target" -S -80 >&2 2>/dev/null || true
  return 1
}

# Start the default tmux server with tmux arguments "$@". A tmux server stays
# in the cgroup of whatever started it, and tmux puts each pane in a scope
# PartOf= that unit. Started from pi-dish.service, stopping the service would
# stop every pane: pi-dish's own and, through the agent server it starts,
# every agent's. A transient user scope keeps the server out of the unit.
# Without a user systemd manager or systemd-run, or with PI_DISH_TMUX_SCOPE=0,
# tmux starts directly as before.
start_tmux_server() {
  if [[ ${PI_DISH_TMUX_SCOPE:-} != 0 && -n ${XDG_RUNTIME_DIR:-} &&
        -S $XDG_RUNTIME_DIR/systemd/private ]] &&
     command -v systemd-run >/dev/null 2>&1; then
    if systemd-run --user --scope --quiet --collect \
        "--unit=pi-dish-tmux-default-$$-$(date +%s).scope" -- tmux "$@"; then
      return 0
    fi
    # A running server means tmux itself ran and failed; otherwise the scope
    # could not be created.
    if tmux list-sessions >/dev/null 2>&1; then
      return 1
    fi
    echo "pi-dish-tmux.sh: no systemd scope; starting tmux unscoped" >&2
  fi
  tmux "$@"
}

# Copy the server's own diagnostics from its pane to the user journal, which
# outlives the pane. The pane also carries agent stderr, and journals get
# forwarded, so only whole lines of the exact shapes logTransition()
# (remote-hosts.ts) and watchEventLoopDelay() (event-loop-delay.ts) print pass,
# without the carriage returns and colours around them. Best effort: never fails
# a start. The filter exits when the pane closes.
attach_diagnostic_journal() {
  local noise='(\x1b\[[0-9;]*m|\r)*' int='[0-9]{1,16}'
  local host="\\[hosts\\] \\{\"event\":\"host_(down|up)\",\"host\":\"[a-z0-9][a-z0-9-]{0,31}\",\"failures\":$int,\"spanMs\":-?$int,\"code\":\"[a-z0-9_]{1,40}\"\\}"
  local loop="\\{\"event\":\"event-loop-delay\",\"ms\":$int\\}"
  # tmux expands % and # sequences, then runs this with sh -c: keep both
  # characters, single quotes and host-specific values out of it.
  local filter="LC_ALL=C sed -unE 's/^$noise($host|$loop)$noise\$/\\2/p' | systemd-cat -t pi-dish-server"
  local skipped=

  # Opening a pipe replaces the pane's current one, and -o would close it.
  if [[ $(tmux display-message -p -t "$target" '#{pane_pipe}' 2>/dev/null) != 0 ]]; then
    skipped='pane is already piped or gone'
  elif ! timeout 2 systemd-cat -t pi-dish-server true >/dev/null 2>&1; then
    skipped='systemd-cat or the journal is unavailable'
  elif ! tmux pipe-pane -t "$target" "$filter" 2>/dev/null; then
    skipped='tmux pipe-pane failed'
  fi
  [[ -z $skipped ]] || echo "pi-dish-tmux.sh: diagnostics not copied to the journal: $skipped" >&2
}

start_service() {
  local bootstrap_session= rc=0

  # Starting the default tmux server sources its plugins. tmux-continuum then
  # restores saved sessions after a short delay and can replace a server pane
  # created immediately here. Keep a disposable session alive while that
  # one-time restore settles, then reconcile the managed window afterward.
  if ! tmux list-sessions >/dev/null 2>&1; then
    bootstrap_session="${session}-bootstrap-$$"
    # The tmux server can outlive the deployment tree that started it.
    (cd / && start_tmux_server new-session -d -s "$bootstrap_session" -n bootstrap 'sleep 30')
    sleep "${PI_DISH_TMUX_STARTUP_DELAY:-2}"
  fi

  if managed_window_exists && healthy; then
    printf 'pi-dish is already healthy at http://%s:%s in tmux %s:%s\n' \
      "${HOST:-127.0.0.1}" "$PORT" "$session" "$window"
  else
    stop_service
    if tmux has-session -t "=$session" 2>/dev/null; then
      tmux new-window -d -t "=$session:" -n "$window" -c "$root" \
        -e "PI_DISH_ENV_FILE=$env_file" "$runner"
    elif [[ -n $bootstrap_session ]] || tmux list-sessions >/dev/null 2>&1; then
      tmux -N new-session -d -s "$session" -n "$window" -c "$root" \
        -e "PI_DISH_ENV_FILE=$env_file" "$runner"
    else
      # The last session disappeared during stop_service; start the replacement
      # server in its own systemd scope and outside the deployment tree.
      (cd / && start_tmux_server new-session -d -s "$session" -n "$window" -c "$root" \
        -e "PI_DISH_ENV_FILE=$env_file" "$runner")
    fi
    attach_diagnostic_journal || true
    wait_until_healthy || rc=$?
  fi

  if [[ -n $bootstrap_session ]]; then
    tmux kill-session -t "=$bootstrap_session" 2>/dev/null || true
  fi
  return "$rc"
}

case ${1:-} in
  start)
    require_tmux
    start_service
    ;;
  restart)
    require_tmux
    stop_service
    start_service
    ;;
  stop)
    require_tmux
    stop_service
    ;;
  status)
    if healthy; then
      printf 'pi-dish is healthy at http://127.0.0.1:%s\n' "$PORT"
    else
      printf 'pi-dish is not healthy at http://127.0.0.1:%s\n' "$PORT" >&2
      exit 1
    fi
    ;;
  *)
    echo "Usage: scripts/pi-dish-tmux.sh {start|restart|stop|status}" >&2
    exit 2
    ;;
esac
