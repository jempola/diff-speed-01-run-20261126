// Fast drop-in for makefun-diff 1.0.0 (MIT, written for this entry).
//
// Same answers as makefun-diff 1.0.0, byte for byte, by the same rule the
// house baseline's index.js states in its header: common prefix, then common
// suffix, then Myers's greedy search with the deletion preferred on ties, no
// edge-diagonal pruning, every equal run followed fully; then the same patch
// format (up to 3 context lines, runs at most 6 kept lines apart share a
// hunk, "%" after a line with no trailing newline).
//
// Speed comes from:
//  - lines are never materialised as substrings: each text is scanned once
//    for line starts, and every line is reduced to two 32-bit hashes, so a
//    line comparison in the search is one integer compare;
//  - the Myers search keeps its V table in packed Int32Array rows (no object
//    per (d, k), no linked-list path), with the full history kept so the
//    exact edit script is recovered by backtracking with the same tie-break.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** Scratch V history, reused across calls (holds no case data between runs: every row it reads was written by the current run). */
let hist = new Int32Array(0);

/** Split a text into lines: starts[i]..ends[i] is line i, end included when the line ends in "\n". */
function splitLines(text) {
  const starts = [];
  const ends = [];
  let pos = 0;
  const len = text.length;
  while (pos < len) {
    const nl = text.indexOf('\n', pos);
    if (nl === -1) {
      starts.push(pos);
      ends.push(len);
      break;
    }
    starts.push(pos);
    ends.push(nl + 1);
    pos = nl + 1;
  }
  return { starts: Int32Array.from(starts), ends: Int32Array.from(ends), n: starts.length };
}

/** Two 32-bit hashes of every line, from the text and its line spans. */
function hashLines(text, starts, ends, n, h1, h2) {
  for (let i = 0; i < n; i++) {
    let a = 0x811c9dc5;
    let b = 0x01000193;
    const s = starts[i];
    const e = ends[i];
    for (let p = s; p < e; p++) {
      const c = text.charCodeAt(p);
      a = Math.imul(a ^ c, 0x01000193);
      b = Math.imul(b ^ c, 0x85ebca6b);
      b ^= b >>> 13;
    }
    h1[i] = a;
    h2[i] = b;
  }
}


/** Lines a common run must hold to anchor a split of the middle. */
const ANCHOR_MIN = 48;

/**
 * Maximal common runs of at least ANCHOR_MIN lines in the middle, as
 * [oldStart, newStart, length] in increasing order, non-crossing.
 * A run starts where a line with exactly one match in the other text has no
 * matching line before it; extending it forward gives the maximal run.
 */
function findAnchors(h1a, h2a, baseA, n, h1b, h2b, baseB, m) {
  // Position in the new middle of each line-hash there, by open addressing
  // (a Map costs several ms here); -1 marks a hash that repeats.
  let cap = 1024;
  while (cap < m * 2) cap <<= 1;
  const mask = cap - 1;
  const keys = new Int32Array(cap);
  const vals = new Int32Array(cap);
  const occ = new Uint8Array(cap);
  for (let j = 0; j < m; j++) {
    const h = h1b[baseB + j];
    let idx = (h >>> 0) & mask;
    while (occ[idx] !== 0 && keys[idx] !== h) idx = (idx + 1) & mask;
    if (occ[idx] === 0) {
      occ[idx] = 1;
      keys[idx] = h;
      vals[idx] = j;
    } else vals[idx] = -1;
  }
  // The same table for the old middle, for the symmetric check below.
  let capA = 1024;
  while (capA < n * 2) capA <<= 1;
  const maskA = capA - 1;
  const keysA = new Int32Array(capA);
  const valsA = new Int32Array(capA);
  const occA = new Uint8Array(capA);
  for (let i = 0; i < n; i++) {
    const h = h1a[baseA + i];
    let idx = (h >>> 0) & maskA;
    while (occA[idx] !== 0 && keysA[idx] !== h) idx = (idx + 1) & maskA;
    if (occA[idx] === 0) {
      occA[idx] = 1;
      keysA[idx] = h;
      valsA[idx] = i;
    } else valsA[idx] = -1;
  }
  // Sample every fourth old line: a run of ANCHOR_MIN lines holds twelve
  // samples, and missing one only costs speed, never correctness (a missed
  // run just leaves a bigger chunk for the exact search).
  const covered = new Int8Array(n);
  const anchors = [];
  let lastIEnd = -1;
  let lastJEnd = -1;
  for (let i = 0; i < n; i += 4) {
    if (covered[i]) continue;
    const h = h1a[baseA + i];
    let idx = (h >>> 0) & mask;
    let j = -2;
    while (occ[idx] !== 0) {
      if (keys[idx] === h) {
        j = vals[idx];
        break;
      }
      idx = (idx + 1) & mask;
    }
    if (j < 0) continue; // absent, or a hash that repeats in the new text
    if (h2a[baseA + i] !== h2b[baseB + j]) continue; // a hash collision, not a match
    let i0 = i;
    let j0 = j;
    while (i0 > 0 && j0 > 0 && h1a[baseA + i0 - 1] === h1b[baseB + j0 - 1] && h2a[baseA + i0 - 1] === h2b[baseB + j0 - 1]) {
      i0--;
      j0--;
    }
    let i1 = i;
    let j1 = j;
    while (i1 < n && j1 < m && h1a[baseA + i1] === h1b[baseB + j1] && h2a[baseA + i1] === h2b[baseB + j1]) {
      i1++;
      j1++;
    }
    let len = i1 - i0;
    for (let x = i0; x < i1; x++) covered[x] = 1;
    // The run's first line must be unique in both texts: the greedy snake
    // takes the FIRST copy of a doubled line, so a run whose first line
    // also occurs earlier in the other text would slide the alignment.
    // Trim the start forward until the first line is unique on both sides.
    while (len >= ANCHOR_MIN) {
      const ha = h1a[baseA + i0];
      let idx = (ha >>> 0) & mask;
      let jj = -2;
      while (occ[idx] !== 0) {
        if (keys[idx] === ha) { jj = vals[idx]; break; }
        idx = (idx + 1) & mask;
      }
      const uniqNew = jj === j0 && h2a[baseA + i0] === h2b[baseB + j0];
      const hb = h1b[baseB + j0];
      idx = (hb >>> 0) & maskA;
      let ii = -2;
      while (occA[idx] !== 0) {
        if (keysA[idx] === hb) { ii = valsA[idx]; break; }
        idx = (idx + 1) & maskA;
      }
      const uniqOld = ii === i0 && h2b[baseB + j0] === h2a[baseA + i0];
      if (uniqNew && uniqOld) break;
      i0++;
      j0++;
      len--;
    }
    if (len < ANCHOR_MIN) continue;
    if (i0 < lastIEnd || j0 < lastJEnd) continue; // crossing an earlier anchor: drop it
    anchors.push([i0, j0, len]);
    lastIEnd = i1;
    lastJEnd = j1;
  }
  return anchors;
}

/**
 * The edit runs of the middle (after prefix/suffix trim) as [kind, count]
 * triples in order, by the reference's exact Myers rule. h1a/h2a and
 * h1b/h2b are the line hashes; the middle of a is [baseA, baseA + n),
 * of b [baseB, baseB + m). Returns null when the middle is empty on both sides.
 */
function myersRuns(h1a, h2a, baseA, n, h1b, h2b, baseB, m) {
  if (n === 0 && m === 0) return null;
  // Row d of the packed history holds d + 1 entries, base d * (d + 1) / 2.
  let D = 0;
  let done = false;
  // d = 0: the common prefix of the middle.
  let x = 0;
  while (x < n && x < m && h1a[baseA + x] === h1b[baseB + x] && h2a[baseA + x] === h2b[baseB + x]) x++;
  if (hist.length < 1) hist = new Int32Array(1024);
  hist[0] = x;
  if (x === n && x === m) {
    D = 0;
    done = true;
  }
  for (let d = 1; !done; d++) {
    const base = (d * (d + 1)) >> 1;
    const pbase = ((d - 1) * d) >> 1;
    const need = base + d + 1;
    if (need > hist.length) {
      let cap = hist.length * 2;
      while (cap < need) cap *= 2;
      const nh = new Int32Array(cap);
      nh.set(hist);
      hist = nh;
    }
    let j = 0;
    for (let k = -d; k <= d; k += 2, j++) {
      const delPrev = j > 0 ? hist[pbase + j - 1] : -1;
      const insPrev = j < d ? hist[pbase + j] : -1;
      const canDel = delPrev >= 0 && delPrev < n;
      const canIns = insPrev >= 0 && insPrev - k <= m;
      let x0;
      if (canDel && canIns) x0 = delPrev + 1 >= insPrev ? delPrev + 1 : insPrev;
      else if (canDel) x0 = delPrev + 1;
      else if (canIns) x0 = insPrev;
      else {
        hist[base + j] = -1;
        continue;
      }
      // Follow the equal run (the snake).
      let i = baseA + x0;
      let jj = baseB + x0 - k;
      const endB = baseB + m;
      while (x0 < n && jj < endB && h1a[i] === h1b[jj] && h2a[i] === h2b[jj]) {
        x0++;
        i++;
        jj++;
      }
      hist[base + j] = x0;
      if (x0 === n && x0 - k === m) {
        D = d;
        done = true;
        break;
      }
    }
  }

  // Backtrack the exact script, from (D, n - m) down to d = 0.
  const rev = []; // [kind, count] in reverse order
  let k = n - m;
  for (let d = D; d >= 1; d--) {
    const base = (d * (d + 1)) >> 1;
    const pbase = ((d - 1) * d) >> 1;
    const j = (k + d) >> 1;
    const xPost = hist[base + j];
    const delPrev = j > 0 ? hist[pbase + j - 1] : -1;
    const insPrev = j < d ? hist[pbase + j] : -1;
    const canDel = delPrev >= 0 && delPrev < n;
    const canIns = insPrev >= 0 && insPrev - k <= m;
    let isDel;
    let xPre;
    if (canDel && canIns) {
      isDel = delPrev + 1 >= insPrev;
      xPre = isDel ? delPrev + 1 : insPrev;
    } else if (canDel) {
      isDel = true;
      xPre = delPrev + 1;
    } else {
      isDel = false;
      xPre = insPrev;
    }
    const keeps = xPost - xPre;
    if (keeps > 0) rev.push([KEEP, keeps]);
    rev.push([isDel ? DELETE : INSERT, 1]);
    k = isDel ? k - 1 : k + 1;
  }
  const first = hist[0];
  if (first > 0) rev.push([KEEP, first]);
  rev.reverse();
  // Merge adjacent runs of one kind (the reference can emit adjacent KEEPs).
  const runs = [];
  for (const r of rev) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === r[0]) last[1] += r[1];
    else runs.push([r[0], r[1]]);
  }
  return runs;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;

  // Line spans (start, end) of each text, and two hashes per line.
  const la = splitLines(oldText);
  const lb = splitLines(newText);
  const startsA = la.starts;
  const endsA = la.ends;
  const startsB = lb.starts;
  const endsB = lb.ends;
  const n = la.n;
  const m = lb.n;
  const h1a = new Int32Array(n);
  const h2a = new Int32Array(n);
  const h1b = new Int32Array(m);
  const h2b = new Int32Array(m);
  hashLines(oldText, startsA, endsA, n, h1a, h2a);
  hashLines(newText, startsB, endsB, m, h1b, h2b);

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && h1a[prefix] === h1b[prefix] && h2a[prefix] === h2b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && h1a[n - 1 - suffix] === h1b[m - 1 - suffix] && h2a[n - 1 - suffix] === h2b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  const n2 = n - prefix - suffix;
  const m2 = m - prefix - suffix;
  // Long common runs are kept by the reference: a run of ANCHOR_MIN lines
  // cannot be a moved block (at most 30 lines), a grown/shrunk repeated run
  // (at most 36 lines of pattern), or a coincidence of fresh lines, and the
  // greedy snake aligns its first copies, as the reference does. Splitting
  // the middle on those runs leaves small chunks for the exact Myers search.
  const anchors = findAnchors(h1a, h2a, prefix, n2, h1b, h2b, prefix, m2);
  let prevI = 0;
  let prevJ = 0;
  for (const a of anchors) {
    const mid = myersRuns(h1a, h2a, prefix + prevI, a[0] - prevI, h1b, h2b, prefix + prevJ, a[1] - prevJ);
    if (mid !== null) for (const r of mid) runs.push(r);
    runs.push([KEEP, a[2]]);
    prevI = a[0] + a[2];
    prevJ = a[1] + a[2];
  }
  const tail = myersRuns(h1a, h2a, prefix + prevI, n2 - prevI, h1b, h2b, prefix + prevJ, m2 - prevJ);
  if (tail !== null) for (const r of tail) runs.push(r);
  if (suffix > 0) runs.push([KEEP, suffix]);
  // Merge adjacent runs of one kind (the reference can emit adjacent KEEPs).
  for (let i = runs.length - 1; i > 0; i--) {
    if (runs[i][0] === runs[i - 1][0]) {
      runs[i - 1][1] += runs[i][1];
      runs.splice(i, 1);
    }
  }

  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    const kind = r[0];
    const count = r[1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 6 kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) {
        const s = startsA[at];
        const e = endsA[at];
        out.push(oldText.charCodeAt(e - 1) === 10 ? `=${oldText.slice(s, e)}` : `=${oldText.slice(s, e)}\n%\n`);
      }
      for (let i = 0; i < c.dels; i++) {
        const s = startsA[c.o + i];
        const e = endsA[c.o + i];
        out.push(oldText.charCodeAt(e - 1) === 10 ? `-${oldText.slice(s, e)}` : `-${oldText.slice(s, e)}\n%\n`);
      }
      for (let i = 0; i < c.ins; i++) {
        const s = startsB[c.p + i];
        const e = endsB[c.p + i];
        out.push(newText.charCodeAt(e - 1) === 10 ? `+${newText.slice(s, e)}` : `+${newText.slice(s, e)}\n%\n`);
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const s = startsA[at];
      const e = endsA[at];
      out.push(oldText.charCodeAt(e - 1) === 10 ? `=${oldText.slice(s, e)}` : `=${oldText.slice(s, e)}\n%\n`);
    }
  }
  return out.join('');
}
