import { noLocal } from "./keys.mjs"

// The desktop window's bridge (apps/desktop/preload.cjs); a phone or a browser has none.
declare global { interface Window { p9?: any } }

// The machine a desktop window works on, as main's p9:server answers with no arguments: host, the remote in use (null:
// this computer); self, this computer's hostname; names, the names chosen in Settings > Remote Connect ('' for this computer).
export type Machine = {
  host: string | null; last?: string | null; connected?: boolean; remotes?: string[]; hosts?: string[]
  self?: string; names?: Record<string, string>
}

// The name chosen for a machine, else "". Own string entries only: a host may be "constructor" or "__proto__".
export const chosenName = (m: Machine | null, host: string) => {
  const n = m?.names && Object.hasOwn(m.names, host) ? m.names[host] : ""
  return typeof n === "string" ? n : ""
}

// One machine's name: the one chosen, else its hostname (this computer's) or its host.
export const machineName = (m: Machine | null, host: string) => chosenName(m, host) || (host === "" ? m?.self ?? "" : host)

// The Workspace card's machine line: the remote in use by its name, else "This computer (<its name>)".
export const machineLine = (m: Machine) => m.host ? machineName(m, m.host) : noLocal() ? "No machine yet" : machineName(m, "") ? `This computer (${machineName(m, "")})` : "This computer"
