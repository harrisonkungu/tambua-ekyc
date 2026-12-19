import { describe, it, expect } from 'vitest';
import { getCountryFormat, validateIdNumber, INTERNATIONAL_ID_FORMATS, isLikelyKenyanDocument, refineKenyanNationalId } from '@idswyft/shared';

describe('International ID Format Registry', () => {
  describe('getCountryFormat', () => {
    it('returns format for known country + document type', () => {
      const format = getCountryFormat('GB', 'drivers_license');
      expect(format).not.toBeNull();
      expect(format!.date_format).toBe('DMY');
    });

    it('returns null for unknown country', () => {
      expect(getCountryFormat('XX', 'drivers_license')).toBeNull();
    });

    it('returns null for unknown document type', () => {
      expect(getCountryFormat('GB', 'spaceship_license')).toBeNull();
    });

    it('is case-insensitive on country code', () => {
      expect(getCountryFormat('gb', 'drivers_license')).not.toBeNull();
    });

    it('returns correct format for German Personalausweis', () => {
      const format = getCountryFormat('DE', 'national_id');
      expect(format).not.toBeNull();
      expect(format!.has_mrz).toBe(true);
      expect(format!.field_labels.name.length).toBeGreaterThan(0);
    });

    it('returns correct format for Brazilian CNH', () => {
      const format = getCountryFormat('BR', 'drivers_license');
      expect(format).not.toBeNull();
      expect(format!.date_format).toBe('DMY');
    });

    it('returns correct format for Japanese DL', () => {
      const format = getCountryFormat('JP', 'drivers_license');
      expect(format).not.toBeNull();
      expect(format!.date_format).toBe('YMD');
    });
  });

  describe('validateIdNumber', () => {
    // UK
    it('validates UK driving licence number', () => {
      expect(validateIdNumber('GB', 'drivers_license', 'MORGA657054SM9IJ')).toBe(true);
    });

    it('rejects invalid UK driving licence number', () => {
      expect(validateIdNumber('GB', 'drivers_license', '12345')).toBe(false);
    });

    // Spain DNI
    it('validates Spanish DNI number', () => {
      expect(validateIdNumber('ES', 'national_id', '12345678A')).toBe(true);
    });

    it('rejects invalid Spanish DNI', () => {
      expect(validateIdNumber('ES', 'national_id', '123')).toBe(false);
    });

    // Brazil CNH
    it('validates Brazilian CNH number', () => {
      expect(validateIdNumber('BR', 'drivers_license', '12345678901')).toBe(true);
    });

    // Singapore NRIC
    it('validates Singapore NRIC', () => {
      expect(validateIdNumber('SG', 'national_id', 'S1234567A')).toBe(true);
    });

    // Unknown country — no validation constraint
    it('passes validation for unknown country', () => {
      expect(validateIdNumber('XX', 'drivers_license', 'anything')).toBe(true);
    });
  });

  describe('registry coverage', () => {
    const expectedCountries = ['GB', 'CA', 'AU', 'NZ', 'DE', 'FR', 'IT', 'ES', 'NL',
      'BR', 'MX', 'AR', 'JP', 'KR', 'IN', 'SG', 'PH', 'TH', 'VN'];

    for (const country of expectedCountries) {
      it(`has format definition for ${country}`, () => {
        expect(INTERNATIONAL_ID_FORMATS[country]).toBeDefined();
        expect(INTERNATIONAL_ID_FORMATS[country].document_types.length).toBeGreaterThan(0);
      });
    }

    it('each format has required fields', () => {
      for (const [country, def] of Object.entries(INTERNATIONAL_ID_FORMATS)) {
        for (const doc of def.document_types) {
          expect(doc.type, `${country} missing type`).toBeTruthy();
          expect(doc.id_number_regex, `${country} missing id_number_regex`).toBeInstanceOf(RegExp);
          expect(doc.date_format, `${country} missing date_format`).toMatch(/^(DMY|MDY|YMD)$/);
          expect(doc.field_labels.name.length, `${country} missing name labels`).toBeGreaterThan(0);
          expect(doc.field_labels.date_of_birth.length, `${country} missing dob labels`).toBeGreaterThan(0);
        }
      }
    });
  });

  describe('KE (Kenya)', () => {
    it('registers national_id and passport', () => {
      expect(getCountryFormat('KE', 'national_id')).not.toBeNull();
      expect(getCountryFormat('ke', 'passport')).not.toBeNull();
      expect(getCountryFormat('KE', 'drivers_license')).toBeNull();
    });

    it('uses DMY dates; MRZ only on the passport', () => {
      expect(getCountryFormat('KE', 'national_id')!.date_format).toBe('DMY');
      expect(getCountryFormat('KE', 'national_id')!.has_mrz).toBe(false);
      expect(getCountryFormat('KE', 'passport')!.has_mrz).toBe(true);
    });

    it('validates 7-9 digit national ID numbers', () => {
      expect(validateIdNumber('KE', 'national_id', '12345678')).toBe(true);
      expect(validateIdNumber('KE', 'national_id', '1234567')).toBe(true);
      expect(validateIdNumber('KE', 'national_id', '123456')).toBe(false);
      expect(validateIdNumber('KE', 'national_id', '12345A78')).toBe(false);
    });

    it('validates passport numbers', () => {
      expect(validateIdNumber('KE', 'passport', 'A1234567')).toBe(true);
      expect(validateIdNumber('KE', 'passport', '12345678')).toBe(false);
    });

    it('id_number labels match ID NUMBER but not SERIAL NUMBER', () => {
      const labels = getCountryFormat('KE', 'national_id')!.field_labels.id_number;
      expect(labels.some(r => r.test('ID NUMBER'))).toBe(true);
      expect(labels.some(r => r.test('ID NO: 12345678'))).toBe(true);
      expect(labels.some(r => r.test('SERIAL NUMBER'))).toBe(false);
    });

    it('expiry labels do not match DATE OF ISSUE; DOB does not match DISTRICT OF BIRTH', () => {
      const f = getCountryFormat('KE', 'national_id')!.field_labels;
      expect(f.expiry_date.some(r => r.test('DATE OF ISSUE'))).toBe(false);
      expect(f.date_of_birth.some(r => r.test('DISTRICT OF BIRTH'))).toBe(false);
      expect(f.date_of_birth.some(r => r.test('DATE OF BIRTH'))).toBe(true);
    });
  });

  // French 2021 CNI reading adopted from the Preuvid fork (MIT).
  describe('FR national_id (2021 CNI)', () => {
    const fr = getCountryFormat('FR', 'national_id');
    const matches = (labels: RegExp[], text: string) => labels.some(r => r.test(text));

    it('id_number_regex accepts the 1995 (12-digit) and 2021 (9-char) forms', () => {
      expect(fr!.id_number_regex.test('123456789012')).toBe(true); // 1995 card
      expect(fr!.id_number_regex.test('4LPARD0AP')).toBe(true);    // 2021 card
    });

    it('id_number_regex rejects wrong-length or lowercase values', () => {
      expect(fr!.id_number_regex.test('1234567890')).toBe(false); // 10 digits
      expect(fr!.id_number_regex.test('4lpard0ap')).toBe(false);  // lowercase
    });

    it('reads the bilingual 2021 recto labels', () => {
      expect(matches(fr!.field_labels.name, 'Surname')).toBe(true);
      expect(matches(fr!.field_labels.name, 'Given names')).toBe(true);
      expect(matches(fr!.field_labels.date_of_birth, 'DATE DE NAISS.')).toBe(true);
      expect(matches(fr!.field_labels.expiry_date!, "DATE D'EXPIR.")).toBe(true);
      expect(matches(fr!.field_labels.id_number!, 'N° du document')).toBe(true);
      expect(matches(fr!.field_labels.id_number!, 'Document No')).toBe(true);
    });

    it('still reads the older French labels', () => {
      expect(matches(fr!.field_labels.name, 'Nom')).toBe(true);
      expect(matches(fr!.field_labels.date_of_birth, 'date de naissance')).toBe(true);
    });
  });
});

describe('isLikelyKenyanDocument', () => {
  it('detects the English state header', () => {
    expect(isLikelyKenyanDocument('REPUBLIC OF KENYA\nFULL NAMES\nWANJIKU KAMAU')).toBe(true);
  });

  it('detects the Swahili state header, ignoring case and spacing', () => {
    expect(isLikelyKenyanDocument('Jamhuri   ya Kenya\nKITAMBULISHO')).toBe(true);
  });

  it('does not fire on other documents or empty input', () => {
    expect(isLikelyKenyanDocument('REPUBLIC OF UGANDA\nNATIONAL ID')).toBe(false);
    expect(isLikelyKenyanDocument('CALIFORNIA DRIVER LICENSE')).toBe(false);
    expect(isLikelyKenyanDocument('Kenya Airways boarding pass')).toBe(false);
    expect(isLikelyKenyanDocument('')).toBe(false);
    expect(isLikelyKenyanDocument(null)).toBe(false);
  });
});

describe('refineKenyanNationalId (Maisha-card layouts)', () => {
  // Synthetic text shaped like a real Maisha card's OCR output; the numbers are invented.
  const MAISHA = [
    'JAMHURIYA KENYA KITAMBULISHO CHA TAIFA',
    'REPUBLIC OF KENYA NATIONAL IDENTITY CARD',
    'SURNAME', 'DOE', ' GIVEN NAME JANE WANJIRU',
    'MALE SEX NATIONALITY DATE OF BIRTH',
    'KEN 01.02.1990',
    'PLACE OF BIRTH', 'NAIROBI',
    ' ID NUMBER 12345678 Maisha DATE OF EXPIRY 21.03. 2035 NAMBA',
    'PLACE OF ISSUE', 'NAIROBI',
  ].join('\n');

  it('fills id number, spaced expiry date and nationality when the label matcher missed them', () => {
    const o: any = { nationality: 'OF BIRTH' };
    refineKenyanNationalId(o, MAISHA);
    expect(o).toMatchObject({ document_number: '12345678', expiration_date: '2035-03-21', nationality: 'KEN' });
  });

  it('never overwrites plausible values already extracted', () => {
    const o: any = { document_number: '99999999', expiration_date: '2030-01-01', nationality: 'KENYAN' };
    refineKenyanNationalId(o, MAISHA);
    expect(o).toMatchObject({ document_number: '99999999', expiration_date: '2030-01-01', nationality: 'KENYAN' });
  });

  it('does not read the 9-digit serial number as the ID number', () => {
    const o: any = {};
    refineKenyanNationalId(o, 'SERIAL NUMBER 123456789\nDATE OF BIRTH 01.02.1990');
    expect(o.document_number).toBeUndefined();
  });

  it('rejects impossible dates and does not confuse KENYA with KEN', () => {
    const o: any = {};
    refineKenyanNationalId(o, 'REPUBLIC OF KENYA\nDATE OF EXPIRY 31.02.2035');
    expect(o.expiration_date).toBeUndefined();
    expect(o.nationality).toBeUndefined();
  });

  it('clears a label-fragment nationality when no value can be found', () => {
    const o: any = { nationality: 'OF BIRTH' };
    refineKenyanNationalId(o, 'REPUBLIC OF KENYA');
    expect(o.nationality).toBeUndefined();
  });

  it('is a no-op without text', () => {
    const o: any = { nationality: 'OF BIRTH' };
    refineKenyanNationalId(o, undefined);
    expect(o.nationality).toBe('OF BIRTH');
  });

  it('detects the joined Swahili header JAMHURIYA KENYA', () => {
    expect(isLikelyKenyanDocument('JAMHURIYA KENYA KITAMBULISHO CHA TAIFA')).toBe(true);
  });
});

describe('refineKenyanNationalId: inconsistent reads of the same card', () => {
  // Synthetic text shaped like the failure cases seen on a real card; numbers and names invented.
  const TEXT = [
    'JAMHURIYA KENYA KITAMBULISHO CHA TAIFA',
    'REPUBLIC OF KENYA NATIONAL IDENTITY CARD',
    'SURNAME', 'DOE',
    ' GIVEN NAME JANE WANJIRU',
    'MALE SEX NATIONALITY DATE OF BIRTH',
    'KEN 20.06.1996',
    'PLACE OF BIRTH', 'NAIROBI',
    ' ID NUMBER 12345678 Maisha DATE OF EXPIRY 21.03. 2035 NAMBA',
    'PLACE OF ISSUE', 'NAIROBI',
  ].join('\n');

  it('removes a neighbouring word glued to the ID number', () => {
    const o: any = { document_number: '12345678Maisha' };
    refineKenyanNationalId(o, TEXT);
    expect(o.document_number).toBe('12345678');
  });

  it('strips leaked labels from the name and rebuilds it from the SURNAME/GIVEN NAME lines', () => {
    const o: any = { name: 'PLACE OF BIRTH DOE', full_name: 'PLACE OF BIRTH DOE' };
    refineKenyanNationalId(o, TEXT);
    expect(o.name).toBe('JANE WANJIRU DOE');
    expect(o.full_name).toBe('JANE WANJIRU DOE');
  });

  it('leaves a clean name alone', () => {
    const o: any = { name: 'JANE WANJIRU DOE' };
    refineKenyanNationalId(o, TEXT);
    expect(o.name).toBe('JANE WANJIRU DOE');
  });

  it('keeps a two-word name that merely loses a label', () => {
    const o: any = { name: 'JANE SEX DOE' };
    refineKenyanNationalId(o, 'REPUBLIC OF KENYA');
    expect(o.name).toBe('JANE DOE');
  });

  it('recovers a missing date of birth from the date after the DATE OF BIRTH label', () => {
    const o: any = { expiration_date: '2035-03-21' };
    refineKenyanNationalId(o, TEXT);
    expect(o.date_of_birth).toBe('1996-06-20');
  });

  it('falls back to the only past date when the label and date are separated', () => {
    const o: any = {};
    refineKenyanNationalId(o, 'NATIONALITY KEN\n05.11.1988\nDATE OF EXPIRY 21.03.2035');
    expect(o.date_of_birth).toBe('1988-11-05');
  });

  it('never invents a date of birth when several past dates compete', () => {
    const o: any = {};
    refineKenyanNationalId(o, '05.11.1988 and 02.02.2015 and DATE OF EXPIRY 21.03.2035');
    expect(o.date_of_birth).toBeUndefined();
  });

  it('does not overwrite a date of birth that was already read', () => {
    const o: any = { date_of_birth: '1990-01-01' };
    refineKenyanNationalId(o, TEXT);
    expect(o.date_of_birth).toBe('1990-01-01');
  });
});
