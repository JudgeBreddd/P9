import * as React from "react"

// What view-frame.tsx keeps a view's state in, for as long as its tab or card is open. Their own file: the first load needs
// these two only, not the views.
export const Tab = React.createContext<Map<string, unknown> | null>(null)
export const useTabStore = () => React.useContext(Tab)

export const Held = React.createContext<Map<string, unknown> | null>(null)
/** The same keeping for a card that is drawn in another place at another width: not a tab, so its look stays its own. */
export const KeepState = Held.Provider
