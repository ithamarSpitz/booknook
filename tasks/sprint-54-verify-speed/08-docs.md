---
id: S54-T8
stage: 7
model_class: worker
timeout_minutes: 25
review: true
allow_protected: true
depends_on:
  - S54-T6
  - S54-T7
allowed_paths:
  - docs/architecture/matching.md
  - docs/architecture/testing.md
context:
  - contract
  - architecture.matching
  - architecture.testing
environment: null
verification:
  - >-
    node -e "const fs=require('fs');const m=fs.readFileSync('docs/architecture/matching.md','utf8');const t=fs.readFileSync('docs/architecture/testing.md','utf8');for(const k of ['--out','--resume','--incremental','report:stuck','bench:rematch','BOOKNOOK_RUNS_DIR','--no-cache','--in-use'])if(!(m+t).includes(k))throw new Error(k)"
---

# Goal

Document S54 briefly. Spend few tokens.

- **`docs/architecture/matching.md`**, in the `rematch:cached` / `measure:links` part: one short paragraph each on provider stats, streaming output and resume, cache v2 (on by default, Hardcover cached, body checks, expiry), the matcher version, run history and timing classes, English evidence, and incremental runs.
- **`docs/architecture/testing.md`**: a short operator runbook:
  1. check the Hardcover quota;
  2. `bench:rematch`;
  3. dry run with `--out` (one shard at a time; `--resume` after a kill);
  4. `report:stuck`;
  5. daily: `--incremental --in-use` plus `--hebrew --incremental` (minutes); weekly and after any rule change: the full English pass plus `--hebrew`. Only the full pass gives the headline missed-rate range over all cached works; an `in_use` result is labeled and is never quoted as the total.
  In `report:stuck`, `no_translator_recorded` is its own group, not fine.
  Also say where `runs/` lives (`--runs-dir` / `BOOKNOOK_RUNS_DIR`) and that it is not committed.
