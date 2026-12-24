// One window action as a line: the daemon route it names and what each field must be. The daemon checks every field again.
export const text = (value) => typeof value === 'string';
export const matching = (pattern) => (value) => text(value) && pattern.test(value);
export const uuid = matching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
export const digest = matching(/^[0-9a-f]{64}$/);
export const flag = (value) => typeof value === 'boolean';
export const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
export const count = (value) => Number.isSafeInteger(value) && value >= 0;
export const pixels = (value) => count(value) && value <= 100000; // a place or size in the window
const SIDES = ['x', 'y', 'width', 'height'];
export const isPlace = (value) => SIDES.every((side) => pixels(value[side]));
// A place the page measured in its own zoomed CSS pixels, in window pixels.
export const placed = (place, zoom) => Object.fromEntries(SIDES.map((side) => [side, Math.round(place[side] * zoom)]));
export const upTo = (max) => (value) => text(value) && value.length <= max;
export const oneOf = (...values) => (value) => values.includes(value);
export const yes = oneOf(true);
export const orNull = (check) => (value) => value === null || check(value);
export const maybe = (check) => (value) => value === undefined || check(value);
export const listOf = (check, max = Infinity) => (value) => Array.isArray(value) && value.length <= max && value.every(check);

// makeRoute(id)('POST /chat/:id/pin', { on: flag }): a function of the page's payload that answers [method, path, body], or
// false when a field is missing, wrong or not named. :names fill the path and are ids unless fields says otherwise; the rest
// is the query of a GET or DELETE (true is written 1), else the body. fields null: whatever else is sent goes on unchecked.
export const makeRoute = (id = uuid) => (to, fields = {}) => {
  const [method, path] = to.split(' ');
  const checks = { ...Object.fromEntries([...path.matchAll(/:(\w+)/g)].map(([, name]) => [name, id])), ...fields };
  return (payload) => {
    const body = { ...payload };
    if (fields && !Object.keys(body).every((key) => Object.hasOwn(checks, key)) || !Object.entries(checks).every(([key, ok]) => ok(body[key]))) return false;
    const filled = path.replace(/:(\w+)/g, (_, name) => { const value = body[name]; delete body[name]; return value; });
    const sent = Object.entries(body).filter(([, value]) => value !== undefined);
    if (method !== 'GET' && method !== 'DELETE') return [method, filled, Object.fromEntries(sent)];
    return [method, filled + (sent.length ? '?' + new URLSearchParams(sent.map(([key, value]) => [key, flag(value) ? Number(value) : value])) : '')];
  };
};
// A setting: {} reads it, anything else saves it.
export const readOrSave = (path) => (body) => (Object.keys(body).length ? ['POST', path, body] : ['GET', path]);
