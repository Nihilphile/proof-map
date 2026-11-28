---
name: proof-map
description: Navigate, update, and verify a proof-map mathematical exploration workspace using the resource-path CLI.
---

# Proof map workflow

Each node lives at `.proof-map/nodes/<ID>/node.md`. Place scripts, plots, and data inside `.proof-map/nodes/<ID>/`.

## Cold start

1. Run `proof-map . brief` for the L0 map (goals, active frontier, proved lemmas, facts, pitfalls).
2. Run `proof-map <ID> brief` on your target node before proving anything. It lists waiting consumers, proved stepping stones, nearby dead ends, cited fact sections, and node files.
3. Run `proof-map <ID> show` for full notes, or `proof-map <ID>#<slug> show` for one fact section.
4. Run `proof-map <ID> describe` to inspect legal actions and sub-resources for that node kind.

## Record exploration

- Add a node: `proof-map . add <goal|lemma|fact|experiment> "<stmt>" [--facts F1#slug] [--body "..."]`
- Try a strategy with existing needs and new sub-lemmas:
  `proof-map <CLAIM>/attempts add "<strategy>" --needs L1 --new "New lemma"`
- Add a specialization: `proof-map <CLAIM>/specializes add --new "<case>" --delta "<diff>" [--exact]`
- Add an equivalence: `proof-map <CLAIM>/equiv add --new "<dual>" --bridge open`
- Curate a file in `.proof-map/nodes/<ID>/`: `proof-map <ID>/evidence add check.py --kind script --summary "<note>"`

## Resolve and propagate

- Resolve a node: `proof-map <ID> resolve <proved|refuted|abandoned|active|conditional> --outcome "<reason>"`
- Terminal statuses (`proved`, `refuted`, `abandoned`) require `--outcome`.
- Read `PROPAGATED:` in the receipt to see cascading abandonments or goal updates.

## Maintenance and flags

- Batch edits: `proof-map . apply patch.yaml` (or `-` for stdin).
- Check or fix invariants: `proof-map . validate --check-files` or `proof-map . reconcile`.
- Trace paths: `proof-map . path <FROM>..<TO>`.
- Build offline HTML viewer: `proof-map . build` (auto-rebuilds on `resolve`, `apply`, and `reconcile`).
- Global flags: `-C <dir>`, `--json`, `--no-build`. Leading `/` on paths is optional.
