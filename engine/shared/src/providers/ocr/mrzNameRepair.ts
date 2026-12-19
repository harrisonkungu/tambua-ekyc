/**
 * Chevron repair for the name line of a machine-readable zone.
 *
 * The filler `<` has no letter of its own, so phone OCR reads it as a letter that looks like it:
 * K, C, S, Z or L. A real name almost never has two K or C side by side, so a run like KK or CK
 * is a damaged `<<` (the surname/given-name separator) or a damaged filler tail. A single K
 * between letters is ambiguous (a real K, or a `<`), and is only settled when the printed name
 * from the front of the card is available to compare with.
 *
 * Rules, all fixed:
 *  - A true `<` is never changed, and never counts towards a run: "JANE<KAMAU" is left alone.
 *  - Without the printed name: a run of 2+ letters from {K, C} is chevrons.
 *  - With the printed name: the run may also take in Z, and an adjacent S or L ("SK", "ZK"), but
 *    never when those letters together sit inside one printed name part (NICKSON, ZACK).
 *  - The filler tail at the end: from the first K/C/Z of the final run of look-alikes (a lone
 *    final K before a true `<` is a real letter: "MALIK<<<"), or from a block of 3+ L/S (real
 *    cards mostly read the filler as L).
 *  - A name part that matches a printed part once one edge letter (K/C/Z/S/L) is dropped has
 *    that letter replaced by `<` (needs the printed name).
 * Same input, same output; the printed name never adds letters the zone did not contain.
 */

export interface NameRepairChange { index: number; from: string; to: string }
export interface NameRepairResult {
  /** The repaired line, 30 characters, chevrons restored. */
  line: string;
  changes: NameRepairChange[];
  /** Text left of the first `<<` (Maisha layout: SURNAME<<GIVEN<NAMES), else null. */
  surname: string | null;
  /** Name parts after the first `<<`, or every part when there is no `<<`. */
  given: string[];
  /** Single K/C/Z letters between letters that stayed letters because nothing could settle them. */
  ambiguous: number;
}

const LINE_LEN = 30;

export const printedNameTokens = (printed?: string | null): string[] =>
  (printed ?? '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .split(/[^A-Z]+/).filter(t => t.length >= 2);

function editDistance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** Do the letters in [start, end) of `s`, with one neighbour each side, sit inside one printed name part? */
function insidePrintedName(s: string, start: number, end: number, tokens: string[]): boolean {
  if (!tokens.length) return false;
  const around = s.slice(Math.max(0, start - 1), Math.min(s.length, end + 1)).replace(/[^A-Z]/g, '');
  return around.length >= 3 && tokens.some(t => t.includes(around));
}

export function repairNameLine(rawLine: string, printedName?: string | null): NameRepairResult {
  const tokens = printedNameTokens(printedName);
  const wide = tokens.length > 0;
  const src = rawLine.toUpperCase().replace(/[^A-Z<]/g, '');
  const out = src.split('');
  const changes: NameRepairChange[] = [];
  const set = (i: number, to: string) => { if (out[i] !== to) { changes.push({ index: i, from: out[i], to }); out[i] = to; } };
  const isCh = (c: string) => (wide ? /[KCZ]/ : /[KC]/).test(c);

  // 1. Filler tail: the final run of look-alikes (and true chevrons) at the end of the line.
  let tailStart = src.length;
  while (tailStart > 0 && /[<KCZSL]/.test(src[tailStart - 1])) tailStart--;
  // From the first damaged letter in the tail. A single K/C/Z/S/L directly before a true `<`
  // is a real name letter (MALIK<<<), so it is skipped unless a second look-alike follows it.
  let f = -1;
  for (let p = tailStart; p < src.length; p++) {
    if (!/[KCZ]/.test(src[p])) continue;
    // the first letter of the tail, alone before true chevrons (or at the end), is the name's last letter
    if (p === tailStart && (src[p + 1] === '<' || p + 1 === src.length)) continue;
    f = p; break;
  }
  // Real cards mostly read the filler as L ("LLLLLLLL"), also S. A block of three or more L/S in
  // a row never occurs in a name, so it is filler: from its start, or from where it meets the
  // first damaged K/C/Z of the tail. (Fewer than three could be a real double letter: WILLIAM.)
  if (f >= 0) {
    let g = f;
    while (g > tailStart - 1 && g > 0 && /[LS]/.test(src[g - 1])) g--;
    if (f - g >= 4 || /^(L{3,}|S{3,})$/.test(src.slice(g, f))) f = g;
  } else {
    for (let p = tailStart; p < src.length; p++) {
      if (!/[LS]/.test(src[p])) continue;
      let q = p; while (q < src.length && /[LS]/.test(src[q])) q++;
      const block = src.slice(p, q);
      if (q - p >= 4 || /^(L{3,}|S{3,})$/.test(block)) { f = p; break; }
      p = q;
    }
  }
  if (f >= 0) for (let p = f; p < src.length; p++) set(p, '<');

  // 2. Interior runs of two or more look-alike letters (true chevrons are not part of a run).
  const limit = f >= 0 ? f : src.length;
  let i = 0;
  while (i < limit) {
    if (!isCh(src[i])) { i++; continue; }
    let j = i;
    while (j < limit && isCh(src[j])) j++;
    let a = i, b = j;
    if (wide) {                                   // SK, KS, ZL ... : take one adjacent S or L
      if (a > 0 && /[SL]/.test(src[a - 1])) a--;
      if (b < limit && /[SL]/.test(src[b])) b++;
    }
    if (j - i >= 2 && !insidePrintedName(src, a, b, tokens)) for (let p = a; p < b; p++) set(p, '<');
    i = Math.max(b, i + 1);
  }

  // 3. With the printed name: a part that equals a printed part plus one stray edge letter.
  if (wide) {
    const cur = out.join('');
    for (const m of cur.matchAll(/[A-Z]+/g)) {
      const chunk = m[0], base = m.index!;
      if (chunk.length < 4 || tokens.includes(chunk)) continue;
      const tryDrop = (rest: string, idx: number, ch: string) =>
        /[KCZSL]/.test(ch) && tokens.some(t => t.length === rest.length && editDistance(rest, t) <= (rest.length >= 6 ? 1 : 0)) && (set(idx, '<'), true);
      if (!tryDrop(chunk.slice(0, -1), base + chunk.length - 1, chunk[chunk.length - 1])) {
        if (!tryDrop(chunk.slice(1), base, chunk[0])) {
          // an interior letter: both halves must be printed parts
          for (let p = 2; p < chunk.length - 2; p++) {
            if (!/[KCZSL]/.test(chunk[p])) continue;
            const half = (x: string) => tokens.some(t => editDistance(x, t) <= (x.length >= 6 ? 1 : 0));
            if (half(chunk.slice(0, p)) && half(chunk.slice(p + 1))) { set(base + p, '<'); break; }
          }
        }
      }
    }
  }

  const done = out.join('');
  let ambiguous = 0;
  for (const m of done.matchAll(/(?<=[A-Z])[KCZ](?=[A-Z])/g)) {
    const ctx = done.slice(Math.max(0, m.index! - 2), m.index! + 3);
    if (!tokens.some(t => t.includes(ctx))) ambiguous++;
  }

  const line = done.padEnd(LINE_LEN, '<').slice(0, LINE_LEN);
  const body = line.replace(/<+$/, '');
  const sep = body.indexOf('<<');
  const parts = (s: string) => s.split('<').filter(Boolean);
  return {
    line, changes,
    surname: sep >= 0 ? parts(body.slice(0, sep)).join(' ') || null : null,
    given: sep >= 0 ? parts(body.slice(sep + 2)) : parts(body),
    ambiguous,
  };
}
