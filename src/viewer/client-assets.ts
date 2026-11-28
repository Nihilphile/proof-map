export const VIEWER_CSS = `:root {
  --bg: #0b1020;
  --bg-canvas: #0f1629;
  --grid-dot: rgba(148, 163, 184, 0.14);
  --surface: #151e34;
  --surface-2: #1c2742;
  --border: #2a3758;
  --text: #e6edf8;
  --text-muted: #94a3b8;
  --accent: #60a5fa;
  --shadow: 0 8px 24px rgba(2, 6, 23, 0.45);
  --edge-attempts: #60a5fa;
  --edge-needs: #f59e0b;
  --edge-specializes: #a78bfa;
  --edge-equiv: #2dd4bf;
  --edge-informed-by: #94a3b8;
  --edge-uses-fact: #34d399;
}
:root[data-theme="light"] {
  --bg: #f1f5f9;
  --bg-canvas: #f8fafc;
  --grid-dot: rgba(15, 23, 42, 0.12);
  --surface: #ffffff;
  --surface-2: #f1f5f9;
  --border: #cbd5e1;
  --text: #0f172a;
  --text-muted: #475569;
  --accent: #2563eb;
  --shadow: 0 6px 20px rgba(15, 23, 42, 0.1);
  --edge-attempts: #2563eb;
  --edge-needs: #d97706;
  --edge-specializes: #7c3aed;
  --edge-equiv: #0d9488;
  --edge-informed-by: #64748b;
  --edge-uses-fact: #059669;
}
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text); font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; font-size: 13px; overflow: hidden; }
.app { display: flex; flex-direction: column; height: 100vh; }
.topbar { display: flex; align-items: center; gap: 10px; padding: 8px 14px; background: var(--surface); border-bottom: 1px solid var(--border); flex-wrap: wrap; z-index: 20; }
.brand { font-weight: 700; font-size: 14px; display: flex; align-items: center; gap: 8px; }
.meta-pill { font-size: 11px; color: var(--text-muted); background: var(--surface-2); border: 1px solid var(--border); padding: 2px 7px; border-radius: 999px; }
.search-input { margin-left: auto; width: 220px; padding: 5px 10px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text); font-size: 12px; }
.search-input:focus { outline: 2px solid var(--accent); border-color: transparent; }
.btn { padding: 5px 10px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text); font-size: 12px; cursor: pointer; }
.btn:hover { border-color: var(--accent); }
.filterbar { display: flex; align-items: center; gap: 6px; padding: 6px 14px; background: var(--surface); border-bottom: 1px solid var(--border); flex-wrap: wrap; z-index: 19; }
.filter-group { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.filter-sep { width: 1px; height: 18px; background: var(--border); margin: 0 6px; }
.chip { padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); background: transparent; color: var(--text-muted); font-size: 11px; cursor: pointer; transition: background 0.12s, color 0.12s, border-color 0.12s; }
.chip.is-active { background: var(--accent); color: #fff; border-color: var(--accent); }
.goal-switcher-label { font-size: 11px; font-weight: 600; color: var(--text-muted); margin-right: 2px; }
.goal-chip { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; }
.goal-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; background: currentColor; }
.goal-dot.status-open { background: #94a3b8; }
.goal-dot.status-active { background: #60a5fa; }
.goal-dot.status-conditional { background: #fbbf24; }
.goal-dot.status-superseded { background: #c084fc; }
.goal-dot.status-proved { background: #34d399; }
.goal-dot.status-refuted { background: #f87171; }
.goal-dot.status-abandoned { background: #64748b; }
.goal-chip.is-active .goal-dot { box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.75); }
.conflict-banner { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 7px 14px; background: rgba(239, 68, 68, 0.16); border-bottom: 1px solid rgba(239, 68, 68, 0.55); color: #fca5a5; font-size: 12px; z-index: 18; }
:root[data-theme="light"] .conflict-banner { color: #991b1b; background: #fee2e2; }
.conflict-jump { padding: 2px 7px; border-radius: 4px; border: 1px solid rgba(239, 68, 68, 0.6); background: rgba(239, 68, 68, 0.18); color: inherit; cursor: pointer; font-weight: 600; font-size: 11px; }
.stage { position: relative; flex: 1; overflow: hidden; background-color: var(--bg-canvas); background-image: radial-gradient(var(--grid-dot) 1px, transparent 1px); background-size: 20px 20px; cursor: grab; user-select: none; }
.stage.is-panning { cursor: grabbing; }
.viewport { position: absolute; top: 0; left: 0; transform-origin: 0 0; will-change: transform; }
.edges-layer { position: absolute; top: 0; left: 0; overflow: visible; pointer-events: none; }
.nodes-layer { position: absolute; top: 0; left: 0; }
.isolated-group rect { fill: rgba(148, 163, 184, 0.06); stroke: var(--border); stroke-dasharray: 6 4; rx: 10; }
.isolated-group text { fill: var(--text-muted); font-size: 12px; font-weight: 600; }
.isolated-group.is-filtered-out { display: none; }
.edge { transition: opacity 0.16s ease; }
.edge path, .edge-path { fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.edge-label { font-size: 10px; font-weight: 600; text-anchor: middle; dominant-baseline: central; paint-order: stroke; stroke: var(--bg-canvas); stroke-width: 4px; fill: var(--text-muted); }
.edge[data-edge-kind="attempts"] .edge-path { stroke: var(--edge-attempts); stroke-width: 2.2; }
.edge[data-edge-kind="needs"] .edge-path { stroke: var(--edge-needs); stroke-width: 2; }
.edge[data-edge-kind="specializes"] .edge-path { stroke: var(--edge-specializes); stroke-dasharray: 7 4; }
.edge[data-edge-kind="specializes"][data-exact="true"] .edge-path { stroke-dasharray: none; stroke-width: 2.4; }
.edge[data-edge-kind="equiv"] .edge-path { stroke: var(--edge-equiv); stroke-dasharray: 3 3; stroke-width: 2.2; }
.edge[data-edge-kind="equiv"][data-verified="true"] .edge-path { stroke-dasharray: none; stroke-width: 2.4; }
.edge[data-edge-kind="informed-by"] .edge-path { stroke: var(--edge-informed-by); stroke-dasharray: 2 5; stroke-width: 1.8; }
.edge[data-edge-kind="uses-fact"] .edge-path { stroke: var(--edge-uses-fact); stroke-dasharray: 8 3 2 3; stroke-width: 1.9; }
.edge-informed-by, .edge-uses-fact { opacity: 0.65; }
.edge.is-focused { opacity: 1; }
.edge.is-focused .edge-path { stroke-width: 3; }
.edge.is-dimmed, .edge.is-filtered-out { opacity: 0.12; }
.node-card { position: absolute; display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; background: var(--surface); border: 1.5px solid var(--border); border-left-width: 4px; border-radius: 10px; box-shadow: var(--shadow); cursor: pointer; transition: opacity 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease; user-select: text; }
.node-card:hover { border-color: var(--accent); }
.node-card.kind-goal, .node-card.node-kind-goal { border-top: 2px solid #3b82f6; border-left-color: #3b82f6; box-shadow: 0 10px 28px rgba(37, 99, 235, 0.22), var(--shadow); }
:root[data-theme="light"] .node-card.kind-goal, :root[data-theme="light"] .node-card.node-kind-goal { box-shadow: 0 8px 22px rgba(37, 99, 235, 0.14), var(--shadow); }
.node-card.kind-goal .node-statement, .node-card.node-kind-goal .node-statement { font-weight: 500; font-size: 13px; }
.node-card.kind-lemma, .node-card.node-kind-lemma { border-left-color: #8b5cf6; }
.node-card.kind-attempt, .node-card.node-kind-attempt { border-left-color: #f59e0b; padding: 8px 10px; gap: 5px; border-radius: 14px; background: var(--surface-2); }
.node-card.kind-experiment, .node-card.node-kind-experiment { border-left-color: #06b6d4; border-style: dashed; border-left-style: solid; }
.node-card.kind-fact, .node-card.node-kind-fact { border-left-color: #10b981; border-style: dashed; border-left-style: solid; }
.node-card.node-status-refuted, .node-card.node-status-abandoned { opacity: 0.78; }
.node-card.node-status-refuted:hover, .node-card.node-status-abandoned:hover { opacity: 1; }
.node-card.has-conflict { border-color: #ef4444; box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.35), var(--shadow); }
.node-card.is-selected { opacity: 1; border-color: var(--accent); box-shadow: 0 0 0 3px rgba(96, 165, 250, 0.45), var(--shadow); z-index: 5; }
.node-card.is-focused { opacity: 1; z-index: 3; }
.node-card.is-dimmed { opacity: 0.18; }
.node-card.is-filtered-out { opacity: 0.08; pointer-events: none; }
.node-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.node-id { font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.kind-badge, .status-pill, .readiness-pill { font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 999px; text-transform: uppercase; letter-spacing: 0.03em; }
.kind-badge { background: var(--surface-2); color: var(--text-muted); border: 1px solid var(--border); }
.status-pill { margin-left: auto; }
.status-pill.status-open { background: rgba(148, 163, 184, 0.2); color: #cbd5e1; }
.status-pill.status-active { background: rgba(59, 130, 246, 0.22); color: #93c5fd; }
.status-pill.status-conditional { background: rgba(245, 158, 11, 0.22); color: #fcd34d; }
.status-pill.status-superseded { background: rgba(168, 85, 247, 0.2); color: #d8b4fe; }
.status-pill.status-proved { background: rgba(16, 185, 129, 0.22); color: #6ee7b7; }
.status-pill.status-refuted { background: rgba(239, 68, 68, 0.22); color: #fca5a5; }
.status-pill.status-abandoned { background: rgba(100, 116, 139, 0.24); color: #94a3b8; }
:root[data-theme="light"] .status-pill.status-open { color: #334155; }
:root[data-theme="light"] .status-pill.status-active { color: #1d4ed8; }
:root[data-theme="light"] .status-pill.status-conditional { color: #b45309; }
:root[data-theme="light"] .status-pill.status-superseded { color: #7e22ce; }
:root[data-theme="light"] .status-pill.status-proved { color: #047857; }
:root[data-theme="light"] .status-pill.status-refuted { color: #b91c1c; }
:root[data-theme="light"] .status-pill.status-abandoned { color: #475569; }
.readiness-pill { background: var(--surface-2); color: var(--text-muted); border: 1px solid var(--border); }
.node-statement { font-size: 12.5px; line-height: 1.42; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; }
.node-foot { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11px; color: var(--text-muted); margin-top: auto; }
.node-blocking { color: #fbbf24; font-weight: 600; }
.legend { position: absolute; left: 14px; bottom: 14px; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; box-shadow: var(--shadow); z-index: 15; min-width: 190px; }
.legend.is-collapsed { display: none; }
.legend-title { font-weight: 700; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); margin-bottom: 6px; }
.legend-row { display: flex; align-items: center; gap: 8px; font-size: 11.5px; margin: 4px 0; }
.drawer { position: absolute; top: 0; right: 0; bottom: 0; width: 440px; max-width: 92vw; background: var(--surface); border-left: 1px solid var(--border); box-shadow: -8px 0 28px rgba(2, 6, 23, 0.45); transform: translateX(100%); transition: transform 0.18s ease; z-index: 25; display: flex; flex-direction: column; }
.drawer.is-open { transform: translateX(0); }
.drawer-head { display: flex; align-items: center; gap: 8px; padding: 12px 16px; border-bottom: 1px solid var(--border); }
.drawer-close { margin-left: auto; }
.drawer-body { padding: 14px 16px 28px; overflow-y: auto; flex: 1; display: flex; flex-direction: column; gap: 14px; user-select: text; }
.drawer-section-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); margin: 0 0 6px; }
.kv-grid { display: grid; grid-template-columns: 110px 1fr; gap: 6px 10px; font-size: 12px; }
.kv-key { color: var(--text-muted); }
.box { background: var(--surface-2); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; line-height: 1.5; }
.box pre { overflow-x: auto; padding: 8px; border-radius: 6px; background: var(--bg); font-size: 11.5px; }
.box code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; }
.pm-math-display { overflow-x: auto; margin: 8px 0; }
.chip-list { display: flex; flex-wrap: wrap; gap: 6px; }
.jump-chip { padding: 3px 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text); font-size: 11.5px; cursor: pointer; }
.jump-chip:hover { border-color: var(--accent); }
.file-item { border: 1px solid var(--border); border-radius: 7px; padding: 8px 10px; background: var(--surface-2); margin-bottom: 8px; }
.file-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11.5px; }
.file-path { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 600; word-break: break-all; }
.file-preview { display: block; max-width: 100%; max-height: 220px; margin-top: 8px; border-radius: 6px; border: 1px solid var(--border); }
.empty-state { padding: 36px; text-align: center; color: var(--text-muted); }`;

export const VIEWER_CLIENT_JS = `(() => {
  const dataEl = document.getElementById('proof-map-data');
  if (!dataEl) return;
  const payload = JSON.parse(dataEl.textContent || '{}');
  const stage = document.getElementById('pm-stage');
  const viewport = document.getElementById('pm-viewport');
  const drawer = document.getElementById('pm-drawer');
  const drawerTitle = document.getElementById('pm-drawer-title');
  const drawerBody = document.getElementById('pm-drawer-body');
  const searchInput = document.getElementById('pm-search');
  const legend = document.getElementById('pm-legend');
  if (!stage || !viewport || !drawer || !drawerTitle || !drawerBody) return;

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const nodeById = new Map((payload.nodes || []).map((n) => [n.id, n]));
  const conflictsByNode = new Map();
  for (const c of payload.conflicts || []) {
    const list = conflictsByNode.get(c.nodeId) || [];
    list.push(c);
    conflictsByNode.set(c.nodeId, list);
  }
  const incidentEdges = new Map();
  for (const e of payload.edges || []) {
    if (!incidentEdges.has(e.source)) incidentEdges.set(e.source, []);
    if (!incidentEdges.has(e.target)) incidentEdges.set(e.target, []);
    incidentEdges.get(e.source).push(e);
    incidentEdges.get(e.target).push(e);
  }

  const cardEls = new Map();
  for (const el of document.querySelectorAll('.node-card')) {
    const id = el.getAttribute('data-node-id');
    if (id) cardEls.set(id, el);
  }
  const edgeEls = [...document.querySelectorAll('.edge')];
  const isolatedGroupEl = document.querySelector('.isolated-group');
  const goalScopeBtns = [...document.querySelectorAll('[data-goal-scope]')];
  const goalScopeSets = new Map();
  for (const [goalId, ids] of Object.entries(payload.goalScopes || {})) {
    if (Array.isArray(ids)) goalScopeSets.set(goalId, new Set(ids));
  }

  let tx = 24, ty = 24, scale = 1;
  let selectedId = null;
  let activeGoalId = null;
  const activeKinds = new Set();
  const activeStatuses = new Set();
  let query = '';

  const applyTransform = () => {
    viewport.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ')';
  };

  const fitView = () => {
    const rect = stage.getBoundingClientRect();
    const cw = payload.canvasWidth || 0;
    const ch = payload.canvasHeight || 0;
    if (cw <= 0 || ch <= 0 || rect.width <= 0 || rect.height <= 0) {
      tx = 24; ty = 24; scale = 1; applyTransform(); return;
    }
    const pad = 32;
    const sx = (rect.width - pad * 2) / cw;
    const sy = (rect.height - pad * 2) / ch;
    scale = Math.max(0.18, Math.min(1.15, Math.min(sx, sy)));
    tx = Math.round((rect.width - cw * scale) / 2);
    ty = Math.round((rect.height - ch * scale) / 2);
    applyTransform();
  };

  const fitToNodes = (visibleIds) => {
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      tx = 24; ty = 24; scale = 1; applyTransform(); return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let count = 0;
    for (const id of visibleIds) {
      const n = nodeById.get(id);
      if (!n) continue;
      if (n.x < minX) minX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.x + n.width > maxX) maxX = n.x + n.width;
      if (n.y + n.height > maxY) maxY = n.y + n.height;
      count += 1;
    }
    if (count === 0) {
      fitView();
      return;
    }
    const boxPad = 24;
    const bw = Math.max(1, (maxX - minX) + boxPad * 2);
    const bh = Math.max(1, (maxY - minY) + boxPad * 2);
    const stagePad = 32;
    const availW = Math.max(120, rect.width - stagePad * 2);
    const availH = Math.max(120, rect.height - stagePad * 2);
    scale = Math.max(0.18, Math.min(1.15, Math.min(availW / bw, availH / bh)));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    tx = Math.round(rect.width / 2 - cx * scale);
    ty = Math.round(rect.height / 2 - cy * scale);
    applyTransform();
  };

  const fitCurrentView = () => {
    if (activeGoalId === null) {
      fitView();
      return;
    }
    const visibleIds = [];
    for (const n of payload.nodes || []) {
      const el = cardEls.get(n.id);
      if (el && !el.classList.contains('is-filtered-out')) {
        visibleIds.push(n.id);
      }
    }
    if (visibleIds.length > 0) {
      fitToNodes(visibleIds);
    } else {
      fitToNodes(goalScopeSets.get(activeGoalId) || []);
    }
  };

  const centerOnNode = (id) => {
    const n = nodeById.get(id);
    if (!n) return;
    const rect = stage.getBoundingClientRect();
    const drawerW = drawer.classList.contains('is-open') ? Math.min(440, rect.width * 0.5) : 0;
    const availW = Math.max(200, rect.width - drawerW);
    tx = Math.round(availW / 2 - (n.x + n.width / 2) * scale);
    ty = Math.round(rect.height / 2 - (n.y + n.height / 2) * scale);
    applyTransform();
  };

  const clearFocus = () => {
    selectedId = null;
    for (const el of cardEls.values()) {
      el.classList.remove('is-selected', 'is-focused', 'is-dimmed');
    }
    for (const el of edgeEls) {
      el.classList.remove('is-focused', 'is-dimmed');
    }
    drawer.classList.remove('is-open');
    drawer.setAttribute('aria-hidden', 'true');
  };

  const applyFilters = () => {
    const scopeSet = activeGoalId !== null ? (goalScopeSets.get(activeGoalId) || new Set()) : null;
    const hiddenNodes = new Set();
    const visibleIds = [];
    let anyIsolatedVisible = false;
    for (const n of payload.nodes || []) {
      const goalOk = scopeSet === null || scopeSet.has(n.id);
      const kindOk = activeKinds.size === 0 || activeKinds.has(n.kind);
      const statusOk = activeStatuses.size === 0 || activeStatuses.has(n.effectiveStatus);
      const searchOk = query.length === 0 || n.searchText.includes(query);
      const visible = goalOk && kindOk && statusOk && searchOk;
      const el = cardEls.get(n.id);
      if (el) el.classList.toggle('is-filtered-out', !visible);
      if (!visible) {
        hiddenNodes.add(n.id);
      } else {
        visibleIds.push(n.id);
        if (n.isolated) anyIsolatedVisible = true;
      }
    }
    for (const el of edgeEls) {
      const src = el.getAttribute('data-source') || '';
      const tgt = el.getAttribute('data-target') || '';
      el.classList.toggle('is-filtered-out', hiddenNodes.has(src) || hiddenNodes.has(tgt));
    }
    if (isolatedGroupEl) {
      isolatedGroupEl.classList.toggle('is-filtered-out', !anyIsolatedVisible);
    }
    if (selectedId !== null && hiddenNodes.has(selectedId)) {
      clearFocus();
    }
    return visibleIds;
  };

  const renderDrawer = (n) => {
    drawerTitle.innerHTML = '<span class="node-id">' + esc(n.id) + '</span> <span class="kind-badge">' + esc(n.kind) + '</span>';
    const parts = [];
    const nodeConflicts = conflictsByNode.get(n.id) || [];
    if (nodeConflicts.length > 0) {
      parts.push('<div class="box" style="border-color:#ef4444"><strong>Epistemic conflict:</strong> proved and refuted simultaneously.</div>');
    }

    const statusLine = n.directStatus === n.effectiveStatus
      ? '<span class="status-pill status-' + esc(n.effectiveStatus) + '">' + esc(n.effectiveStatus) + '</span>'
      : '<span class="status-pill status-' + esc(n.directStatus) + '">' + esc(n.directStatus) + '</span> &rarr; <span class="status-pill status-' + esc(n.effectiveStatus) + '">' + esc(n.effectiveStatus) + '</span>';

    parts.push(
      '<div><div class="drawer-section-title">Status &amp; Propagation</div><div class="box kv-grid">' +
      '<div class="kv-key">Status</div><div>' + statusLine + '</div>' +
      '<div class="kv-key">Origin</div><div>' + esc(n.originLabel) + '</div>' +
      (n.readiness ? '<div class="kv-key">Readiness</div><div><span class="readiness-pill">' + esc(n.readiness) + '</span></div>' : '') +
      '<div class="kv-key">Workspace</div><div class="file-path">' + esc(n.workspaceRelDir) + '</div>' +
      '</div></div>'
    );

    parts.push('<div><div class="drawer-section-title">Statement</div><div class="box">' + n.statementHtml + '</div></div>');

    if (n.outcomeHtml) {
      parts.push('<div><div class="drawer-section-title">Outcome</div><div class="box">' + n.outcomeHtml + '</div></div>');
    }

    if (n.blockingNeeds && n.blockingNeeds.length > 0) {
      const chips = n.blockingNeeds.map((id) => '<button class="jump-chip" data-jump-node="' + esc(id) + '">' + esc(id) + '</button>').join('');
      parts.push('<div><div class="drawer-section-title">Blocking Needs</div><div class="chip-list">' + chips + '</div></div>');
    }

    const edges = incidentEdges.get(n.id) || [];
    if (edges.length > 0) {
      const chips = edges.map((e) => {
        const isOut = e.source === n.id;
        const peer = isOut ? e.target : e.source;
        const arrow = isOut ? '&rarr;' : '&larr;';
        return '<button class="jump-chip" data-jump-node="' + esc(peer) + '">' + esc(e.kind) + ' ' + arrow + ' ' + esc(peer) + '</button>';
      }).join('');
      parts.push('<div><div class="drawer-section-title">Connected Subgraph (' + edges.length + ')</div><div class="chip-list">' + chips + '</div></div>');
    }

    if (n.bodyHtml) {
      const secBar = (n.sections || []).length > 0
        ? '<div class="chip-list" style="margin-bottom:8px">' + n.sections.map((s) => '<span class="meta-pill">#' + esc(s.slug) + '</span>').join('') + '</div>'
        : '';
      parts.push('<div><div class="drawer-section-title">Notes &amp; Sections</div>' + secBar + '<div class="box">' + n.bodyHtml + '</div></div>');
    } else if (n.sections && n.sections.length > 0) {
      const secHtml = n.sections.map((s) => '<div class="box" style="margin-bottom:8px"><strong>' + esc(s.heading) + '</strong> <span class="meta-pill">#' + esc(s.slug) + '</span><div>' + s.bodyHtml + '</div></div>').join('');
      parts.push('<div><div class="drawer-section-title">Sections</div>' + secHtml + '</div>');
    }

    const fileChunks = [];
    for (const f of n.curatedFiles || []) {
      const stats = [f.exists ? 'present' : 'missing'];
      if (f.lineCount !== undefined) stats.push(f.lineCount + ' lines');
      if (f.sizeBytes !== undefined) stats.push(f.sizeBytes + ' B');
      const img = f.imageDataUri ? '<img class="file-preview" src="' + esc(f.imageDataUri) + '" alt="' + esc(f.path) + '">' : '';
      fileChunks.push(
        '<div class="file-item"><div class="file-meta"><span class="kind-badge">' + esc(f.kind) + '</span><span class="file-path">' + esc(f.path) + '</span><span class="meta-pill">' + esc(stats.join(' · ')) + '</span></div>' +
        '<div style="margin-top:4px;color:var(--text-muted)">' + esc(f.summary) + '</div>' + img + '</div>'
      );
    }
    for (const u of n.untrackedFiles || []) {
      const stats = [u.sizeBytes + ' B'];
      if (u.lineCount !== undefined) stats.unshift(u.lineCount + ' lines');
      fileChunks.push('<div class="file-item"><div class="file-meta"><span class="meta-pill">untracked</span><span class="file-path">' + esc(u.path) + '</span><span class="meta-pill">' + esc(stats.join(' · ')) + '</span></div></div>');
    }
    if (n.hiddenFilesCount > 0) {
      fileChunks.push('<div class="meta-pill">+' + esc(n.hiddenFilesCount) + ' additional files omitted</div>');
    }
    if (fileChunks.length > 0) {
      parts.push('<div><div class="drawer-section-title">Workspace Files</div>' + fileChunks.join('') + '</div>');
    }

    drawerBody.innerHTML = parts.join('');
    drawer.classList.add('is-open');
    drawer.setAttribute('aria-hidden', 'false');
  };

  const selectNode = (id, shouldCenter) => {
    const node = nodeById.get(id);
    if (!node) return;
    selectedId = id;
    const focusNodes = new Set([id]);
    const focusEdgeIds = new Set();
    for (const e of incidentEdges.get(id) || []) {
      focusEdgeIds.add(e.id);
      focusNodes.add(e.source);
      focusNodes.add(e.target);
    }
    for (const [nid, el] of cardEls.entries()) {
      el.classList.toggle('is-selected', nid === id);
      el.classList.toggle('is-focused', focusNodes.has(nid));
      el.classList.toggle('is-dimmed', !focusNodes.has(nid));
    }
    for (const el of edgeEls) {
      const eid = el.getAttribute('data-edge-id') || '';
      const active = focusEdgeIds.has(eid);
      el.classList.toggle('is-focused', active);
      el.classList.toggle('is-dimmed', !active);
    }
    renderDrawer(node);
    if (shouldCenter) centerOnNode(id);
  };

  for (const [id, el] of cardEls.entries()) {
    el.addEventListener('click', (e) => { e.stopPropagation(); selectNode(id, false); });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectNode(id, false); }
    });
  }

  document.addEventListener('click', (e) => {
    const jump = e.target instanceof Element ? e.target.closest('[data-jump-node]') : null;
    if (jump) {
      const targetId = jump.getAttribute('data-jump-node');
      if (targetId) selectNode(targetId, true);
    }
  });

  let panning = false, moved = false, startX = 0, startY = 0, startTx = 0, startTy = 0;
  stage.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest('.node-card, .drawer, .legend, button, input')) return;
    panning = true; moved = false; startX = e.clientX; startY = e.clientY; startTx = tx; startTy = ty;
    stage.classList.add('is-panning');
  });
  window.addEventListener('mousemove', (e) => {
    if (!panning) return;
    const dx = e.clientX - startX, dy = e.clientY - startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
    tx = startTx + dx; ty = startTy + dy;
    applyTransform();
  });
  window.addEventListener('mouseup', () => {
    if (!panning) return;
    panning = false;
    stage.classList.remove('is-panning');
    if (!moved && selectedId !== null) clearFocus();
  });

  stage.addEventListener('wheel', (e) => {
    if (e.target instanceof Element && e.target.closest('.drawer')) return;
    e.preventDefault();
    const rect = stage.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    const next = Math.max(0.15, Math.min(3.5, scale * factor));
    tx = mx - ((mx - tx) / scale) * next;
    ty = my - ((my - ty) / scale) * next;
    scale = next;
    applyTransform();
  }, { passive: false });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && selectedId !== null) clearFocus();
  });

  const updateGoalButtons = () => {
    for (const btn of goalScopeBtns) {
      const scope = btn.getAttribute('data-goal-scope');
      const active = activeGoalId === null ? scope === 'all' : scope === activeGoalId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  };

  for (const btn of goalScopeBtns) {
    btn.addEventListener('click', () => {
      const scope = btn.getAttribute('data-goal-scope');
      if (!scope) return;
      if (scope === 'all' || scope === activeGoalId) {
        activeGoalId = null;
      } else {
        activeGoalId = scope;
      }
      updateGoalButtons();
      const visibleIds = applyFilters();
      if (activeGoalId === null) {
        fitView();
      } else {
        fitToNodes(visibleIds);
      }
    });
  }

  for (const chip of document.querySelectorAll('[data-filter-kind]')) {
    chip.addEventListener('click', () => {
      const k = chip.getAttribute('data-filter-kind');
      if (!k) return;
      if (activeKinds.has(k)) activeKinds.delete(k); else activeKinds.add(k);
      chip.classList.toggle('is-active', activeKinds.has(k));
      applyFilters();
    });
  }
  for (const chip of document.querySelectorAll('[data-filter-status]')) {
    chip.addEventListener('click', () => {
      const s = chip.getAttribute('data-filter-status');
      if (!s) return;
      if (activeStatuses.has(s)) activeStatuses.delete(s); else activeStatuses.add(s);
      chip.classList.toggle('is-active', activeStatuses.has(s));
      applyFilters();
    });
  }

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      query = searchInput.value.trim().toLowerCase();
      applyFilters();
    });
  }

  const fitBtn = document.getElementById('pm-fit');
  if (fitBtn) fitBtn.addEventListener('click', fitCurrentView);
  const resetBtn = document.getElementById('pm-reset');
  if (resetBtn) resetBtn.addEventListener('click', () => {
    activeGoalId = null;
    activeKinds.clear(); activeStatuses.clear(); query = '';
    if (searchInput) searchInput.value = '';
    for (const c of document.querySelectorAll('[data-filter-kind].is-active, [data-filter-status].is-active')) {
      c.classList.remove('is-active');
    }
    updateGoalButtons();
    applyFilters(); clearFocus(); fitView();
  });
  const closeBtn = document.getElementById('pm-drawer-close');
  if (closeBtn) closeBtn.addEventListener('click', clearFocus);
  const legendBtn = document.getElementById('pm-legend-toggle');
  if (legendBtn && legend) legendBtn.addEventListener('click', () => legend.classList.toggle('is-collapsed'));

  const setTheme = (t) => {
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('proof-map-theme', t); } catch {}
  };
  try {
    const saved = localStorage.getItem('proof-map-theme');
    if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
  } catch {}
  const themeBtn = document.getElementById('pm-theme-toggle');
  if (themeBtn) themeBtn.addEventListener('click', () => {
    setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
  });

  fitView();
})();`;
