// Which screen the middle of the page shows. No DOM here, so that it can be tested.

export const SLOW_AFTER = 10_000;

// state is null until the server has sent one; waited is the time since the page was opened.
export function screenOf(state, waited) {
  if (!state?.loaded) {
    if (state?.githubError) return 'noData';
    return waited >= SLOW_AFTER ? 'slow' : 'loading';
  }
  const issues = state.issues.filter((i) => i.status !== 'dropped');
  if (!issues.length) return 'none';
  return issues.every((i) => i.status === 'done') ? 'allDone' : 'work';
}
