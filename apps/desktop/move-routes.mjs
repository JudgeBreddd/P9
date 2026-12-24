// Send to server, carried by the page between two linked machines (next/carry.mjs): the first four go to the machine the chat
// is on, the last three to the one it goes to. The daemons check every field again. Its own module, beside chatRoutes, so a
// phone's /next loads it only when a chat is sent (phone-chat.mjs); NEXT_ACTIONS still names each one.
import { uuid } from './chat-routes.mjs';

export const moveRoutes = {
  moveState: ({ id: chat, carry }) => uuid(chat) && (carry === undefined || uuid(carry)) && ['GET', `/chat/${chat}/move${carry ? '?carry=' + carry : ''}`],
  moveAway: ({ id: chat, to }) => uuid(chat) && uuid(to?.machineId) && typeof to.name === 'string' && ['POST', `/chat/${chat}/send-away`, { to: { machineId: to.machineId, name: to.name } }],
  movePart: ({ id: chat, move, kind, offset, size }) => uuid(chat) && uuid(move) && ['transcript', 'events'].includes(kind) && Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(size) && ['GET', `/chat/${chat}/move-part?kind=${kind}&offset=${offset}&move=${move}&size=${size}`],
  moveDone: ({ id: chat, move, ok, dead, message }) => uuid(chat) && uuid(move) && typeof ok === 'boolean' && ['POST', `/chat/${chat}/moved`, { move, ok, ...(dead === true && { dead }), ...(message !== undefined && { message }) }],
  movePut: ({ id: chat, move, kind, offset, data }) => uuid(chat) && uuid(move) && typeof data === 'string' && ['POST', `/chat-import/${chat}/part`, { move, kind, offset, data }],
  moveCancel: ({ id: chat, move }) => uuid(chat) && uuid(move) && ['POST', `/chat-import/${chat}/cancel`, { move }],
  moveLand: ({ id: chat, ...manifest }) => uuid(chat) && uuid(manifest.move) && ['POST', `/chat-import/${chat}`, manifest],
};
