// Compare two sketches using the same execution engine as the simulator.
import { resolve, dirname, basename } from 'node:path';
import { readFileSync } from 'node:fs';
import { Session } from '../../packages/session/dist/index.js';
import { loadModel } from '../../packages/cli/dist/model.js';
const string = x => typeof x === 'string' && x.length > 0;
const validStep = s =>
  string(s) ||
  (s &&
    typeof s === 'object' &&
    (s.back === true
      ? Object.keys(s).length === 1
      : string(s.action) &&
        (s.branch === undefined || string(s.branch)) &&
        Object.keys(s).every(k => ['action', 'branch'].includes(k))));
const stepOf = s => (string(s) ? { action: s } : s);
const key = s => JSON.stringify(s.back ? [] : [s.action, s.branch ?? null]);
export const label = s => (s.back ? '↩ 組込み back' : s.action + (s.branch ? ' [' + s.branch + ']' : ''));
export const route = steps => (steps.length ? steps.map(s => label(stepOf(s))).join(' → ') : '起点');
export const place = loc => [loc.component, loc.variant].filter(Boolean).join(' / ');
export const statusName = {
  enabled: '有効',
  disabled: '無効',
  missing: '操作なし',
  ambiguous: '同名が複数',
  unresolved: '判定不能',
  branch: '分岐が異なる',
};

export function readConfig(file) {
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  validate(cfg);
  return { ...cfg, models: cfg.models.map(f => resolve(dirname(file), f)) };
}
function validate(c) {
  if (!Array.isArray(c?.models) || c.models.length !== 2 || !c.models.every(string))
    throw Error('models に2案のファイル名を指定してください');
  if (c.labels !== undefined && (!Array.isArray(c.labels) || c.labels.length !== 2 || !c.labels.every(string)))
    throw Error('labels には2案の表示名を指定してください');
  for (const name of ['title', 'caption'])
    if (c[name] !== undefined && !string(c[name])) throw Error(name + ' には文字列を指定してください');
  if (!Array.isArray(c.after) || !c.after.every(validStep) || !string(c.action))
    throw Error('after と action の形式を確認してください');
  if (
    !string(c.state?.component) ||
    !string(c.state.variant) ||
    (c.state.module !== undefined && !string(c.state.module))
  )
    throw Error('state に共有部品と状態を指定してください');
  for (const [k, min] of [
    ['depth', 0],
    ['budget', 1],
  ])
    if (!Number.isSafeInteger(c[k]) || c[k] < min) throw Error(k + ' の値を確認してください');
}
function prepare(file, state, record = false) {
  const m = loadModel(file);
  for (const [mod, diags] of m.diagnostics)
    for (const d of diags) if (d.severity === 'error') throw Error(mod + ' ' + d.code + ' ' + d.message);
  const session = new Session(m.documents, m.entryModule, m.modulePaths, record ? m.metadata : null);
  const candidates = session
    .query({ select: ['state'] })
    .data.state.sharedVariants.filter(
      x =>
        x.component === state.component &&
        (!state.module || x.module === (state.module === '@entry' ? m.entryModule : state.module))
    );
  if (candidates.length !== 1) throw Error(basename(file) + ' 共有部品を一意に指定できません ' + state.component);
  const mod = candidates[0].module;
  const comp = m.documents.get(mod).components.find(c => c.name === state.component);
  if (!comp.variants.some(v => v.name === state.variant))
    throw Error(basename(file) + ' 未定義の状態 ' + state.variant);
  return {
    session,
    mod,
    meta: {
      name: basename(file),
      entry: m.entryModule,
      modelId: m.metadata.modelId,
      engine: m.metadata.engineVersion,
    },
  };
}
function groups(actions) {
  const byName = new Map();
  for (const a of actions.items) {
    if (!byName.has(a.actionText)) byName.set(a.actionText, []);
    byName.get(a.actionText).push(a);
  }
  return byName;
}
const detail = (session, handle) => session.query({ select: ['action'], handle }).data.action;
function dispatch(session, step) {
  const { actions } = session.query({ select: ['actions'] }).data;
  let item;
  if (step.back) item = actions.controls.back;
  else {
    const hits = actions.items.filter(a => a.actionText === step.action);
    if (hits.length !== 1) throw Error((hits.length ? '同名操作が複数' : '操作なし') + ' ' + label(step));
    item = hits[0];
    if (detail(session, item.handle).gate?.unresolved) throw Error('判定不能 ' + label(step));
  }
  if (!item.enabled) throw Error('無効 ' + label(step));
  const branch = item.branches?.find(b => b.label === step.branch);
  if (!branch && (step.branch !== undefined || item.branches?.length))
    throw Error(
      '分岐を指定してください ' + label(step) + ' 候補 ' + (item.branches?.map(b => b.label).join('、') || 'なし')
    );
  return session.dispatch({ handle: item.handle, branch: branch?.id }).receipt;
}
function play(p, steps) {
  const effects = [],
    diagnostics = [];
  for (const [i, step] of steps.entries()) {
    try {
      const receipt = dispatch(p.session, step);
      for (const { text } of receipt.effects) effects.push({ step: i + 1, text });
      for (const { diagnostic } of receipt.diagnostics)
        diagnostics.push({ step: i + 1, code: diagnostic.code, message: diagnostic.message });
    } catch (err) {
      throw Error(p.meta.name + ' ' + (i + 1) + '手目 ' + err.message);
    }
  }
  return { effects, diagnostics };
}
function observe(p, c, path) {
  const { session } = p;
  session.reset();
  const notes = play(p, [...c.after.map(stepOf), ...path]);
  const { summary, data } = session.query({ select: ['state', 'actions'] });
  const value = data.state.sharedVariants.find(x => x.module === p.mod && x.component === c.state.component).variant;
  const actions = [],
    choices = [];
  for (const [action, items] of groups(data.actions)) {
    const definitions = items.map(i => detail(session, i.handle));
    const status =
      items.length > 1
        ? 'ambiguous'
        : definitions[0].gate?.unresolved
          ? 'unresolved'
          : items[0].enabled
            ? 'enabled'
            : 'disabled';
    const branches = items.length === 1 ? items[0].branches.map(b => b.label) : [];
    actions.push({
      action,
      status,
      branches,
      sources: definitions.map(d => ({
        module: d.source.module,
        line: d.source.span.line,
        host: d.host.component,
        root: d.placement.root,
        path: d.placement.path,
      })),
    });
    if (status === 'enabled') {
      if (!branches.length) choices.push({ action });
      for (const branch of branches) choices.push({ action, branch });
    }
  }
  const back = data.actions.controls.back.enabled;
  if (back) choices.push({ back: true });
  return {
    view: {
      location: summary.location,
      value,
      status: actions.find(a => a.action === c.action)?.status ?? 'missing',
      actions,
      back,
      ...notes,
    },
    choices,
  };
}
function changes([a, b]) {
  if (!a || !b) return [];
  const read = (v, name) => {
    const item = v.actions.find(x => x.action === name);
    return item ? { status: item.status, branches: [...item.branches].sort() } : { status: 'missing', branches: [] };
  };
  const result = [];
  for (const action of new Set([...a.actions, ...b.actions].map(x => x.action))) {
    const sides = [read(a, action), read(b, action)];
    if (JSON.stringify(sides[0]) !== JSON.stringify(sides[1])) result.push({ action, sides });
  }
  if (a.back !== b.back)
    result.push({ back: true, sides: [a, b].map(v => ({ status: v.back ? 'enabled' : 'disabled', branches: [] })) });
  return result;
}

function blocked(row, side, step) {
  if (row.blocks[side]) return row.blocks[side];
  const a = row.views[side].actions.find(x => x.action === step.action);
  const reason = step.back ? 'disabled' : !a ? 'missing' : a.status === 'enabled' ? 'branch' : a.status;
  return { at: row.id, step, reason };
}
function arrived(views, prepared) {
  if (!views.every(Boolean)) return null;
  const ids = views.map(({ location: l }, i) =>
    JSON.stringify([l.module === prepared[i].meta.entry ? null : l.module, l.component, l.variant])
  );
  return ids[0] !== ids[1];
}
// Keep different paths to the same display. Their stacks or suspended frames may differ.
export function scan(c) {
  validate(c);
  const prepared = c.models.map(f => prepare(f, c.state));
  const rows = [],
    omissions = [],
    queue = [{ parent: null, path: [], sides: [true, true] }];
  let truncated = false;
  for (let id = 0; id < queue.length; id++) {
    const { path, parent, sides } = queue[id];
    const pair = prepared.map((p, i) => (sides[i] ? observe(p, c, path) : null));
    const views = pair.map(r => r?.view ?? null);
    const blocks = views.map((v, i) => (v ? null : blocked(rows[parent], i, path.at(-1))));
    const row = {
      id,
      parent,
      path,
      views,
      changes: changes(views),
      blocks,
      arrivalsDiffer: arrived(views, prepared),
    };
    rows.push(row);
    const next = new Map();
    pair.forEach((r, i) => {
      if (!r) return;
      for (const { action, status } of r.view.actions) {
        if (status === 'unresolved' || status === 'ambiguous') omissions.push({ id, side: i, action, status });
      }
      if (path.length >= c.depth) return;
      for (const step of r.choices) {
        const k = key(step);
        if (!next.has(k)) next.set(k, { parent: id, path: [...path, step], sides: [false, false] });
        next.get(k).sides[i] = true;
      }
    });
    for (const child of next.values()) {
      if (queue.length >= c.budget) {
        truncated = true;
        break;
      }
      queue.push(child);
    }
  }
  const { title, caption, labels, after, action, state, depth, budget } = c;
  return {
    title,
    caption,
    labels,
    after,
    action,
    state,
    depth,
    budget,
    models: prepared.map(p => p.meta),
    rows,
    truncated,
    omissions,
  };
}
export async function scenario(c, index, path) {
  validate(c);
  const p = prepare(c.models[index], c.state, true);
  play(p, [...c.after.map(stepOf), ...path]);
  return p.session.exportScenario();
}

// A shortest example per model, place and status. Only group the presentation,
// never merge the underlying paths. Recovery is relative to that exact occurrence.
export function summarize(s) {
  const used = s.after.some(step => stepOf(step).action === s.action);
  const observed = [used, used],
    seen = new Set(),
    risks = [],
    differences = [];
  const target = s.state.variant;
  const index = s.rows.map(() => [null, null]);
  for (const r of s.rows) {
    if (r.changes.length) differences.push(r.id);
    r.views.forEach((v, side) => {
      if (!v) return;
      if (v.status !== 'missing') observed[side] = true;
      if (v.value !== target) return;
      if (v.status === 'enabled') index[r.id][side] = r.id;
      if (!['disabled', 'missing'].includes(v.status)) return;
      const opened = (r.path.at(-1) ?? stepOf(s.after.at(-1)))?.action === s.action;
      const { module, component, variant } = v.location;
      const signature = JSON.stringify([side, module, component, variant, v.status, opened]);
      if (seen.has(signature)) return;
      seen.add(signature);
      risks.push({ side, id: r.id, opened, recovery: null });
    });
  }
  // Work backwards through the path tree to find the closest available descendant
  // whose completed steps all retain the watched value. Ties follow scan order.
  for (let n = s.rows.length - 1; n > 0; n--) {
    const { parent } = s.rows[n];
    for (const side of [0, 1]) {
      const found = index[n][side],
        best = index[parent][side];
      if (found === null || s.rows[parent].views[side]?.value !== target) continue;
      if (best === null || found < best) index[parent][side] = found;
    }
  }
  for (const x of risks) x.recovery = index[x.id][x.side];
  return { risks, differences, observed };
}
