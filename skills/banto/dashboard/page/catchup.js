// Keeps the page from staying behind the server: an update can be lost, or fail while it is drawn, and the
// server sends the next one only when something changes. So the page asks now and then for what it has missed.
export const CATCH_UP_MS = 15_000;
const ANSWER_MS = 10_000; // shorter than the above, so that questions do not pile up

export function createCatchUp(url, draw) {
  let shown = ''; // the rev of the state on the screen; empty when the last one was not drawn to its end
  function show(data) {
    const next = JSON.parse(data);
    shown = '';
    draw(next);
    shown = next.rev;
  }
  async function check() {
    const before = shown;
    let data;
    try {
      const res = await fetch(`${url}&rev=${before}`, { signal: AbortSignal.timeout(ANSWER_MS) });
      if (res.status !== 200) return;
      data = await res.text();
    } catch { return; } // asked again next time
    // An update that arrived in the meantime is newer than this answer.
    if (shown === before) show(data);
  }
  return { show, check };
}
