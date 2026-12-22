# AGENTS.md

> **Architecture (live):** Queue → single-writer SQLite IVM → snapshot/CDN.
> Day-to-day work follows per-directory `AGENTS.md`. Scoring/ingest `MUST` rules live in `api/AGENTS.md`.

**Task tracking:** use beads (`.beads/` via `br` / `bv`), not `TODO.md`. The export file is `.beads/issues.jsonl`.

**`.beads/` is not tracked in git in this repo.** A global ignore rule (`~/.gitignore_global`) excludes the whole directory, so beads are local to a checkout: they never appear in `git status`, never reach a branch or PR, and never reach another machine or agent. Anything that has to survive a handoff belongs in a commit message or the PR description — not only in a bead. This overrides the "tracked in git" and "commit everything" language in the generated bv section below.

This repo is split into independent subprojects. For agentic work, optimize for small, verifiable changes inside one directory at a time.

## Directory-specific guidance

- `api/AGENTS.md` for the Go ingest + scoring API.
- `claim-worker/AGENTS.md` for the Cloudflare Worker claim intake service.
- `feed-worker/AGENTS.md` for the hibernatable WebSocket Recent-feed fan-out.
- `tiles-worker/AGENTS.md` for the PMTiles basemap Worker.
- `frontend/AGENTS.md` for the React/Vite UI.
- `data/AGENTS.md` for geodata generation scripts.

When working in a subdirectory, follow that directory's AGENTS file as the source of truth — except where still-normative scoring/ingest `MUST` rules in `api/AGENTS.md` apply.

## Fast iteration defaults

1. Scope to one service and one user-visible behavior.
2. Reproduce with the smallest command set.
3. Make the smallest change that fixes the issue.
4. Run service-local checks before moving to another service.
5. Document any cross-service assumptions in your handoff.

## Repo map

- `api/`: Go (CGO-less) queue consumer + SQLite IVM scoring; optional SSE; R2 state snapshot publisher. See `api/AGENTS.md` (W11).
- `claim-worker/`: Cloudflare Worker that validates claims, rate-limits, batches, and sends to **Queue** (not R2 ingest).
- `feed-worker/`: Durable Object + hibernatable WebSocket fan-out for Recent feed. See `feed-worker/AGENTS.md`.
- `tiles-worker/`: Cloudflare Worker that serves the Protomaps basemap from R2 (`t.acklas.com`). See `tiles-worker/AGENTS.md`.
- `frontend/`: React + Vite map UI; polls snapshot CDN and/or API (`VITE_*` in `frontend/.env*`).
- `data/`: Offline Python + DuckDB geodata pipeline (map assets only — not the live API).

## Cross-service integration contract

- Claim write path: `claim-worker` → Cloudflare Queue → `api` single-writer loop → SQLite IVM → optional R2 **state** snapshot. R2 stores published state, not claim ingest. Live dock notify is best-effort `claim-worker` → FeedHub `appendClaim` after accept; scoring still rides the queue.
- Reads: primary = CDN snapshot (`VITE_CLAIMS_STATE_BASE_URL`); Territory/Faction REST `/territory/:ttype/:id/scores` and `/faction/ranks`; SSE `/stream` only if `APP_SSE_ENABLED=true`. Recent dock may also take FeedHub WS (`VITE_FEED_WS_URL`).
- **W11:** no out-of-band writes to `claims` / derived tables — use engine/admin/`-rebuild`.
- If you change payload shape in one service, update all producers/consumers in the same task.
- Ship surfaces: Pages (`frontend/`), Workers (`claim-worker/`, `feed-worker/`, `tiles-worker/`), Dallas API (`api/scripts/ops/deploy-api.sh`).

## Testing / CI

- Node: local via [`mise.toml`](mise.toml) (`mise install`); CI/Pages via `.node-version` (`26.15.0`). Do not commit `.tool-versions` — Pages asdf chokes on non-preset versions.
- `make test` at the repo root runs every service check (`test-api`, `test-worker`, `test-feed`, `test-tiles`, `test-frontend`). Prefer the matching `make test-*` for a single-service change.
- GitHub Actions (`.github/workflows/ci.yml`) path-filters jobs by changed dirs; the `CI` gate job is the merge check (skipped service jobs are OK). Shared paths (`Makefile`, `.node-version`, `mise.toml`, the workflow itself) re-run all relevant suites.

## Golden workflows

### 1) Bugfix workflow

1. Reproduce with the smallest command possible in one service.
2. Add/identify the narrowest test or verification step that fails before the fix.
3. Make the smallest targeted code change.
4. Re-run the failing check, then run service-local checks.
5. Write handoff notes with root cause and any residual risk.

### 2) Small feature workflow

1. Define one user-visible behavior and keep scope to one service when possible.
2. Confirm existing patterns in that service and follow them.
3. Implement behind existing config/flags where applicable (no hardcoded env-specific values).
4. Validate via local run + focused checks, then full service-local checks.
5. Document behavior change, config requirements, and any follow-on tasks.

### 3) Cross-service contract change workflow

1. Identify the contract surface first (payload fields, endpoint shape, stream event schema, env vars).
2. Update producer and consumer(s) in the same task (`claim-worker` <-> `api` <-> `frontend` as needed).
3. Keep compatibility during rollout when possible (additive changes first, removals later).
4. Verify end-to-end with a minimal happy-path flow across touched services.
5. Explicitly call out migration steps and deploy ordering in handoff notes.

## Quick command pattern

- Start with targeted checks, then broaden:
  - `api/`: impacted `go test` target -> `go test ./...` (or `make test-api`)
  - `claim-worker/`: focused route/manual call -> `make test-worker`
  - `feed-worker/`: DO/WS smoke -> `make test-feed`
  - `frontend/`: route/component smoke -> `make test-frontend`
  - `data/`: smallest reproducible pipeline step -> end-to-end touched steps

## Handoff checklist for agents

- List changed files and why each changed.
- List commands run for verification and the outcome.
- Note anything not verified locally.
- Note follow-up work required in other services.

<!-- bv-agent-instructions-v8 -->

---

## Beads Workflow Integration

This project uses a Beads tracker—either the Go `bd` CLI or the Rust `br` CLI—for issue tracking, plus [beads_viewer](https://github.com/Dicklesworthstone/beads_viewer) (`bv`) for graph-aware triage. Issues are stored in `.beads/`. `bv` auto-discovers supported JSONL exports, including `.beads/issues.jsonl` and legacy `.beads/beads.jsonl`.

**Choose the tracker CLI from this repository's instructions and configuration.** Use `bd` commands in a Go Beads workspace and `br` commands in a beads_rust workspace. Do not run both trackers against the same workspace or infer the tracker solely from the JSONL filename.

### Using bv as an AI sidecar

bv is a graph-aware triage engine for Beads projects. Instead of parsing .beads/issues.jsonl / .beads/beads.jsonl directly or hallucinating graph traversal, use robot flags for deterministic, dependency-aware outputs with precomputed metrics (PageRank, betweenness, critical path, cycles, HITS, eigenvector, k-core).

**Scope boundary:** bv handles *what to work on* (triage, priority, planning). The selected tracker CLI (`bd` or `br`) handles creating, claiming, modifying, and closing beads.

**CRITICAL: Use ONLY --robot-* flags. Bare bv launches an interactive TUI that blocks your session.**

#### The Workflow: Start With Triage

**`bv --robot-triage` is your single entry point.** Its `triage` object contains:
- `quick_ref`: at-a-glance counts + top 3 picks
- `recommendations`: ranked actionable items with scores, reasons, unblock info
- `quick_wins`: low-effort high-impact items
- `blockers_to_clear`: items that unblock the most downstream work
- `project_health`: status/type/priority distributions, graph metrics
- `commands`: copy-paste shell commands for next steps

```bash
bv --robot-triage        # THE MEGA-COMMAND: start here
bv --robot-next          # Minimal: just the single top pick + claim command

# TOON output (--format toon): a compact tabular encoding. Measured on this
# repository it is 7% smaller than JSON for --robot-graph but 9-15% LARGER for
# nested payloads (--robot-triage, --robot-plan, --robot-insights,
# --robot-label-health); use --stats to see both sizes before adopting it.
# TOON encoding shells out to the tru binary. With no encoder installed,
# --format toon prints a fallback warning, emits JSON with output_format "json",
# and --stats prints no sizes at all.
bv --robot-graph --format toon
bv --robot-triage --format toon --stats
```

By default, `triage.recommendations` and `triage.quick_ref.top_picks` surface ready, actionable leaf work (pass `--robot-include-inactive` to inspect blocked, deferred, parked, or umbrella epic items; assigned `in_progress` items remain marked `claimable=false`). A suggested action records its original local ID, working directory, and tracker route. Use that route rather than a namespaced display ID or an unrelated current directory. Inspect current tracker state before execution: analysis does not reserve work or guarantee that a later claim succeeds.

#### Other bv Commands

| Command | Returns |
|---------|---------|
| `--robot-plan` | Parallel execution tracks with unblocks lists |
| `--robot-priority` | Priority misalignment detection with confidence |
| `--robot-insights` | Full metrics: PageRank, betweenness, HITS, eigenvector, critical path, cycles, k-core |
| `--robot-alerts` | Stale issues, blocking cascades, priority mismatches |
| `--check-drift --robot-drift` | Baseline drift evaluation + live issue health alerts |
| `--robot-suggest` | Hygiene: duplicates, missing deps, label suggestions, cycle breaks |
| `--robot-diff --diff-since <ref>` | Changes since ref: new/closed/modified issues |
| `--bead-history <id>` | Single-bead lifecycle events and correlated git commits |
| `--robot-graph [--graph-format=json\|dot\|mermaid]` | Dependency graph export |

Robot analysis commands default to JSON; `--format toon` selects TOON, and `--robot-help` defaults to text. In JSON mode, `--graph-format=dot` or `mermaid` puts diagram text in the `graph` field (`bv --robot-graph --graph-format=dot | jq -r .graph`).

#### Scoping & Filtering

```bash
bv --robot-plan --label backend              # Scope to label's subgraph
bv --robot-insights --as-of HEAD~30          # Historical point-in-time
bv --recipe actionable --robot-plan          # Pre-filter: ready to work (no blockers)
bv --recipe high-impact --robot-triage       # Pre-filter: top PageRank scores
```

### Tracker Commands for Issue Management

Use exactly one command family, matching the tracker configured for the repository.

#### Rust beads_rust (`br`)

Use `br` 0.6.0 or newer when executing saved claim commands. It rechecks
deferred status and future `defer_until` values when the claim runs, so a
recommendation captured before a deferral cannot bypass it. This requirement
applies to executing tracker claims.

```bash
br ready --json                       # Show issues ready to work (no blockers)
br list --status=open --json          # All open issues
br show <id> --json                   # Full issue details with dependencies
br create --title="..." --type=task --priority=2 --json
br update <id> --claim --json         # Claim for the current actor and start work
br close <id> --reason="Completed" --json
br close <id1> <id2> --reason="Completed" --json
br sync --flush-only                  # Export DB to JSONL after Beads mutations
```

#### Go Beads (`bd`)

```bash
bd ready --json                       # Show issues ready to work
bd show <id> --json                   # Full issue details
bd create "..." -t task -p 2 --json
bd update <id> --claim --json         # Atomically claim work
bd close <id> --json
bd dep add <issue> <depends-on>
bd export -o .beads/issues.jsonl        # Refresh the compatibility export read by bv
```

### Workflow Pattern

1. **Triage**: Run `bv --robot-triage` to find the highest-impact actionable work
2. **Verify**: Check the selected tracker's `show`/`ready` output before claiming
3. **Claim**: Use `br update <id> --claim --json` or `bd update <id> --claim --json`
4. **Work**: Implement the task
5. **Complete**: Use the selected tracker's `close` command
6. **Refresh for bv**: Run `br sync --flush-only` or the `bd export` command above so the JSONL export is current

### Key Concepts

- **Dependencies**: Issues can block other issues. `br ready --json` and `bd ready --json` show unblocked work.
- **Priority**: P0=critical, P1=high, P2=medium, P3=low, P4=backlog (use numbers 0-4, not words)
- **Types**: task, bug, feature, epic, chore, docs, question
- **Blocking**: Use `br dep add <issue> <depends-on>` or `bd dep add <issue> <depends-on>` to add dependencies

### Git Policy

Tracker commands do not grant permission to commit or push application code. Follow this repository's own git and tracker instructions before staging, committing, syncing, or pushing. If the repository says "commit only when asked," that rule overrides any generic workflow advice.

<!-- end-bv-agent-instructions -->
