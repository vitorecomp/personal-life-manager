#!/usr/bin/env bash
set -euo pipefail

# Syncs data/ with Dropbox, except the second brain's Markdown notes (versioned in its git repository).
# That is data/database/ (SQLite databases, logs, the Hermes Agent state in hermes-mds/), all of
# data/knowledge-data/ (crawler output, notes included: Dropbox is its only backup) and any
# non-Markdown file of data/second-brain/.
#
# Usage (there is no default action: a push replaces the Dropbox copy, so it has to be asked for):
#   ./scripts/sync_dropbox.sh push            make Dropbox match data/
#   ./scripts/sync_dropbox.sh pull            bring files that are newer on Dropbox into data/
#   ./scripts/sync_dropbox.sh check           compare both sides without changing anything
#   add --dry-run to see what would happen, --force to sync even while a crawler or Hermes is running
#   or SQLite left unfinished-write files, --remove-missing to let a push move top-level folders that
#   are missing here (but exist on Dropbox) out of Dropbox
#
# Settings (project root .env): DROPBOX_REMOTE (rclone remote name, default "dropbox"),
#                               DROPBOX_PATH (folder inside Dropbox, default "second-brain")

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="$ROOT_DIR/.env"
LOCAL_DIR="$ROOT_DIR/data"

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

env_value() {
    local key="$1" default="$2" value=""
    if [[ -n "${!key:-}" ]]; then printf '%s' "${!key}"; return; fi
    if [[ -f "$ENV_FILE" ]]; then
        value="$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 | cut -d '=' -f2- \
            | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^["\x27]//' -e 's/["\x27]$//' || true)"
    fi
    printf '%s' "${value:-$default}"
}

usage() { sed -n '4,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

ACTION=""
DRY_RUN=()
FORCE=0
REMOVE_MISSING=0
for arg in "$@"; do
    case "$arg" in
        push|pull|check) ACTION="$arg" ;;
        --dry-run|-n) DRY_RUN=(--dry-run) ;;
        --force) FORCE=1 ;;
        --remove-missing) REMOVE_MISSING=1 ;;
        -h|--help) usage; exit 0 ;;
        *) echo -e "${RED}Unknown argument: $arg${NC}" >&2; usage >&2; exit 1 ;;
    esac
done
if [[ -z "$ACTION" ]]; then
    usage >&2
    echo -e "${RED}Say what to do: push, pull or check.${NC}" >&2
    exit 1
fi

REMOTE="$(env_value DROPBOX_REMOTE dropbox)"
REMOTE_PATH="$(env_value DROPBOX_PATH second-brain)"
DEST="$REMOTE:$REMOTE_PATH"

# ---------------------------------------------------------------- checks
if ! command -v rclone >/dev/null 2>&1; then
    echo -e "${RED}rclone is not installed.${NC}"
    echo "Install it, then connect your Dropbox once:"
    echo "  sudo pacman -S rclone"
    echo "  rclone config     # n (new remote) -> name: $REMOTE -> storage: dropbox -> defaults -> log in in the browser"
    exit 1
fi
if ! rclone listremotes 2>/dev/null | grep -qx "$REMOTE:"; then
    echo -e "${RED}rclone has no remote called \"$REMOTE\".${NC}"
    echo "Create it once (it opens Dropbox in the browser to log in):"
    echo "  rclone config     # n (new remote) -> name: $REMOTE -> storage: dropbox -> defaults"
    echo "Or set DROPBOX_REMOTE in $ENV_FILE to the name of an existing remote."
    exit 1
fi
if [[ ! -d "$LOCAL_DIR" ]]; then
    echo -e "${RED}$LOCAL_DIR does not exist.${NC} Run ./scripts/download_brain.sh first." >&2
    exit 1
fi
if [[ "$ACTION" == "push" ]] && [[ -z "$(find "$LOCAL_DIR" -type f -not -path "*/.git/*" \
        -not -path "$LOCAL_DIR/second-brain/*.md" -not -name ".gitignore" -not -name ".gitkeep" -print -quit)" ]]; then
    echo -e "${RED}$LOCAL_DIR has no files for Dropbox; refusing to push (it would empty the Dropbox copy).${NC}" >&2
    exit 1
fi

# A crawler writing the SQLite database during the transfer would give Dropbox (or, on pull, data/) a
# half-written copy. So hold every crawler lock until this script exits: the crawlers take theirs
# without waiting, so they refuse to start meanwhile instead of writing under rclone.
if [[ "$ACTION" != "check" ]]; then
    for lock in "$LOCAL_DIR"/database/*.lock; do
        [[ -e "$lock" ]] || continue
        exec {lock_fd}<"$lock"
        if ! flock -n "$lock_fd"; then
            if [[ $FORCE -eq 0 ]]; then
                echo -e "${RED}A crawler is running (lock held: $(basename "$lock")).${NC}" >&2
                echo "Wait for it to finish, or pass --force to sync anyway." >&2
                exit 1
            fi
            echo -e "${YELLOW}A crawler is running ($(basename "$lock")); syncing anyway (--force).${NC}" >&2
        fi
    done
fi

if [[ "$ACTION" != "check" && $FORCE -eq 0 ]]; then
    # Hermes keeps its SQLite session and memory stores open while it runs.
    if command -v podman >/dev/null 2>&1 && [[ -n "$(podman ps -q --filter name='^hermes$' 2>/dev/null)" ]]; then
        echo -e "${RED}Hermes is running.${NC}" >&2
        echo "Stop it first (podman-compose stop hermes), or pass --force to sync anyway." >&2
        exit 1
    fi
    # With nothing running, a non-empty -journal or -wal next to a SQLite file means a write never
    # finished (a crawler or Hermes was killed). Pushed, Dropbox gets a database that doesn't match it;
    # pulled over, SQLite would replay that file into the wrong database and corrupt it.
    unfinished="$(find "$LOCAL_DIR/database" -type f \( -name '*-journal' -o -name '*-wal' \) -size +0 \
        -not -path '*/.git/*' 2>/dev/null || true)"
    if [[ -n "$unfinished" ]]; then
        echo -e "${RED}SQLite left unfinished-write files:${NC}" >&2
        echo "$unfinished" | sed 's/^/  /' >&2
        echo "Open each database once so SQLite finishes or rolls the write back (start the crawler or" >&2
        echo "Hermes again, or: sqlite3 <database> 'PRAGMA integrity_check;'), then sync again." >&2
        echo "Or pass --force to sync anyway." >&2
        exit 1
    fi
fi

FILTERS=(
    # What git keeps (the second brain's .gitignore lets only Markdown in) stays out of Dropbox:
    --exclude "/second-brain/**.md" --exclude ".gitignore"
    --exclude ".git/**"           # GitHub keeps the history of the notes
    --exclude ".gitkeep"          # keeps the data/ folders in this repository
    --exclude "*.lock"            # crawler run locks
    --exclude "*-journal" --exclude "*-wal" --exclude "*-shm"   # SQLite temporary files
    --exclude "/database/hermes-mds/.env"   # secrets stay out, even if Hermes ever writes one
    --exclude "/database/hermes-mds/**/.env"   # champion profiles: literal provider keys, MCP tokens
    --exclude "/database/hermes-mds/profiles/.staging-*/**"   # champion profiles being written
)
COMMON=(--transfers 8 --checkers 16 --stats-one-line --stats 10s -v)
[[ -t 1 ]] && COMMON+=(--progress)
STAMP="$(date +%Y%m%d-%H%M%S)"

# rclone sync makes Dropbox an exact copy of data/, so a top-level folder that exists on Dropbox but is
# missing or empty here (a fresh machine, a renamed folder) would be moved out of Dropbox, and for
# knowledge-data/ Dropbox is the only backup. Refuse unless that is really meant.
if [[ "$ACTION" == "push" && $REMOVE_MISSING -eq 0 ]]; then
    local_tops="$(rclone lsf "$LOCAL_DIR" -R --files-only "${FILTERS[@]}" | cut -d/ -f1 | sort -u)"
    remote_tops="$(rclone lsf "$DEST" --dirs-only 2>/dev/null | sed 's#/$##' || true)"
    missing=()
    while IFS= read -r dir; do
        [[ -z "$dir" ]] && continue
        grep -qxF -- "$dir" <<<"$local_tops" || missing+=("$dir")
    done <<<"$remote_tops"
    if [[ ${#missing[@]} -gt 0 ]]; then
        echo -e "${RED}These folders are on Dropbox but have nothing to sync here:${NC} ${missing[*]}" >&2
        echo "A push would move them out of Dropbox (into $REMOTE_PATH-versions/). If this is a new machine," >&2
        echo "run '$0 pull' first. If they really should go, pass --remove-missing." >&2
        exit 1
    fi
fi

case "$ACTION" in
    push)
        echo -e "${YELLOW}==> Pushing $LOCAL_DIR to $DEST (everything except the second brain notes, which go to GitHub)${NC}"
        echo "    files changed or deleted on Dropbox are kept in $REMOTE:$REMOTE_PATH-versions/$STAMP"
        rclone sync "$LOCAL_DIR" "$DEST" "${FILTERS[@]}" "${COMMON[@]}" "${DRY_RUN[@]}" \
            --backup-dir "$REMOTE:$REMOTE_PATH-versions/$STAMP"
        ;;
    pull)
        echo -e "${YELLOW}==> Pulling newer files from $DEST into $LOCAL_DIR (nothing is deleted locally)${NC}"
        rclone copy "$DEST" "$LOCAL_DIR" --update "${FILTERS[@]}" "${COMMON[@]}" "${DRY_RUN[@]}"
        ;;
    check)
        echo -e "${YELLOW}==> Comparing $LOCAL_DIR with $DEST (no changes)${NC}"
        rclone check "$LOCAL_DIR" "$DEST" "${FILTERS[@]}" --one-way=false 2>&1 | tail -n 20 || true
        exit 0
        ;;
esac
echo -e "${GREEN}==> Done${NC}"
