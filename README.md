[![diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/jempola/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/jempola/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

# diff-speed-01-run-20261126 — faster drop-in for makefun-diff 1.0.0

`solve.js` returns exactly makefun-diff 1.0.0's patch for every `{old, new}` input,
including its exact Myers tie-break (deletion preferred on ties, no edge-diagonal
pruning, every equal run followed fully), its prefix/suffix trim, and its patch
format (up to 3 context lines, runs at most 6 kept lines apart share a hunk, `%`
after a line with no trailing newline).

Speed comes from never doing the reference's O(D^2) object-allocating search:

- Lines are never materialised as substrings: each text is scanned once for line
  starts, and every line is reduced to two 32-bit hashes, so a line comparison in
  the search is one integer compare.
- The middle is split on long common runs (anchors of 48+ lines whose first line
  is unique in both texts, so the greedy snake's alignment is forced), and the
  exact Myers search — same tie-break, same script, recovered by backtracking a
  packed Int32Array V-history — runs only on the small chunks between anchors.
  A run that long cannot be a moved block (at most 30 lines), a grown or shrunk
  repeated run (at most 36 lines of pattern), or a coincidence of fresh lines.
- The patch is rendered straight from the line spans, with no per-line substring
  built until it is written out.

`main.ts` is the house driver's shape (reads `/input/cases.json`, answers each case
with `run`, writes `/output/answers.json`, V8 incremental marking off).

Local results on the practice set: 4/4 cases byte-identical to makefun-diff 1.0.0,
and ~10x faster than the house baseline in-process. The same entry was also checked
against the reference on 700 freshly drawn cases from the competition's own
generator and 4,000 small adversarial cases (tiny alphabets, doubled lines, moved
blocks, CRLF, missing trailing newlines): identical on every one.
