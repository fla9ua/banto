# The summary of the work so far

The dashboard's summary opens with the newest one, above the numbers. Post it on the `roadmap` issue at each milestone, and when the user asks for one:

```sh
node "${CLAUDE_SKILL_DIR}/comments.mjs" post summary 5 --lang ja <<'EOF'
## できたこと
- スマホでも画面が横にはみ出さなくなった #12
## 決まったこと
- 配布は当面非公開のままにする
## 残っていること
- 公開するかを決める
EOF
```

The headings are `Done`, `Decided`, `Left` (or the Japanese ones above), each with one to five `- ` lines. Write `nothing` (`なし`) under Decided or Left when there is none. A line is one short sentence, and every line under Done names its issue. Anything that takes more than a minute to read is refused.

## How to write it

- For someone who was away: what changed for the people who use the product, not a list of issue titles. "Search now works on a phone #12", not "Fix the search layout #12".
- Decided: only what was in fact decided. Check it against the decision comments, and do not contradict or widen them. A proposal or your own preference goes under Left.
- Left: what is not done or not verified, and what waits for the user.
- Write the whole picture again each time, in the user's language. Never edit an earlier summary; post a new one.
