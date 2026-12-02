#!/usr/bin/env bash
set -euo pipefail

# Dev mode with hot reload: podman-compose.yml + podman-compose.dev.yml (see the top of that file),
# and the switches between the stack's three layouts.
#
# Usage:
#   ./scripts/dev.sh              start or update the dev stack (the monolith rebuilds on save, Vite HMR)
#   ./scripts/dev.sh logs         follow the hermes-server and web logs
#   ./scripts/dev.sh release      switch to the release split stack (podman-compose.yml)
#   ./scripts/dev.sh mono         switch to the release monolith, the rollback (podman-compose.mono.yml)
#   ./scripts/dev.sh --hermes     start only hermes and silverbullet (no app, database or Redis)
#   ./scripts/dev.sh <command>    any other podman-compose command, with the dev files (ps, restart web, down...)
#
# Each switch first removes the containers the new layout doesn't define (the split services and the
# edge, or the monolith and the Vite server), so the web port, the knight scheduler and the server
# prober never run twice. podman-compose 1.6's own --remove-orphans can't do this: it only acts when
# some service gets recreated, and then it stops every container of the project. Postgres, Redis,
# hermes and silverbullet are defined by every layout, so they keep running.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="$ROOT_DIR/.env"
cd "$ROOT_DIR"

# Same precedence as podman-compose: the shell environment first, then .env.
env_value() {
    local key="$1" default="$2" value=""
    if [[ -n "${!key:-}" ]]; then printf '%s' "${!key}"; return; fi
    if [[ -f "$ENV_FILE" ]]; then
        value="$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 | cut -d '=' -f2- \
            | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^["\x27]//' -e 's/["\x27]$//' || true)"
    fi
    printf '%s' "${value:-$default}"
}

DEV_FILES=(-f podman-compose.yml -f podman-compose.dev.yml)
RELEASE_FILES=(-f podman-compose.yml)
MONO_FILES=(-f podman-compose.yml -f podman-compose.mono.yml)

compose() { podman-compose "${DEV_FILES[@]}" "$@"; }

# Removes the containers of the compose project that the given compose files don't run.
remove_orphans() {
    local project wanted ids id name service
    project="$(podman-compose "$@" config 2>/dev/null | sed -n 's/^name: *//p' | head -n 1)"
    project="${COMPOSE_PROJECT_NAME:-${project:-hermes-os}}"
    wanted="$(podman-compose "$@" config --services 2>/dev/null)"
    if [[ -z "$wanted" ]]; then
        echo "dev.sh: could not read the services of: $*" >&2
        exit 1
    fi
    ids="$(podman ps -aq --filter "label=io.podman.compose.project=$project")"
    [[ -z "$ids" ]] && return 0
    for id in $ids; do
        read -r name service < <(podman inspect -f \
            '{{.Name}} {{index .Config.Labels "io.podman.compose.service"}}' "$id" 2>/dev/null) \
            || continue
        if [[ -n "$service" ]] && ! grep -qxF "$service" <<<"$wanted"; then
            echo "Removing $name ($service): not part of this layout"
            podman rm -f "$name" >/dev/null
        fi
    done
}

edge_url() {
    printf 'http://localhost:%s%s' "$(env_value PORT_PREFIX "")" "$(env_value HERMES_SERVER_PORT 8080)"
}

case "${1:-up}" in
    up)
        [[ $# -gt 0 ]] && shift
        remove_orphans "${DEV_FILES[@]}"
        compose up -d "$@"
        prefix="$(env_value PORT_PREFIX "")"
        echo
        echo "web (HMR):      http://localhost:${prefix}5173"
        echo "hermes-server:  $(edge_url)  (the monolith; restarts on save, the first start compiles for a few minutes)"
        echo "logs:           ./scripts/dev.sh logs"
        ;;
    release)
        shift
        remove_orphans "${RELEASE_FILES[@]}"
        podman-compose "${RELEASE_FILES[@]}" up -d "$@"
        echo
        echo "split stack:    $(edge_url)  (hermes-edge in front of the hermes-<service> containers)"
        echo "services:       curl $(edge_url)/api/health/services"
        ;;
    mono)
        shift
        remove_orphans "${MONO_FILES[@]}"
        podman-compose "${MONO_FILES[@]}" up -d "$@"
        echo
        echo "monolith:       $(edge_url)  (hermes-server, the release image)"
        echo "back to split:  ./scripts/dev.sh release"
        ;;
    --hermes)
        # Only the agent and the vault editor: no layout switch, nothing else is started or removed.
        shift
        podman-compose "${RELEASE_FILES[@]}" up -d hermes silverbullet-libs silverbullet "$@"
        prefix="$(env_value PORT_PREFIX "")"
        echo
        echo "hermes API:     http://localhost:${prefix}8642/v1"
        echo "hermes UI:      http://localhost:${prefix}9119  (dashboard)"
        echo "hermes chat:    podman exec -it hermes hermes"
        echo "silverbullet:   http://localhost:${prefix}3010"
        echo "logs:           ./scripts/dev.sh logs hermes silverbullet"
        ;;
    logs)
        shift
        [[ $# -eq 0 ]] && set -- hermes-server web
        compose logs -f "$@"
        ;;
    *)
        compose "$@"
        ;;
esac
