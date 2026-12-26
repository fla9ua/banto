// Browser notifications.
import { $, icon } from './base.js';
import { stuckText } from './format.js';
import { preference, t } from './language.js';
import { state } from './main.js';
import { hitText } from './quota.js';
import { STORAGE } from './product.js';

let seenAlerts = null;
let wantNotify = preference(STORAGE.notify) === 'on';
const notifying = () => wantNotify && 'Notification' in window && Notification.permission === 'granted';
export function renderNotify() {
  const button = $('notify');
  button.hidden = !('Notification' in window);
  if (button.hidden) return;
  const denied = Notification.permission === 'denied';
  button.disabled = denied;
  button.title = denied ? t.notifyBlocked : '';
  button.replaceChildren(icon('bell'), denied ? t.notifyDenied : notifying() ? t.notifyOn : t.notifyOff);
}
export async function switchNotify() {
  if (notifying()) wantNotify = false;
  else wantNotify = (await Notification.requestPermission()) === 'granted';
  preference(STORAGE.notify, wantNotify ? 'on' : 'off');
  renderNotify();
}
function show(title, body, key) {
  try {
    new Notification(`${title} (${state.repo})`, { body, tag: `${state.repo} ${key}` });
  } catch {
    // A browser that cannot show notifications this way.
  }
}
// Alerts present when the page opened are not announced; each later one is announced once.
export function notifyNew() {
  if (!state.ready) return;
  const keys = new Set(state.alerts.map((a) => a.key));
  if (!seenAlerts) {
    seenAlerts = keys;
    return;
  }
  for (const a of state.alerts) {
    if (seenAlerts.has(a.key)) continue;
    seenAlerts.add(a.key);
    if (!notifying()) continue;
    const body = a.kind === 'limit' ? hitText(a) : a.kind === 'owner' ? `#${a.n} ${a.title}` : a.kind === 'ci' ? t.alertCi(a.n, a.pr) : t.alertStall(a.n, stuckText(a.stuck));
    show(t.alert[a.kind], body, a.key);
  }
  // Said once, when the last limit is lifted (not when the display is turned off).
  const lifted = [...seenAlerts].some((k) => k.startsWith('limit:') && !keys.has(k));
  if (lifted && state.showLimits && !state.limits.length && notifying()) show(t.limit.lifted, t.limit.liftedBody, 'lifted');
  // Forget resolved alerts, but keep CI ones: one commit's failure is not announced twice.
  for (const k of seenAlerts) if (!k.startsWith('ci:') && !keys.has(k)) seenAlerts.delete(k);
}
