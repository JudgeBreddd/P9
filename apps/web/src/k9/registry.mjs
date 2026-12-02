// K9's widget registry. A widget type is a plain object, so it unit-tests without a DOM:
//   { type, label, instances(overview) -> [{ key, place?, size?, ...own }], render(instance, overview, view) -> HTML string,
//     mount?(tileEl, instance, ctx) -> stop() }   ctx: { bridge, framePage, view, onLevel?, onHeight? }.
// view (views.mjs): 'min' = one line (data.mjs minLine: icon, title, the key number), 'norm' = the tile, 'exp' = all of it. mount fills in what needs the bridge
//     (a data tile's answer, a card's frame) after render; stop() runs when the tile leaves the board.
// key is unique and stable across reloads (the saved layout is keyed by it). render must escape everything it prints.
const types = new Map();

export function register(t) {
  if (!t || typeof t.type !== 'string' || typeof t.instances !== 'function' || typeof t.render !== 'function')
    throw new Error('a widget needs type, instances() and render()');
  types.set(t.type, t);
  return t;
}

export const instancesOf = (data) => [...types.values()].flatMap((t) => t.instances(data).map((i) => ({ ...i, type: t.type })));

export const renderInstance = (inst, data, view = 'norm') => types.get(inst.type).render(inst, data, view);

// After render: a widget with live content fills it in. Returns a stop function (never throws: a broken widget only says so).
export function mountInstance(el, inst, ctx) {
  const m = types.get(inst.type)?.mount;
  if (typeof m !== 'function') return () => {};
  try { const stop = m(el, inst, ctx); return typeof stop === 'function' ? stop : () => {}; } catch { return () => {}; }
}
