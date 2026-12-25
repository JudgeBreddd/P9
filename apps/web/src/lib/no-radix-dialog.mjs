// cmdk brings Radix's dialog for its own Command.Dialog, which P9 never draws (ours is components/ui/dialog.tsx).
const none = () => { throw new Error('cmdk\'s own dialog is left out of P9: use CommandDialog from components/ui/command'); };
export { none as Root, none as Portal, none as Overlay, none as Content };
