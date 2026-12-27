// "Add this machine to my others" (Settings > Your machines), pressed on the new machine. One press turns its private address
// on, finds P9 on another of the user's computers and asks it. The code then waits for a yes on any machine already in that
// group (machine-links.mjs askToLink finishes it, link-group.mjs links the rest).
import { tailnet as listTailnet } from './tailnet.mjs';

const REACH_MS = 90_000; // Tailscale fetches this machine's certificate on the first call, which can take a minute or more
const RETRY_MS = 3000;
const STEPS = new Set(['no-tailscale', 'tailscale-off', 'no-certificates', 'no-operator', 'serve-denied']);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });

export function createAddMachine({ links, address, tailnet = listTailnet, reachMs = REACH_MS, retryMs = RETRY_MS }) {
  let state = { phase: 'idle' }, run = 0;

  // The user's other computers where a P9 answers and that are not linked yet.
  const others = async () => {
    const { machines, error } = await tailnet(), linked = new Set([...links.activeOrigins()].map((origin) => new URL(origin).hostname));
    const online = machines.filter((m) => m.online && !linked.has(m.address));
    const found = await Promise.all(online.map(async (m) => ({ name: m.name, address: m.address, origin: await links.findP9('https://' + m.address) })));
    return { error, linked: machines.some((m) => linked.has(m.address)), silent: online.map((m) => m.name), found: found.filter((m) => m.origin) };
  };

  async function go(mine, to, by) {
    const set = (next) => { if (mine === run) state = next; }, live = () => mine === run;
    set({ phase: 'address' });
    const now = await address.state(), on = now.on && !now.error ? now : await address.on();
    if (!live()) return;
    if (!on.on || !on.origin || on.error) return set({ phase: STEPS.has(on.error) ? 'step' : 'failed', error: on.error ?? 'address-failed', link: on.link, command: on.command });
    // The others call this machine back at its address, so it has to answer before they are asked. A name this machine itself
    // cannot look up says nothing about them.
    for (const end = Date.now() + reachMs; ;) {
      const answer = await links.reach(on.origin);
      if (!live()) return;
      if (answer !== 'silent') break;
      if (Date.now() > end) return set({ phase: 'failed', error: 'address-slow' });
      await sleep(retryMs);
    }
    set({ phase: 'looking' });
    const { found, silent, linked, error } = await others();
    if (!live()) return;
    if (error) return set({ phase: 'step', error });
    const first = to ? found.find((m) => m.address === to) : found[0];
    if (!first) return set({ phase: 'failed', error: linked && !silent.length ? 'all-linked' : 'none-found', names: silent });
    set({ phase: 'asking', on: first.name });
    const asked = await links.askToLink(first.origin, by);
    if (!live()) { if (asked.requestId) await links.cancelRequest(asked.requestId); return; }
    if (asked.status !== 201) return set({ phase: 'failed', error: asked.error ?? 'link-request-failed', on: first.name });
    set({ phase: 'waiting', on: first.name, id: asked.requestId, code: asked.code, machineId: asked.peerMachineId, others: found.filter((m) => m !== first).map(({ name, address: at }) => ({ name, address: at })) });
  }

  return {
    state() {
      if (state.phase === 'waiting') {
        const outcome = links.outcome(state.id);
        // The request itself is forgotten after ten minutes; the link is what counts.
        if (outcome === 'linked' || links.isLinkActive(state.machineId)) state = { phase: 'done', on: state.on, machineId: state.machineId };
        else if (outcome !== 'waiting') state = { phase: 'failed', error: outcome, on: state.on };
      }
      return { status: 200, ...state };
    },
    // to: another of the found computers. Pressed again, it starts over.
    async start(body, by) {
      const { to, ...extra } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      if (Object.keys(extra).length || (to !== undefined && typeof to !== 'string')) return { status: 400, error: 'request-refused' };
      if (['address', 'looking', 'asking'].includes(this.state().phase)) return { status: 409, error: 'busy' };
      await this.cancel();
      const mine = ++run;
      state = { phase: 'address' };
      go(mine, to, by).catch((error) => {
        console.error(JSON.stringify({ event: 'P9_ADD_FAILED', phase: state.phase, code: String(error?.code ?? error?.name).slice(0, 40) }));
        if (mine === run) state = { phase: 'failed', error: 'link-request-failed' };
      });
      return { status: 202, ...state };
    },
    async cancel() {
      const { phase, id } = this.state();
      run++;
      if (phase === 'waiting') await links.cancelRequest(id);
      state = { phase: 'idle' };
      return { status: 200, ...state };
    },
    // For the setup screen's one line: is there another P9 to add this one to?
    async nearby() { const { found } = await others(); return { status: 200, names: links.listPeers().length ? [] : found.map((m) => m.name) }; },
  };
}
