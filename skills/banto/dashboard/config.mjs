// The product name and the fixed numbers.
// The product name shown to people. The page gets it from here ({{product}}), so renaming starts at this line.
export const PRODUCT = 'Banto';
// Where Banto itself lives: the star link at the top and the shared picture and text link here.
export const PRODUCT_URL = 'https://github.com/fla9ua/banto';
export const ACTIVE_MS = 10 * 60_000; // an agent stopped by a usage limit is quiet this long after the limit is lifted
// How long a record may stop growing before the agent counts as quiet. Measured on 58 agent records (issue #25):
// with no tool call in flight the longest normal gap was 27 minutes, with one in flight 13 minutes; a 10-minute
// rule was wrong 4 times. A call in flight (a test, a build, waiting for CI) is given longer.
export const QUIET_MS = 30 * 60_000;
export const QUIET_CALL_MS = 60 * 60_000;
export const REPEATED_FAILURES = 3; // the same command failing this often without succeeding in between
export const FAILURE_RECENT = 10; // forgotten once this many other commands have finished
export const CI_FAILED_HEADS = 2; // commits of one pull request in a row that CI failed on
export const COMPARED_ISSUES = 5; // fewer finished issues than this are not enough to compare with
export const OVER_TIMES = 3; // this many times the median, and at least this much more
export const OVER_MS = 30 * 60_000;
export const OVER_COST = 5; // US dollars
export const RECENT_MS = 24 * 3600_000; // quiet agents are reported only this long
export const IDLE_MS = 10 * 60_000; // longer gaps do not count as time spent
export const HEAD_BYTES = 64 * 1024;
export const CHUNK_BYTES = 1024 * 1024;
export const LINE_LIMIT = 32 * 1024 * 1024;
export const RECORD_CHARS = 256 * 1024;
export const HISTORY_PER_AGENT = 200;
export const HISTORY_SHOWN = 100;
export const CRITERIA_SHOWN = 30;
export const CRITERION_CHARS = 200;
export const ACTIVITY_KEPT = 20;
export const DECISIONS_KEPT = 30;
export const COMMENTS_DAYS = 90; // older comments are not looked at
export const COMMENTS_MS = 30_000; // comments are asked for less often than issues
export const POST_MS = 60_000; // how long a comment being sent is waited for
export const CHOICE_CHARS = 80;
export const BACKGROUND_CHARS = 500;
export const BACKGROUND_LINES = 8;
export const TODO_SHOWN = 3;
export const TOGETHER_MS = 10 * 60_000; // a merge and its issue closing this close together are one event
export const ISSUE_BRANCH = /^issue-(\d+)(?:-|$)/;
export const PROBE_MS = 1000;
export const PORT_TRIES = 50;
export const VIEW_MS = 5 * 60_000; // how long the repository's address and visibility are trusted
export const IMPORT_MS = 5 * 60_000; // how often records are saved while no page is open
export const LAST_SAVE_MS = 5000; // how long stopping may spend reading records once more
export const COUNTS_MS = 60_000; // how long GitHub's counts for the summary are used again
export const WARM_MS = 30_000; // how often the summary may start a reading with no page open
export const ISSUE_LIMIT = 200;
export const CLOSED_LIMIT = 1000; // closed issues asked for, to count days, when the list has too few
// A conversation this large is pointed out, because every response reads all of it again. Measured (issue #35):
// agents start near 40k tokens and many grow to 150k-360k, and reading and writing the cache was about 74% of
// the cost. 150k is where that growth starts, well under the 250k the main conversation averaged.
export const CONTEXT_LARGE = 150_000;
// The main conversation's size is shown only this long after its last response: one left behind for a new
// conversation must not go on asking to be shortened.
export const CONTEXT_SHOWN_MS = 3600_000;
export const LIFT_MARGIN_MS = 60_000; // a response logged this soon after a limit may have been on its way
export const MAIN_WAIT_MS = 200; // the screen does not wait longer than this for main conversations
