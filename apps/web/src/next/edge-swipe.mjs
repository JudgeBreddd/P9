// A swipe right that opens the Chats list: it starts in the left half of the screen but not in the outer EDGE px, and goes
// at least FAR px right, more sideways than up or down. The outer strip is iOS Safari's own Back swipe, which the page
// cannot stop (Back opens the list too, NextApp's popstate). Touch only; a mouse drag is never one.
const EDGE = 20, FAR = 60
export const fromEdge = (x, width) => x > EDGE && x <= width / 2
export const isEdgeSwipe = (start, end, width) => fromEdge(start.x, width) && end.x - start.x >= FAR && Math.abs(end.y - start.y) < end.x - start.x
