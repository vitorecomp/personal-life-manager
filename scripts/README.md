# Helper & Automation Scripts

This folder contains utility scripts for syncing, environment setup, dev mode and stack layout switching, and routine maintenance of the Second Brain.

---

## 📜 Available Scripts

### 1. `download_brain.sh`
Clones or updates your private/public Obsidian Second Brain GitHub repository into the local `data/second-brain/` directory.

#### Usage:
1. Ensure `.env` is configured at the root of the project:
   ```bash
   cp .env.example .env
   # Edit .env and set:
   # OBSIDIAN_BRAIN_REPO_URL=git@github.com:your-user/your-obsidian-second-brain.git
   ```
2. Run the script:
   ```bash
   ./scripts/download_brain.sh
   ```

- **Already cloned** (`data/second-brain/.git` exists): it runs `git pull --ff-only`.
- **Folder exists but isn't a repository** (e.g. it only holds notes SilverBullet or Hermes created):
  it checks the repository out in place and never overwrites a file that is already there. Files
  that differ from the repository are listed as changes to review (`git -C data/second-brain diff`).
- **Credentials:** the URL is printed with any credentials masked. A token in an `https://<TOKEN>@...`
  URL still ends up in `data/second-brain/.git/config`, so an SSH URL is preferable.

> [!NOTE]
> The target `data/` folder is listed in `.gitignore` to prevent committing your personal knowledge base into this system repository.

### 2. `sync_dropbox.sh`
Syncs with Dropbox **what git doesn't keep**: everything in `data/` except the second brain's Markdown
notes. That means the SQLite databases, logs, the crawler output in `knowledge-data/` (notes included)
and any other files. The second brain's notes are versioned in git and pushed to GitHub (its
`.gitignore` lets only `.md` files in), so the two never overlap:

| Where | What |
| :--- | :--- |
| GitHub (`data/second-brain/` git repository) | the second brain `.md` notes and their history |
| Dropbox (`second-brain/`) | everything else: `database/` (SQLite databases, logs, the Hermes Agent state in `hermes-mds/`), `knowledge-data/` (crawler output), any non-Markdown file of `second-brain/` |

#### Setup (once)
```bash
sudo pacman -S rclone
rclone config        # n (new remote) -> name: dropbox -> storage: dropbox -> defaults -> log in in the browser
```
Optional `.env` settings: `DROPBOX_REMOTE` (the rclone remote name, default `dropbox`) and `DROPBOX_PATH`
(the folder inside Dropbox, default `second-brain`).

#### Usage
There is no default action: a push replaces the Dropbox copy, so it has to be asked for. Without
`push`, `pull` or `check` the script prints its usage and exits with an error.
```bash
./scripts/sync_dropbox.sh push              # make Dropbox match data/
./scripts/sync_dropbox.sh pull              # bring files that are newer on Dropbox into data/
./scripts/sync_dropbox.sh check             # compare both sides, change nothing
./scripts/sync_dropbox.sh push --dry-run    # show what a push would do
```
Other flags: `--force` (sync even while a crawler or Hermes runs, or SQLite left unfinished-write
files) and `--remove-missing` (see below).

#### Safety rules
- **Push keeps old versions:** files that a push changes or deletes on Dropbox are kept in
  `second-brain-versions/<date-time>` there (`$DROPBOX_PATH-versions/` on the `$DROPBOX_REMOTE` remote).
- **Pull never deletes:** it only copies files that are newer on Dropbox into `data/`.
- **Not while a crawler or Hermes runs:** for a push or pull it takes every crawler lock in
  `data/database/` and holds them for the whole transfer, so a crawler can't start meanwhile. It
  refuses while a crawler already holds its lock or the `hermes` container is up (stop it with
  `podman-compose stop hermes`), unless you pass `--force`, so Dropbox never gets a half-written copy.
- **No unfinished SQLite writes:** it also refuses (unless `--force`) while a non-empty `-journal` or
  `-wal` file sits next to a database in `data/database/`, which means a write never finished. Open
  that database once (start the crawler or Hermes again, or `sqlite3 <database> 'PRAGMA integrity_check;'`)
  and sync again.
- **No empty pushes:** it refuses to push when `data/` has nothing for Dropbox.
- **No silent folder removal:** a push refuses when a top-level folder exists on Dropbox but has
  nothing to sync here (a fresh machine, a renamed folder), since it would be moved out of Dropbox.
  Run `pull` first on a new machine, or pass `--remove-missing` if the folder really should go.
- **Left out:** the second brain notes and `.gitignore` (they're in git), `.git`, lock files, SQLite's temporary
  files and `database/hermes-mds/.env`.

#### Pruning old versions
`second-brain-versions/` is never cleaned up and keeps growing: every push that changes a large
SQLite database keeps the whole previous copy. List the snapshots and delete the ones you no longer
need (with the default `DROPBOX_REMOTE`/`DROPBOX_PATH`):
```bash
rclone lsd dropbox:second-brain-versions
rclone size dropbox:second-brain-versions
rclone purge dropbox:second-brain-versions/<date-time>
```

### 3. `git-hooks/pre-commit`
A safety check run before every commit, in this repository and in `data/second-brain/`. It refuses a commit
that would add any of these:

- **Credential-looking strings:** Google, AWS, OpenAI-style, GitHub and Slack keys, and private keys.
- **HERMES // OS access tokens:** `plm_pat_...` personal access tokens.
- **Your real secrets:** the actual values of the `*KEY*`, `*TOKEN*`, `*SECRET*`, `*PASSWORD*` and
  `*_PAT` (`GITHUB_PAT`, `HERMES_BOOTSTRAP_PAT`) settings in `.env`.
- **Secret or data files:** `.env`, private keys, cookie files, `rclone.conf`, OAuth client files,
  databases and git bundles.

Placeholders such as `AKIA…EXAMPLE` or `sk-xxxx…` are allowed. If it's a false alarm, commit with
`git commit --no-verify`.

It is enabled per clone (git doesn't version this setting). After cloning, run:
```bash
git config core.hooksPath scripts/git-hooks                                # this repository
git -C data/second-brain config core.hooksPath ../../scripts/git-hooks     # the second brain
```

### 4. `silverbullet-libs.sh`
Installs the SilverBullet libraries (Mermaid, LaTeX Math, Silversearch, PDF Viewer, Markdown Prettify,
Excalidraw) and the TreeView plug into the vault's `Library/` when they are missing. It is not run by
hand: the one-shot `silverbullet-libs` service in `podman-compose.yml` runs it (in a `curl` container,
with the vault mounted at `/data`) before `silverbullet` starts.

- Every source is pinned to a release tag or commit. To update one, change its URL in the script
  and delete the library's page in `Library/` so it is installed again.
- A library counts as present when its page exists, so updates made through SilverBullet's Library
  Manager are kept.
- Only the library pages are Markdown, so only they can go to git; the `.plug.js` and other files
  go to Dropbox with `sync_dropbox.sh`.

### 5. `dev.sh`
Starts the dev stack with hot reload and switches between the stack's three layouts:

| Layout | Compose files | Server |
| :--- | :--- | :--- |
| dev mode (`./scripts/dev.sh`) | `podman-compose.yml` + `podman-compose.dev.yml` | the monolith `hermes-server` from `life-manager/backend` under watchexec, plus the Vite dev server (`web`) |
| release (`./scripts/dev.sh release`) | `podman-compose.yml` | the 10 `hermes-<service>` containers behind `hermes-edge` |
| rollback (`./scripts/dev.sh mono`) | `podman-compose.yml` + `podman-compose.mono.yml` | the release image as the monolith `hermes-server` |

In dev mode `hermes-server` is rebuilt and restarted on every save and the extra `web` service serves
the Vite dev server with HMR on `http://localhost:${PORT_PREFIX}5173`.

```bash
./scripts/dev.sh                 # start or update the dev stack, then print the URLs
./scripts/dev.sh logs            # follow the hermes-server and web logs (or name other services)
./scripts/dev.sh ps              # any other podman-compose command, with the dev files
./scripts/dev.sh release         # switch to the release split stack
./scripts/dev.sh mono            # switch to the release monolith (rollback)
./scripts/dev.sh --hermes        # start only hermes and silverbullet
```
Each switch first removes the containers of the compose project that the target layout doesn't define
(the split services and the edge, or the monolith and the Vite server), so the web port, the knight
scheduler and the server prober never run twice. podman-compose 1.6's own `--remove-orphans` can't do
this. Postgres, Redis, hermes and silverbullet are part of every layout and keep running. Extra
arguments after `release` or `mono` go to `podman-compose up -d` (e.g. `--force-recreate`).

`--hermes` starts only the Hermes Agent (`hermes`) and SilverBullet (`silverbullet`, after the one-shot
`silverbullet-libs`), without the app, Postgres or Redis. It isn't a layout switch: it starts nothing
else and removes nothing, so it also works beside whichever layout is running. Extra arguments go to
`podman-compose up -d` too (`./scripts/dev.sh --hermes --force-recreate` after editing `.env`).

It reads `PORT_PREFIX` and `HERMES_SERVER_PORT` from the shell or `.env` only to print the URLs.
