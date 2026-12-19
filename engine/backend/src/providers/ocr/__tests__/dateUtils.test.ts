import { describe, it, expect } from 'vitest';
import { findAllDates } from '../utils/dateUtils.js';

describe('findAllDates — digit boundaries', () => {
  it('reads ISO yyyy-mm-dd dates whole, not as a 2-digit-year fragment', () => {
    expect(findAllDates('DOB: 1990-05-15')).toEqual(['1990-05-15']);
    expect(findAllDates('EXPIRES: 2031-08-20')).toEqual(['2031-08-20']);
  });

  it('reads slash-separated ISO dates', () => {
    expect(findAllDates('1990/05/15')).toEqual(['1990-05-15']);
  });

  it('still reads dd.mm.yyyy and dd/mm/yyyy (Kenyan card format) with a DMY hint', () => {
    expect(findAllDates('DATE OF BIRTH 15.05.1990', 'DMY')).toEqual(['1990-05-15']);
    expect(findAllDates('15/05/1990', 'DMY')).toEqual(['1990-05-15']);
  });

  it('still reads US mm/dd/yyyy', () => {
    expect(findAllDates('DOB 09/29/1979')).toEqual(['1979-09-29']);
  });

  it('does not match a date fragment inside a longer digit run', () => {
    expect(findAllDates('ref 9915.05.19900')).toEqual([]);
  });

  it('reads two dates on one line', () => {
    expect(findAllDates('15.05.1990 03.02.2015', 'DMY')).toEqual(['1990-05-15', '2015-02-03']);
  });
});
