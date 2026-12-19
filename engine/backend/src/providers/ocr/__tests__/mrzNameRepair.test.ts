import { describe, it, expect } from 'vitest';
import { repairNameLine } from '@idswyft/shared';

// Invented names only. Zone lines are 30 characters.
const L = (s: string) => s.padEnd(30, '<').slice(0, 30);
describe('repairNameLine — chevrons read as K/C/S/Z', () => {
  it('leaves a clean line alone', () => {
    const r = repairNameLine(L('DOE<<JANE<WANJIRU'));
    expect(r.line).toBe(L('DOE<<JANE<WANJIRU'));
    expect(r.changes).toEqual([]);
    expect(r.surname).toBe('DOE');
    expect(r.given).toEqual(['JANE', 'WANJIRU']);
  });

  it('repeated K in the filler tail is chevrons', () => {
    const r = repairNameLine('DOE<<JANE<WANJIRUKKKKKKKKKKKKK');
    expect(r.line).toBe(L('DOE<<JANE<WANJIRU'));
  });

  it('KK where the surname separator belongs becomes <<', () => {
    const r = repairNameLine(L('DOEKKJANE<WANJIRU'));
    expect(r.line).toBe(L('DOE<<JANE<WANJIRU'));
    expect(r.surname).toBe('DOE');
    expect(r.given).toEqual(['JANE', 'WANJIRU']);
  });

  it('a damaged tail with mixed look-alikes (KKZZ) is chevrons', () => {
    expect(repairNameLine('DOE<<JANE<WANJIRUKKKKZZZZKKZZK').line).toBe(L('DOE<<JANE<WANJIRU'));
  });

  it('a name starting with K after a true < is NOT touched', () => {
    const r = repairNameLine(L('MWANGI<<JOHN<KAMAU'));
    expect(r.line).toBe(L('MWANGI<<JOHN<KAMAU'));
    expect(r.changes).toEqual([]);
  });

  it('a name ending in a real K before true chevrons is kept', () => {
    expect(repairNameLine(L('DOE<<MALIK')).line).toBe(L('DOE<<MALIK'));
  });

  it('a real S at the end of a name is kept', () => {
    expect(repairNameLine(L('DOE<<JAMES')).line).toBe(L('DOE<<JAMES'));
  });

  it('a single K inside a name stays (ambiguous) when there is no printed name', () => {
    const r = repairNameLine(L('DOE<<MUKIRI'));
    expect(r.line).toBe(L('DOE<<MUKIRI'));
    expect(r.ambiguous).toBe(1);
  });

  it('with the printed name, a single K that is really a < is settled', () => {
    // the < between JANE and WANJIRU was read as K
    const r = repairNameLine(L('DOE<<JANEKWANJIRU'), 'JANE WANJIRU DOE');
    expect(r.line).toBe(L('DOE<<JANE<WANJIRU'));
  });

  it('with the printed name, a real run (NICKSON) is protected', () => {
    const r = repairNameLine(L('DOE<<NICKSON'), 'NICKSON DOE');
    expect(r.line).toBe(L('DOE<<NICKSON'));
  });

  it('with the printed name, a stray K stuck to the end of a name part is dropped', () => {
    // "<<" read as "K<": DOEK<JANE
    const r = repairNameLine(L('DOEK<JANE<WANJIRU'), 'JANE WANJIRU DOE');
    expect(r.line.startsWith('DOE<')).toBe(true);
  });

  it('a filler tail read as L (the usual real-card error) becomes chevrons', () => {
    expect(repairNameLine(L('DOE<<JANE<WANJIRULLLLLLLLLLLL')).line).toBe(L('DOE<<JANE<WANJIRU'));
    expect(repairNameLine(L('DOE<<JANE<WANJIRULLLLLLLLKLL')).line).toBe(L('DOE<<JANE<WANJIRU'));
  });

  it('a double L inside or at the end of a real name is kept (WILLIAM, MICHAELL not touched below 3)', () => {
    expect(repairNameLine(L('DOE<<WILLIAM')).line).toBe(L('DOE<<WILLIAM'));
    expect(repairNameLine(L('DOE<<WILLS')).line).toBe(L('DOE<<WILLS'));   // LLS is a real surname
  });

  it('is deterministic and always 30 characters', () => {
    const a = repairNameLine('DOEKKJANEKKKK', 'JANE DOE'), b = repairNameLine('DOEKKJANEKKKK', 'JANE DOE');
    expect(a).toEqual(b);
    expect(a.line).toHaveLength(30);
  });
});
