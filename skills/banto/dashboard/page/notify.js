// Browser notifications.
// ---------- Notifications ----------
import { $, icon } from './base.js';
import { preference, t } from './language.js';
import { state } from './main.js';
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
    const body = a.kind === 'owner' ? `#${a.n} ${a.title}` : a.kind === 'ci' ? t.alertCi(a.n, a.pr) : t.alertStall(a.n);
    try {
      new Notification(`${t.alert[a.kind]} (${state.repo})`, { body, tag: `${state.repo} ${a.key}` });
    } catch {
      // A browser that cannot show notifications this way.
    }
  }
  // Forget resolved alerts, but keep CI ones: one commit's failure is not announced twice.
  for (const k of seenAlerts) if (!k.startsWith('ci:') && !keys.has(k)) seenAlerts.delete(k);
}
