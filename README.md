# proof-map

`proof-map` tracks mathematical explorations and proof trees in flat per-node directories. It computes AND/OR status propagation across attempts, equivalences, and exact specializations, prints compact briefs for agents, and builds a standalone offline HTML viewer with inlined KaTeX fonts and ELK layout.

## Requirements

- Node.js 22 or newer

## Install and build

```bash
npm install
npm run build
npm test
```

Run the CLI directly with `node dist/src/cli/main.js` or link it with `npm link` to invoke `proof-map`.

## Workspace layout

```text
.proof-map/
  config.yaml
  generated/index.html
  nodes/
    G1/node.md
    F1/node.md
    L2/
      node.md
      check.py
```

Each node directory holds `node.md` (YAML frontmatter and Markdown body) plus any scripts, plots, logs, or datasets for that node. Commands run from any subdirectory inside a workspace discover the root automatically.

## Resource-path CLI quickstart

```bash
proof-map . init --name stability --goal "Prove global stability of the nonlinear system."
proof-map . add fact "System assumptions" --body "## Bounds {#bounds}\n$|x_0| < 1$."
proof-map F1#bounds show

proof-map G1/attempts add "Energy functional route" --new "Uniform coercivity bound"
proof-map G1/specializes add --new "Linearized case" --exact --delta "Drop quadratic term"
proof-map G1/equiv add --new "Dual spectral gap" --bridge open

proof-map . brief
proof-map L1 brief
proof-map L1 resolve refuted --outcome "Counterexample at epsilon = 0.2."
proof-map . build
```

## Resource paths and actions

- `.` (or `/`): `init`, `brief`, `list`, `add`, `path`, `validate`, `reconcile`, `apply`, `build`, `describe`
- `<ID>`: `brief`, `show`, `resolve`, `edit`, `rm`, `describe`
- `<ID>#<slug>`: `show`, `describe`
- `<CLAIM>/attempts`: `list`, `add`, `describe` (`goal`, `lemma`)
- `<CLAIM>/specializes`: `list`, `add`, `rm`, `describe` (`goal`, `lemma`)
- `<CLAIM>/equiv`: `list`, `add`, `bridge`, `rm`, `describe` (`goal`, `lemma`)
- `<ATTEMPT>/needs`: `list`, `add`, `rm`, `describe` (`attempt`)
- `<ID>/informed-by`: `list`, `add`, `rm`, `describe` (all node kinds)
- `<ID>/evidence`: `list`, `add`, `rm`, `describe` (all node kinds)

Global options: `-C <dir>` selects a workspace directory, `--json` prints structured JSON to stdout, and `--no-build` skips automatic HTML rebuilds on `resolve`, `apply`, and `reconcile`.

## For agents

Give a subagent [SKILL.md](SKILL.md). Start every session with `proof-map . brief`, inspect the target node with `proof-map <ID> brief`, and check legal sub-resources with `proof-map <ID> describe`.
