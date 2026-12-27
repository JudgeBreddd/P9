// A count with its word: 1 chat, 1,187 chats.
export const plural = (n, one, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
