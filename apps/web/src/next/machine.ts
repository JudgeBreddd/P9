import { noLocal } from "./keys.mjs"

// The machine a desktop window works on, as main's p9:server answers with no arguments: host, the remote in use (null:
// this computer); self, this computer's hostname; names, the names chosen in Settings > Remote Connect ('' for this computer).
export type Machine = {
  host: string | null; last?: string | null; connected?: boolean; remotes?: string[]; hosts?: string[]
  self?: string; names?: Record<string, string>
}

export const remoteHosts = (m: Machine | null) =>
  [...new Set([m?.host, m?.last, ...(m?.remotes ?? []), ...(m?.hosts ?? [])])].filter((h): h is string => !!h)

// The name chosen for a machine, else "". Own string entries only: a host may be "constructor" or "__proto__".
export const chosenName = (m: Machine | null, host: string) => {
  const n = m?.names && Object.hasOwn(m.names, host) ? m.names[host] : ""
  return typeof n === "string" ? n : ""
}

// One machine's name: the one chosen, else its hostname (this computer's) or its host.
export const machineName = (m: Machine | null, host: string) => chosenName(m, host) || (host === "" ? m?.self ?? "" : host)

export const displayMachineName = (m: { local?: boolean; name: string } | undefined, desktop: Machine | null) => {
  const host = desktop?.host ?? ""
  const name = m?.local ? chosenName(desktop, host) || (m.name === "This computer" ? machineName(desktop, host) : m.name) : m?.name
  return name && name !== "This computer" ? name.replace(/\..*\.ts\.net$/i, "") || undefined : undefined
}

// The Workspace card's machine line: the remote in use by its name, else "This computer (<its name>)".
export const machineLine = (m: Machine) => m.host ? machineName(m, m.host) : noLocal() ? "No machine yet" : machineName(m, "") ? `This computer (${machineName(m, "")})` : "This computer"
