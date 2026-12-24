// What every route shares: the JSON body, the answer, and the routes that only check a body or pass it on.
import { object } from '../desktop/route.mjs';

export const json = async (c) => {
  if (c.req.header('content-type') !== 'application/json') throw new Error('json-required');
  return c.req.json();
};
export const reply = (c, { status, ...result }) => c.json(result, status);
export const refused = (c, error = 'request-refused', status = 400) => c.json({ error }, status);
// A body that names only these fields, each passing its check (route.mjs).
export const fits = (body, fields) => object(body) && Object.keys(body).every((key) => Object.hasOwn(fields, key))
  && Object.entries(fields).every(([key, ok]) => ok(body[key]));
// A route that takes such a body, or refuses it before anything runs.
export const takes = (fields, run) => async (c) => { const body = await json(c); return fits(body, fields) ? run(c, body) : refused(c); };
// What a route hands on, each read from the request; soft: the body, or null when there is none to read.
export const id = (c) => c.req.param('id');
export const param = (name) => (c) => c.req.param(name);
export const query = (name) => (c) => c.req.query(name);
export const soft = (c) => json(c).catch(() => null);
// A route that hands those parts on, in order, and sends back what comes of it.
export const call = (run, ...parts) => async (c) => {
  const given = [];
  for (const part of parts) given.push(await part(c));
  return reply(c, await run(...given));
};
export const send = (run) => call(run, json);
export const askFor = (run) => call(run, id);
export const sendTo = (run) => call(run, id, json);
// A refusal is thrown from anywhere in a call and is that call's answer: { status, error, ...extra }.
export class Refusal extends Error { constructor(answer) { super(answer.error); this.answer = answer; } }
export const refuse = (status, error, extra) => { throw new Refusal({ status, error, ...extra }); };
// For a catch: what a refusal means there; any other error passes through.
export const onRefusal = (meaning) => (error) => { if (error instanceof Refusal) return meaning(error.answer); throw error; };
export const refusal = onRefusal((answer) => answer);
// These calls, each answering its refusals; done: what a finished call's result becomes.
export const answering = (calls, done) => Object.fromEntries(Object.entries(calls).map(([name, call]) => [name, (...args) => call(...args).then(done, refusal)]));
