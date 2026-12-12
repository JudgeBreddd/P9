// The machine a desktop window works on, as main's p9:server answers with no arguments: host, the remote in use (null:
// this computer); self, this computer's hostname; names, the names chosen in Settings > Remote Connect ('' for this computer).
export type Machine = {
  host: string | null; last?: string | null; connected?: boolean; remotes?: string[]; hosts?: string[]
  self?: string; names?: Record<string, string>
}

// One machine's name: the one chosen, else its hostname (this computer's) or its host.
export const machineName = (m: Machine | null, host: string) => m?.names?.[host] || (host === "" ? m?.self ?? "" : host)

// The Workspace card's machine line: the remote in use by its name, else "This computer (<its name>)".
export const machineLine = (m: Machine) => m.host ? machineName(m, m.host) : machineName(m, "") ? `This computer (${machineName(m, "")})` : "This computer"
