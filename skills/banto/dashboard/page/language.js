// The chosen language and its words.
import { MESSAGES } from './messages.js';
import { STORAGE } from './product.js';

export const preference = (key, value) => {
  try {
    if (value !== undefined) localStorage.setItem(key, value);
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const browserLanguages = navigator.languages?.length ? navigator.languages : [navigator.language ?? 'en'];
const chosen = preference(STORAGE.lang);
export const LANG = Object.hasOwn(MESSAGES, chosen ?? '') ? chosen : /^ja\b/i.test(browserLanguages[0]) ? 'ja' : 'en';
// English keeps the reader's regional date and time style (en-GB and so on).
export const LOCALE = LANG === 'ja' ? 'ja-JP' : browserLanguages.find((l) => /^en\b/i.test(l)) ?? 'en-US';
export const t = MESSAGES[LANG];
