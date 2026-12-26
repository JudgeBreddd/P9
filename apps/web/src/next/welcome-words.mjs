// The words an empty chat opens with, picked by the day, the hour and the chat, from a built-in list. {n} takes ", Name", or
// nothing when Settings has no name.
const DAYS = { '1-1': 'Happy New Year{n}', '10-31': 'Happy Halloween{n}', '12-24': 'Merry Christmas{n}', '12-25': 'Merry Christmas{n}' };
const ANY = ['Back at it{n}?', 'What are we working on today{n}?', 'What are we building today{n}?', 'Where should we start{n}?', 'What should we tackle first{n}?'];
const hello = (h) => h < 5 || h >= 22 ? 'Up late{n}?' : `Good ${h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'}{n}`;

export function welcomeWords(at, name, seed) {
  // The hour's line is in the list as often as all the others together.
  const list = [...ANY, ...ANY.map(() => hello(at.getHours()))];
  const pick = [...seed].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % list.length;
  return (DAYS[`${at.getMonth() + 1}-${at.getDate()}`] ?? list[pick]).replace('{n}', () => name ? ', ' + name : '');
}
