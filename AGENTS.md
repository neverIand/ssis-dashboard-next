# Repository workflow

Use `dev-next` as the development base for the modernization described in `docs/roadmap.md`. The roadmap is the source of truth for scope; keep `docs/ARCHITECTURE.md` aligned with it. Build each new feature on its own branch from `dev-next`, in phases when it is complex; merge it back only on the user's word.

The original repository, `https://github.com/yorek/ssis-dashboard`, and the `upstream` remote are read-only. **Never push to the original repository**, including through an explicit URL, other remote names, tags, or mirror pushes. Publish authorized changes only to the user's personal GitHub repository, currently `https://github.com/neverIand/ssis-dashboard-next` through `origin`. The user's earlier fork, `https://github.com/neverIand/ssis-dashboard` (remote `old-fork`), is no longer published to. Verify the resolved push destination before publishing.

Keep local environments, downloaded wheels, and reusable temporary scripts in ignored directories such as `.venv/`, `wheelhouse/`, and `.local/`. Prefer vanilla JavaScript and authored CSS, minimize dependencies, and apply the dependency choices permitted by the roadmap.

Keep frontend pages simple and functional. Do not add slogans, marketing taglines or decorative filler copy.

Follow `docs/installation.md#local-artifacts` for local artifacts. Put disposable outputs in `.local/tmp/<task>-<run>/`, reusable helpers in `.local/tools/` or the existing backend tool folder, and selected evidence in dated runs. Mark active temporary work with `.active`; remove the marker only after its processes exit. Create run directories when a probe executes, not when a shared module is imported. Clean from a reviewed inventory; preserve working environments/configuration and hash-check evidence archives before deleting originals. Reuse `requirements-dev.txt` for contract tooling instead of installing a second package tree.

Read and update the tracked `docs/PROGRESS.md` for each code task. Keep tasks focused on a coherent milestone with concrete validation. When a roadmap/plan item needs several tasks, record its submilestones and remaining integration checks before expanding the implementation scope.

For SQL changes, validate database work as well as response size and wall-clock time. Ordinary column sorts should seek and select the bounded page before materializing or enriching it; evaluate whole-cohort metrics only when global calculated sorting requires them. Isolate event aggregation from unrelated joins, and inspect actual scans, rows read, logical reads and compilation costs under representative catalog visibility. Retain a verified reduction in work even when small-catalog timings vary, unless it causes a material regression or disproportionate complexity. Use `RECOMPILE` only where measured plan behavior justifies its recurring cost; do not add it defensively to every query. Record actual evidence and remaining workload/reader checks with each milestone.

For a full-project review by a newly released model, follow `docs/PROJECT_REVIEW.md`. Run it only when the user asks; in Claude Code, `/full-review` starts it.

For a stylesheet tidy with no visible change, `/css-tidy` (`.claude/skills/css-tidy/`) runs the survey, parsed-rule tests, browser computed-style comparison and review. Run it only when the user asks.

To tidy and organise the tests without losing coverage, `/test-tidy` (`.claude/skills/test-tidy/`) surveys them, compares test inventories before and after, checks the changes with source mutations, and has the result reviewed. Run it only when the user asks.

To sweep the native pages for the signs of generated UI, `/ui-smells` (`.claude/skills/ui-smells/`) keeps the article "LLM UI Smells" as its measure: it looks at every screen and state, reports on each example of the article, and changes only the batches the user picks. Run it only when the user asks.

To clean up the ignored `.local` folder, `/local-tidy` (`.claude/skills/local-tidy/`) inventories it, keeps still-referenced evidence, archives finished tmp runs with a verified manifest and deletes them through `organize-local.py`. Run it only when the user asks.

To release a new version, `/version-bump` (`.claude/skills/version-bump/`) sets it in every place the code, contract and README state it, retakes the README screenshots (Overview and Tree tab) from a synthetic preview, records it in PROGRESS and the roadmap, commits and tags the commit (annotated, `X.Y.Z`, message `X.Y.Z (stage)`). On the user's word it pushes the branch and tag to `origin` and creates the GitHub release with `gh`, marked as a pre-release while the stage is alpha or beta. Run it only when the user asks.
