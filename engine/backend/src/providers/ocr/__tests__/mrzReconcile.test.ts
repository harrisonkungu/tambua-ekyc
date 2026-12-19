import { describe, it, expect } from 'vitest';
import { reconcileWithMrz, readKenyaTd1, compareMrzNameLine, repairNameLine } from '@idswyft/shared';

const get = (r: ReturnType<typeof reconcileWithMrz>, f: string) => r.find(e => e.field === f)!;

describe('reconcileWithMrz (invented values)', () => {
  const back = { id_number: '12345678', date_of_birth: '1990-03-12', expiry_date: '2035-06-01' };

  it('agreeing fields match, dates in any layout', () => {
    const r = reconcileWithMrz({ id_number: '12345678', date_of_birth: '12.03.1990', expiry_date: '01.06.2035' }, back);
    expect(r.map(e => e.action)).toEqual(['match', 'match', 'match']);
  });

  it('a one-digit misread on the front is corrected from the verified MRZ value', () => {
    const r = reconcileWithMrz({ id_number: '12345679', date_of_birth: '12.03.1990', expiry_date: '01.06.2035' }, back);
    expect(get(r, 'id_number')).toMatchObject({ action: 'corrected_from_mrz', resolved: '12345678', distance: 1 });
  });

  it('a large difference is a mismatch and nothing is corrected', () => {
    const r = reconcileWithMrz({ id_number: '99999999', date_of_birth: '12.03.1990', expiry_date: '01.06.2035' }, back);
    expect(get(r, 'id_number')).toMatchObject({ action: 'mismatch', resolved: '99999999' });
  });

  it('an unchecked MRZ value (older card ID number) is never used to correct', () => {
    const r = reconcileWithMrz(
      { id_number: '12345679', serial_number: '111222333', date_of_birth: '12.03.1990', document_variant: 'KE_GEN2' },
      { id_number: '12345678', serial_number: '111222333', date_of_birth: '1990-03-12', document_variant: 'KE_GEN2' }, ['id_number']);
    expect(get(r, 'id_number').action).toBe('mismatch');
    expect(get(r, 'serial_number').action).toBe('match');
    expect(r.find(e => e.field === 'expiry_date')).toBeUndefined();   // older card has none
  });

  it('a missing front value takes the verified MRZ value; a missing MRZ value is reported', () => {
    expect(get(reconcileWithMrz({ date_of_birth: '12.03.1990', expiry_date: '01.06.2035' }, back), 'id_number'))
      .toMatchObject({ action: 'front_unavailable', resolved: '12345678' });
    expect(get(reconcileWithMrz({ id_number: '12345678', date_of_birth: '12.03.1990', expiry_date: '01.06.2035' }, { ...back, id_number: '' }), 'id_number').action).toBe('mrz_unavailable');
  });
});

describe('Kenyan MRZ name line: chevron repair reaches the readings', () => {
  // Maisha TD1 lines (invented): the name line has its chevrons read as K and Z.
  const text = [
    'IDKEN123456780<<<<<<<<<<<<<<<',
    '9003126M3506012KEN<<<<<<<<<<<0',
    'DOEKKJANE<WANJIRUKKKKKKKKKKKZZ',
  ].join('\n');

  it('the first name reading is chevron-repaired, with the raw one kept', () => {
    const r = readKenyaTd1(text);
    expect(r).not.toBeNull();
    expect(r!.name_line).toBe('DOE<<JANE<WANJIRU<<<<<<<<<<<<<');
    expect(r!.name_candidates[0]).toBe('DOE<<JANE<WANJIRU<<<<<<<<<<<<<');
    expect(r!.name_candidates.some(c => c.includes('KK'))).toBe(true);
  });

  it('the repaired line matches the printed name better than the damaged one', () => {
    const damaged = 'DOEKKJANE<WANJIRUKKKKKKKKKKKZZ';
    const repaired = repairNameLine(damaged, 'JANE WANJIRU DOE').line;
    expect(compareMrzNameLine('JANE WANJIRU DOE', repaired)).toBe(1);
    expect(compareMrzNameLine('JANE WANJIRU DOE', repaired)).toBeGreaterThanOrEqual(compareMrzNameLine('JANE WANJIRU DOE', damaged));
  });
});
