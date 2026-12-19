// A swipe right from the left edge: it starts within EDGE px of the edge and goes at least FAR px right, more sideways
// than up or down. Touch only; a mouse drag is never one.
const EDGE = 24, FAR = 60
export const fromEdge = (x) => x <= EDGE
export const isEdgeSwipe = (start, end) => fromEdge(start.x) && end.x - start.x >= FAR && Math.abs(end.y - start.y) < end.x - start.x
