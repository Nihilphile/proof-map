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

## Node boundaries

- `goal` represents a top-level theorem, general tool, or downstream concrete application that demands a rigorous mathematical proof (for example `G1` for a general decision criterion and `G2` for a certified minimum on concrete parameters).
- `lemma` represents an intermediate sub-claim, a specialized stepping stone (`specializes`), an equivalent formulation (`equiv`), or an equivalence bridge supporting a `goal`.
- `attempt` represents one AND-reduction or verification route targeting any `goal` or `lemma`. List every logical premise in `--needs`, including any already-proved `goal` or `lemma` the route applies as a tool.
- `experiment` represents numerical computation, script sweeps, certificate generation, or counterexample search. Link it to claims via `informed-by` and keep unproved sanity checks here instead of creating `lemma` and `attempt` trees.
- `fact` represents standing definitions, model assumptions, or external references. Slice long facts with `## Heading {#slug}` and cite slices via `--facts F1#slug`.

## Modeling patterns

- **Stuck on a hard goal.** Resolve the failed direct `attempt` as `abandoned` with the exact obstruction in `--outcome`, attach a simpler case via `<CLAIM>/specializes add --new "<case>" --delta "<diff>" [--exact]`, mark the active rung `active`, and record the transferable technique in `--outcome` once proved.
- **Applying a proved tool to concrete cases.** Put numerical spot checks in `experiment`. When the concrete case requires a rigorous mathematical conclusion, add a downstream `goal` (`G2`) and include the proved tool (`G1`) in its `attempt` `--needs`.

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
