/**
 * International ID Format Registry
 *
 * Country-specific document number patterns, localized field labels,
 * and date format hints for OCR extraction.
 */

import { UK_DL_NUMBER_RE } from './ukDlNumber.js';

export interface CountryDocFormat {
  type: 'drivers_license' | 'national_id' | 'passport';
  id_number_regex: RegExp;
  field_labels: {
    name: RegExp[];
    date_of_birth: RegExp[];
    expiry_date: RegExp[];
    id_number: RegExp[];
    nationality: RegExp[];
    address: RegExp[];
    issuing_authority: RegExp[];
  };
  date_format: 'DMY' | 'MDY' | 'YMD';
  has_mrz: boolean;
}

export interface CountryIdFormat {
  country: string; // ISO alpha-2
  document_types: CountryDocFormat[];
}

// --- Shared label patterns ----------------------------------------

const ENGLISH_LABELS = {
  name: [/full\s*name/i, /\bname\b/i, /surname/i, /given\s*name/i],
  date_of_birth: [/date\s*of\s*birth/i, /dob/i, /born/i, /birth\s*date/i],
  expiry_date: [/expiry/i, /expires/i, /valid\s*until/i, /\bexp\b/i, /expiration/i],
  id_number: [/id\s*no/i, /licence\s*no/i, /license\s*no/i, /\bdln?\b/i, /number/i],
  nationality: [/nationality/i, /citizenship/i],
  address: [/address/i],
  issuing_authority: [/issued\s*by/i, /issuing\s*authority/i, /authority/i],
};

const GERMAN_LABELS = {
  name: [/name/i, /familienname/i, /nachname/i, /vorname/i, /zuname/i],
  date_of_birth: [/geburtsdatum/i, /geburtsort/i, /geb\.?/i, /date\s*of\s*birth/i],
  expiry_date: [/gültig\s*bis/i, /ablaufdatum/i, /ablauf/i, /expiry/i],
  id_number: [/nummer/i, /\bnr\.?\b/i, /ausweis\s*nr/i, /führerschein\s*nr/i, /pass\s*nr/i],
  nationality: [/staatsangehörigkeit/i, /nationality/i],
  address: [/anschrift/i, /wohnort/i, /address/i],
  issuing_authority: [/behörde/i, /ausstellende\s*behörde/i, /ausgestellt\s*von/i, /authority/i],
};

/**
 * Generic EU document layouts.
 *
 * Used as a fallback when a country is not present in the registry below. Driving
 * licences and ID cards across the EU follow harmonised layouts — numbered fields
 * per Directive 2006/126/EC for licences, ICAO MRZ for ID cards and passports — so
 * a country-specific entry is not required to extract them correctly.
 *
 * Without this fallback, any unregistered country falls through to the US-centric
 * extraction path, which cannot read either layout.
 */
export const GENERIC_EU_FORMATS: Record<string, CountryDocFormat> = {
  drivers_license: {
    type: 'drivers_license',
    // EU licence numbers vary widely by member state — accept any reasonable token
    id_number_regex: /^[A-Z0-9\/\-]{4,20}$/i,
    field_labels: GERMAN_LABELS,
    date_format: 'DMY',
    has_mrz: false,
  },
  national_id: {
    type: 'national_id',
    id_number_regex: /^[A-Z0-9]{4,15}$/i,
    field_labels: GERMAN_LABELS,
    date_format: 'DMY',
    has_mrz: true,
  },
  passport: {
    type: 'passport',
    id_number_regex: /^[A-Z0-9]{6,12}$/i,
    field_labels: GERMAN_LABELS,
    date_format: 'DMY',
    has_mrz: true,
  },
};

/**
 * Return a generic EU layout for a document type, or null if unsupported.
 * Callers should use this only when getCountryFormat() yields no country entry.
 */
export function getGenericEUFormat(documentType: string): CountryDocFormat | null {
  return GENERIC_EU_FORMATS[documentType] ?? null;
}

// --- Registry -----------------------------------------------------

export const INTERNATIONAL_ID_FORMATS: Record<string, CountryIdFormat> = {
  // -- English-speaking ------------------------------------------

  GB: {
    country: 'GB',
    document_types: [
      {
        type: 'drivers_license',
        // DVLA number (9-padded surname + trailing issue number tolerated).
        id_number_regex: UK_DL_NUMBER_RE,
        field_labels: {
          ...ENGLISH_LABELS,
          // UK/EU numbered layout: 1 surname · 2 forenames · 3 DOB/place ·
          // 4a issue · 4b expiry · 4c authority · 5 licence no · 8 address
          name: [/^1\.?$/, /^2\.?$/, /surname/i, ...ENGLISH_LABELS.name],
          date_of_birth: [/^3\.?$/, ...ENGLISH_LABELS.date_of_birth],
          expiry_date: [/^4b\.?$/i, /valid\s*to/i, ...ENGLISH_LABELS.expiry_date],
          id_number: [/^5\.?$/, /driving\s*licence/i, /dvla/i, /licence\s*no/i, /\bdln?\b/i, ...ENGLISH_LABELS.id_number],
          address: [/^8\.?$/, ...ENGLISH_LABELS.address],
          issuing_authority: [/^4c\.?$/i, /dvla/i, ...ENGLISH_LABELS.issuing_authority],
        },
        date_format: 'DMY',
        has_mrz: false,
      },
      {
        type: 'national_id',
        id_number_regex: /^\d{9}$/,
        field_labels: ENGLISH_LABELS,
        date_format: 'DMY',
        has_mrz: true,
      },
      {
        type: 'passport',
        id_number_regex: /^\d{9}$/,
        field_labels: ENGLISH_LABELS,
        date_format: 'DMY',
        has_mrz: true,
      },
    ],
  },

  CA: {
    country: 'CA',
    document_types: [
      {
        type: 'drivers_license',
        // Province-specific: ON=A1234-12345-12345, BC=1234567, AB=12-1234-1234
        id_number_regex: /^[A-Z0-9\-]{6,20}$/,
        field_labels: {
          ...ENGLISH_LABELS,
          id_number: [/licence\s*no/i, /permis\s*no/i, /driver'?s?\s*licen[cs]e/i, ...ENGLISH_LABELS.id_number],
          name: [...ENGLISH_LABELS.name, /nom/i, /pr\u00e9nom/i],
          date_of_birth: [...ENGLISH_LABELS.date_of_birth, /date\s*de\s*naissance/i],
        },
        date_format: 'DMY',
        has_mrz: false,
      },
    ],
  },

  AU: {
    country: 'AU',
    document_types: [
      {
        type: 'drivers_license',
        // State-specific: NSW=12345678, VIC=123456789, QLD=12345678
        id_number_regex: /^[A-Z0-9]{6,12}$/,
        field_labels: {
          ...ENGLISH_LABELS,
          id_number: [/licence\s*no/i, /card\s*no/i, ...ENGLISH_LABELS.id_number],
        },
        date_format: 'DMY',
        has_mrz: false,
      },
    ],
  },

  NZ: {
    country: 'NZ',
    document_types: [
      {
        type: 'drivers_license',
        id_number_regex: /^[A-Z]{2}\d{6}$/,
        field_labels: ENGLISH_LABELS,
        date_format: 'DMY',
        has_mrz: false,
      },
    ],
  },

  // -- EU --------------------------------------------------------

  AT: {
    country: 'AT',
    document_types: [
      {
        type: 'drivers_license', // Führerschein (EU-Scheckkarte, Modell 2006/126/EG)
        // Austrian licence numbers are typically 8 digits; older formats use "NNNN/NN"
        id_number_regex: /^(\d{8}|\d{3,5}\/\d{2,4})$/,
        field_labels: GERMAN_LABELS,
        date_format: 'YMD', // Austrian licences print ISO-style 1960-09-08
        has_mrz: false,
      },
      {
        type: 'national_id', // Personalausweis (optional in Austria)
        id_number_regex: /^[A-Z0-9]{7,10}$/i,
        field_labels: GERMAN_LABELS,
        date_format: 'DMY',
        has_mrz: true,
      },
      {
        type: 'passport', // Reisepass
        id_number_regex: /^[A-Z]\s?\d{7}$/i,
        field_labels: GERMAN_LABELS,
        date_format: 'DMY',
        has_mrz: true,
      },
    ],
  },

  DE: {
    country: 'DE',
    document_types: [
      {
        type: 'national_id', // Personalausweis
        id_number_regex: /^[CLMTXY][A-Z0-9]{8}$/,
        field_labels: {
          name: [/name/i, /familienname/i, /vorname/i, /\bnom\b/i],
          date_of_birth: [/geburtsdatum/i, /date\s*of\s*birth/i, /geb\.?/i],
          expiry_date: [/g\u00fcltig\s*bis/i, /ablaufdatum/i, /expiry/i],
          id_number: [/ausweis\s*nr/i, /personalausweis/i, /karten\s*nr/i, /id\s*no/i],
          nationality: [/staatsangeh\u00f6rigkeit/i, /nationality/i],
          address: [/anschrift/i, /wohnort/i, /address/i],
          issuing_authority: [/ausstellende\s*beh\u00f6rde/i, /authority/i],
        },
        date_format: 'DMY',
        has_mrz: true,
      },
      {
        type: 'drivers_license', // Fuehrerschein
        id_number_regex: /^[A-Z0-9]{11}$/,
        field_labels: {
          name: [/name/i, /familienname/i, /vorname/i, /\bnom\b/i],
          date_of_birth: [/geburtsdatum/i, /geb\.?/i, /date\s*of\s*birth/i],
          expiry_date: [/g\u00fcltig\s*bis/i, /ablaufdatum/i, /expiry/i],
          id_number: [/f\u00fchrerschein\s*nr/i, /karten\s*nr/i, /licence\s*no/i, /id\s*no/i],
          nationality: [/staatsangeh\u00f6rigkeit/i, /nationality/i],
          address: [/anschrift/i, /wohnort/i, /address/i],
          issuing_authority: [/ausstellende\s*beh\u00f6rde/i, /authority/i],
        },
        date_format: 'DMY',
        has_mrz: false,
      },
    ],
  },

  FR: {
    country: 'FR',
    document_types: [
      {
        type: 'national_id', // Carte nationale d'identite (CNI)
        // 12 digits (1995 card) or 9 alphanumeric characters (2021 card).
        // Ported from the Preuvid fork (MIT). This field is not read by any
        // gate or risk score; it only widens candidate matching.
        id_number_regex: /^(?:\d{12}|[A-Z0-9]{9})$/,
        field_labels: {
          // "Surname" and "Given names" split the surname from the given names
          // in the 2021 card's bilingual labels ("NOM / Surname",
          // "Prenoms / Given names"). Without them only the first "nom" label
          // was read, so the 2021 CNI recto gave the surname without given names.
          name: [/surname/i, /given\s*names?/i, /nom/i, /pr\u00e9nom/i, /name/i, /pr\u00e9noms/i],
          // 2021 recto labels: "DATE DE NAISS.", "DATE D'EXPIR.", "N du document".
          date_of_birth: [/date\s*de\s*naissance/i, /date\s*de\s*naiss/i, /n\u00e9\s*le/i, /date\s*of\s*birth/i],
          expiry_date: [/date\s*d'expiration/i, /date\s*d['\u2019]?\s*expir/i, /valable\s*jusqu/i, /expiry/i],
          id_number: [/n\u00b0\s*carte/i, /n\u00b0\s*du\s*document/i, /document\s*no/i, /num\u00e9ro/i, /carte\s*nationale/i, /id\s*no/i],
          nationality: [/nationalit\u00e9/i, /nationality/i],
          address: [/adresse/i, /domicile/i, /address/i],
          issuing_authority: [/d\u00e9livr\u00e9\s*par/i, /autorit\u00e9/i, /authority/i],
        },
        date_format: 'DMY',
        has_mrz: true,
      },
      {
        type: 'drivers_license', // Permis de conduire
        id_number_regex: /^\d{12}$/,
        field_labels: {
          name: [/nom/i, /pr\u00e9nom/i, /name/i],
          date_of_birth: [/date\s*de\s*naissance/i, /n\u00e9\s*le/i, /date\s*of\s*birth/i],
          expiry_date: [/date\s*d'expiration/i, /valable\s*jusqu/i, /expiry/i],
          id_number: [/permis\s*no/i, /num\u00e9ro/i, /licence\s*no/i],
          nationality: [/nationalit\u00e9/i, /nationality/i],
          address: [/adresse/i, /domicile/i, /address/i],
          issuing_authority: [/d\u00e9livr\u00e9\s*par/i, /pr\u00e9fecture/i, /authority/i],
        },
        date_format: 'DMY',
        has_mrz: false,
      },
    ],
  },

  HT: {
    // Haiti — Carte d'Identification Nationale (CIN) issued by ONI.
    // Bilingual layout: French labels paired with Haitian Creole (Kreyòl) translations.
    // Passport issued by DIE, ICAO 9303 compliant with standard 2×44 MRZ.
    country: 'HT',
    document_types: [
      {
        type: 'national_id', // Carte d'Identification Nationale (CIN)
        // Post-2014 CIN uses a 14-digit NIN derived from NIF algorithm, but older cards
        // and the specimen-visible "Numéro de carte" use 9-char alphanumeric (e.g., T1K2N89G7).
        // Accept both formats.
        id_number_regex: /^(?:\d{14}|[A-Z0-9]{8,12})$/,
        field_labels: {
          // "Nom / Siyati" = surname (French / Kreyòl). "Prénom / Non" = given name.
          // Note: French "Nom" and Kreyòl "Non" are confusingly similar but distinct labels.
          // Pattern sources include "surname"/"given" keywords so InternationalExtractor's
          // surname/given filter (which matches regex source, not the regex itself) routes
          // them to the right side of the name split. \b anchors prevent "nom" from firing
          // inside "prenom".
          name: [
            /surname|\bsiyati\b|\bnom\b/i,       // → surnamePatterns (filter hits "surname")
            /given|\bpr[eé]nom\b|\bnon\b/i,      // → givenPatterns   (filter hits "given")
            /\bname\b/i,
          ],
          date_of_birth: [/date\s*de\s*naissance/i, /dat\s*(?:ou\s*)?f[eè]t/i, /n[eé]\s*le/i, /date\s*of\s*birth/i, /dob/i],
          expiry_date: [/date\s*d'?\s*expiration/i, /dat\s*kat\s*la\s*fini/i, /valable\s*jusqu/i, /expiry/i, /expiration/i],
          id_number: [/num[eé]ro\s*de\s*carte/i, /nimewo\s*kat\s*la/i, /n[°o]\s*cin/i, /num[eé]ro\s*d'?\s*identification/i, /nimewo\s*idantifikasyon/i, /id\s*no/i],
          nationality: [/nationalit[eé]/i, /nasyonalite/i, /ha[iï]tien/i, /ayisyen/i, /nationality/i],
          address: [/lieu\s*de\s*naissance/i, /kote\s*(?:ou\s*)?f[eè]t/i, /adresse/i, /domicile/i, /address/i],
          issuing_authority: [/oni/i, /office\s*national\s*d'?\s*identification/i, /authority/i],
        },
        date_format: 'DMY', // French / Kreyòl convention: DD-MM-YYYY
        has_mrz: false,
      },
      {
        type: 'passport', // Haitian biometric passport issued by DIE
        // ICAO format: typically letter(s) + digits. Exact pattern unverified against
        // a real specimen, so accept the broad ICAO-compatible pattern.
        id_number_regex: /^[A-Z]{1,2}\d{6,8}$/,
        field_labels: {
          name: [/\bnom\b/i, /\bsurname\b/i, /\bpr[eé]nom\b/i, /given\s*name/i, /name/i],
          date_of_birth: [/date\s*de\s*naissance/i, /date\s*of\s*birth/i, /dob/i],
          expiry_date: [/date\s*d'?\s*expiration/i, /date\s*of\s*expiry/i, /expiry/i],
          id_number: [/passeport\s*n[°o]/i, /passport\s*no/i, /num[eé]ro/i, /id\s*no/i],
          nationality: [/nationalit[eé]/i, /nationality/i, /ha[iï]tien/i],
          address: [/adresse/i, /address/i],
          issuing_authority: [/die/i, /direction\s*de\s*l'immigration/i, /authority/i],
        },
        date_format: 'DMY',
        has_mrz: true, // standard 2×44 ICAO MRZ
      },
    ],
  },

  IT: {
    country: 'IT',
    document_types: [
      {
        type: 'national_id', // Carta d'identita
        id_number_regex: /^[A-Z]{2}\d{5}[A-Z]{2}$/,
        field_labels: {
          name: [/cognome/i, /nome/i, /name/i],
          date_of_birth: [/data\s*di\s*nascita/i, /nato\s*il/i, /date\s*of\s*birth/i],
          expiry_date: [/scadenza/i, /valido\s*fino/i, /expiry/i],
          id_number: [/carta\s*d/i, /numero/i, /id\s*no/i],
          nationality: [/cittadinanza/i, /nazionalit\u00e0/i, /nationality/i],
          address: [/residenza/i, /indirizzo/i, /address/i],
          issuing_authority: [/rilasciato\s*da/i, /comune/i, /authority/i],
        },
        date_format: 'DMY',
        has_mrz: true,
      },
    ],
  },

  ES: {
    country: 'ES',
    document_types: [
      {
        type: 'national_id', // DNI
        id_number_regex: /^\d{8}[A-Z]$/,
        field_labels: {
          name: [/apellidos/i, /nombre/i, /name/i],
          date_of_birth: [/fecha\s*de\s*nacimiento/i, /nacimiento/i, /date\s*of\s*birth/i],
          expiry_date: [/validez/i, /fecha\s*de\s*caducidad/i, /expiry/i],
          id_number: [/d\.?n\.?i\.?\s*no/i, /n\u00famero/i, /id\s*no/i],
          nationality: [/nacionalidad/i, /nationality/i],
          address: [/domicilio/i, /direcci\u00f3n/i, /address/i],
          issuing_authority: [/expedido\s*por/i, /authority/i],
        },
        date_format: 'DMY',
        has_mrz: true,
      },
    ],
  },

  NL: {
    country: 'NL',
    document_types: [
      {
        type: 'national_id',
        id_number_regex: /^[A-Z]{2}[A-Z0-9]{6}\d$/,
        field_labels: {
          name: [/achternaam/i, /voornamen/i, /naam/i, /name/i],
          date_of_birth: [/geboortedatum/i, /date\s*of\s*birth/i],
          expiry_date: [/geldig\s*tot/i, /vervaldatum/i, /expiry/i],
          id_number: [/documentnummer/i, /id\s*no/i],
          nationality: [/nationaliteit/i, /nationality/i],
          address: [/adres/i, /address/i],
          issuing_authority: [/afgegeven\s*door/i, /authority/i],
        },
        date_format: 'DMY',
        has_mrz: true,
      },
    ],
  },

  // -- Balkans ---------------------------------------------------

  AL: {
    country: 'AL',
    document_types: [
      {
        type: 'national_id', // Leternjoftim / Karte Identiteti
        id_number_regex: /^[A-Z0-9]{8,10}$/,
        field_labels: {
          name: [/mbiemri\/surname/i, /emri\/given\s*name/i, /surname/i, /given\s*name/i, /name/i],
          date_of_birth: [/dat[\u00eb e]lindja\/date\s*of\s*birth/i, /date\s*of\s*birth/i, /dob/i, /born/i],
          expiry_date: [/skadimit\/date\s*of\s*expiry/i, /date\s*of\s*expiry/i, /skadimit/i, /expiry/i, /expires/i],
          id_number: [/nr\.?\s*personal\/personal\s*no/i, /personal\s*no/i, /id\s*no/i],
          nationality: [/shtet[\u00eb e]sia\/nationality/i, /nationality/i, /citizenship/i],
          address: [/vendbanimi\/place/i, /adresa/i, /address/i],
          issuing_authority: [/autoriteti\s*leshues\/authority/i, /authority/i],
        },
        date_format: 'DMY',
        has_mrz: true,
      },
    ],
  },

  // -- Latin America --------------------------------------------

  BR: {
    country: 'BR',
    document_types: [
      {
        type: 'drivers_license', // CNH
        id_number_regex: /^\d{11}$/,
        field_labels: {
          name: [/nome/i, /name/i],
          date_of_birth: [/data\s*de?\s*nascimento/i, /nascimento/i, /date\s*of\s*birth/i],
          expiry_date: [/validade/i, /vencimento/i, /expiry/i],
          id_number: [/registro/i, /n\u00b0\s*registro/i, /cnh/i, /id\s*no/i],
          nationality: [/nacionalidade/i, /nationality/i],
          address: [/endere\u00e7o/i, /address/i],
          issuing_authority: [/detran/i, /authority/i],
        },
        date_format: 'DMY',
        has_mrz: false,
      },
    ],
  },

  MX: {
    country: 'MX',
    document_types: [
      {
        type: 'national_id', // INE / IFE
        id_number_regex: /^[A-Z]{6}\d{8}[A-Z0-9]{3}$/,
        field_labels: {
          name: [/nombre/i, /apellido/i, /name/i],
          date_of_birth: [/fecha\s*de\s*nacimiento/i, /nacimiento/i, /date\s*of\s*birth/i],
          expiry_date: [/vigencia/i, /vence/i, /expiry/i],
          id_number: [/clave\s*de\s*elector/i, /credencial/i, /ine/i, /id\s*no/i],
          nationality: [/nacionalidad/i, /nationality/i],
          address: [/domicilio/i, /direcci\u00f3n/i, /address/i],
          issuing_authority: [/ine/i, /authority/i],
        },
        date_format: 'DMY',
        has_mrz: false,
      },
    ],
  },

  AR: {
    country: 'AR',
    document_types: [
      {
        type: 'national_id', // DNI
        id_number_regex: /^\d{7,8}$/,
        field_labels: {
          name: [/apellido/i, /nombre/i, /name/i],
          date_of_birth: [/fecha\s*de\s*nacimiento/i, /nacimiento/i, /date\s*of\s*birth/i],
          expiry_date: [/vencimiento/i, /fecha\s*de\s*vencimiento/i, /expiry/i],
          id_number: [/d\.?n\.?i\.?\s*no?/i, /n\u00famero/i, /id\s*no/i],
          nationality: [/nacionalidad/i, /nationality/i],
          address: [/domicilio/i, /address/i],
          issuing_authority: [/renaper/i, /authority/i],
        },
        date_format: 'DMY',
        has_mrz: true,
      },
    ],
  },

  // -- Asia-Pacific ----------------------------------------------

  JP: {
    country: 'JP',
    document_types: [
      {
        type: 'drivers_license',
        id_number_regex: /^\d{12}$/,
        field_labels: {
          name: [/\u6c0f\u540d/i, /name/i],
          date_of_birth: [/\u751f\u5e74\u6708\u65e5/i, /date\s*of\s*birth/i],
          expiry_date: [/\u6709\u52b9\u671f\u9650/i, /expiry/i],
          id_number: [/\u514d\u8a31\u8a3c\u756a\u53f7/i, /\u756a\u53f7/i, /id\s*no/i],
          nationality: [/\u56fd\u7c4d/i, /nationality/i],
          address: [/\u4f4f\u6240/i, /address/i],
          issuing_authority: [/\u516c\u5b89\u59d4\u54e1\u4f1a/i, /authority/i],
        },
        date_format: 'YMD',
        has_mrz: false,
      },
    ],
  },

  KR: {
    country: 'KR',
    document_types: [
      {
        type: 'drivers_license',
        id_number_regex: /^\d{2}-\d{2}-\d{6}-\d{2}$/,
        field_labels: {
          name: [/\uc131\uba85/i, /\uc774\ub984/i, /name/i],
          date_of_birth: [/\uc0dd\ub144\uc6d4\uc77c/i, /date\s*of\s*birth/i],
          expiry_date: [/\uc720\ud6a8\uae30\uac04/i, /expiry/i],
          id_number: [/\uba74\ud5c8\ubc88\ud638/i, /\ubc88\ud638/i, /id\s*no/i],
          nationality: [/\uad6d\uc801/i, /nationality/i],
          address: [/\uc8fc\uc18c/i, /address/i],
          issuing_authority: [/\uacbd\ucc30\uccad/i, /authority/i],
        },
        date_format: 'YMD',
        has_mrz: false,
      },
    ],
  },

  IN: {
    country: 'IN',
    document_types: [
      {
        type: 'national_id', // Aadhaar
        id_number_regex: /^\d{12}$/,
        field_labels: {
          name: [...ENGLISH_LABELS.name, /\u0928\u093e\u092e/i],
          date_of_birth: [...ENGLISH_LABELS.date_of_birth, /\u091c\u0928\u094d\u092e\s*\u0924\u093f\u0925\u093f/i],
          expiry_date: ENGLISH_LABELS.expiry_date,
          id_number: [/aadhaar/i, /\u0906\u0927\u093e\u0930/i, ...ENGLISH_LABELS.id_number],
          nationality: ENGLISH_LABELS.nationality,
          address: [...ENGLISH_LABELS.address, /\u092a\u0924\u093e/i],
          issuing_authority: ENGLISH_LABELS.issuing_authority,
        },
        date_format: 'DMY',
        has_mrz: false,
      },
      {
        type: 'drivers_license',
        // State prefix + digits, e.g., DL-1420110012345
        id_number_regex: /^[A-Z]{2}-?\d{13,}$/,
        field_labels: ENGLISH_LABELS,
        date_format: 'DMY',
        has_mrz: false,
      },
    ],
  },

  SG: {
    country: 'SG',
    document_types: [
      {
        type: 'national_id', // NRIC
        id_number_regex: /^[STFGM]\d{7}[A-Z]$/,
        field_labels: ENGLISH_LABELS,
        date_format: 'DMY',
        has_mrz: false,
      },
    ],
  },

  // -- Africa -----------------------------------------------------
  // Kenya (Tambua eKYC addition).
  // UNVERIFIED against live cards: layouts below follow the legacy laminated
  // national ID (FULL NAMES / ID NUMBER / SERIAL NUMBER / DISTRICT OF BIRTH /
  // PLACE OF ISSUE / DATE OF ISSUE, dd.mm.yyyy) and the ICAO passport. Re-check
  // against real specimens, especially the newer Maisha card, before production.
  KE: {
    country: 'KE',
    document_types: [
      {
        type: 'national_id',
        // Legacy ID numbers are 7-8 digits; allow up to 9 for newer numbering.
        // Deliberately excludes the 9-digit SERIAL NUMBER label (see id_number labels).
        id_number_regex: /^\d{7,9}$/,
        field_labels: {
          name: [/full\s*names?/i, /surname/i, /given\s*names?/i, /\bnames?\b/i],
          date_of_birth: [/date\s*of\s*birth/i, /\bdob\b/i],
          // The legacy card carries no expiry date, so only an explicit label matches.
          // "DATE OF ISSUE" must never be read as expiry.
          expiry_date: [/valid\s*(?:until|to)/i, /expiry/i, /expires/i, /date\s*of\s*expiry/i],
          // Not the generic /number/ label: it would capture SERIAL NUMBER.
          id_number: [/\bid\s*(?:no|number)\b/i, /identity\s*(?:no|number)/i, /namba(?:ri)?\s*ya\s*kitambulisho/i],
          nationality: [/nationality/i, /citizenship/i],
          address: [],
          issuing_authority: [/place\s*of\s*issue/i],
        },
        date_format: 'DMY',
        has_mrz: false,
      },
      {
        type: 'passport',
        // Letter followed by 7 digits (e.g. A1234567); loose enough for series changes.
        id_number_regex: /^[A-Z]\d{6,8}$/,
        field_labels: ENGLISH_LABELS,
        date_format: 'DMY',
        has_mrz: true,
      },
    ],
  },

  PH: {
    country: 'PH',
    document_types: [
      {
        type: 'national_id', // PhilSys ID
        id_number_regex: /^\d{4}-\d{4}-\d{4}-\d{4}$/,
        field_labels: ENGLISH_LABELS,
        date_format: 'DMY',
        has_mrz: false,
      },
      {
        type: 'drivers_license',
        id_number_regex: /^[A-Z]\d{2}-\d{2}-\d{6}$/,
        field_labels: ENGLISH_LABELS,
        date_format: 'DMY',
        has_mrz: false,
      },
    ],
  },

  TH: {
    country: 'TH',
    document_types: [
      {
        type: 'national_id',
        id_number_regex: /^\d{1}-\d{4}-\d{5}-\d{2}-\d{1}$/,
        field_labels: {
          name: [/\u0e0a\u0e37\u0e48\u0e2d/i, ...ENGLISH_LABELS.name],
          date_of_birth: [/\u0e40\u0e01\u0e34\u0e14\u0e27\u0e31\u0e19\u0e17\u0e35\u0e48/i, ...ENGLISH_LABELS.date_of_birth],
          expiry_date: [/\u0e2b\u0e21\u0e14\u0e2d\u0e32\u0e22\u0e38/i, ...ENGLISH_LABELS.expiry_date],
          id_number: [/\u0e40\u0e25\u0e02\u0e1b\u0e23\u0e30\u0e08\u0e33\u0e15\u0e31\u0e27/i, ...ENGLISH_LABELS.id_number],
          nationality: [/\u0e2a\u0e31\u0e0d\u0e0a\u0e32\u0e15\u0e34/i, ...ENGLISH_LABELS.nationality],
          address: [/\u0e17\u0e35\u0e48\u0e2d\u0e22\u0e39\u0e48/i, ...ENGLISH_LABELS.address],
          issuing_authority: ENGLISH_LABELS.issuing_authority,
        },
        date_format: 'DMY',
        has_mrz: false,
      },
    ],
  },

  VN: {
    country: 'VN',
    document_types: [
      {
        type: 'national_id', // CCCD
        id_number_regex: /^\d{12}$/,
        field_labels: {
          name: [/h\u1ecd\s*v\u00e0\s*t\u00ean/i, /h\u1ecd\s*t\u00ean/i, ...ENGLISH_LABELS.name],
          date_of_birth: [/ng\u00e0y\s*sinh/i, ...ENGLISH_LABELS.date_of_birth],
          expiry_date: [/c\u00f3\s*gi\u00e1\s*tr\u1ecb\s*\u0111\u1ebfn/i, ...ENGLISH_LABELS.expiry_date],
          id_number: [/s\u1ed1/i, /cccd/i, ...ENGLISH_LABELS.id_number],
          nationality: [/qu\u1ed1c\s*t\u1ecbch/i, ...ENGLISH_LABELS.nationality],
          address: [/n\u01a1i\s*th\u01b0\u1eddng\s*tr\u00fa/i, ...ENGLISH_LABELS.address],
          issuing_authority: ENGLISH_LABELS.issuing_authority,
        },
        date_format: 'DMY',
        has_mrz: true,
      },
    ],
  },
};

/**
 * Get the format definition for a country + document type.
 * Returns null if the country or document type is not in the registry.
 */
export function getCountryFormat(
  country: string,
  documentType: string,
): CountryDocFormat | null {
  const countryDef = INTERNATIONAL_ID_FORMATS[country.toUpperCase()];
  if (!countryDef) return null;

  return countryDef.document_types.find(d => d.type === documentType) || null;
}

/**
 * Deterministic Kenya detector for OCR text. Kenyan IDs carry no MRZ on the legacy
 * card, so the issuing country cannot be read from a checksum. When the caller
 * supplies no country, the English or Swahili state header ("REPUBLIC OF KENYA" /
 * "JAMHURI YA KENYA") lets the engine still route to the KE registry rather than
 * the generic path, which mistakes the 9-digit SERIAL NUMBER for the ID number.
 */
export function isLikelyKenyanDocument(rawText: string | null | undefined): boolean {
  if (!rawText) return false;
  return /\bREPUBLIC\s+OF\s+KENYA\b/i.test(rawText) || /\bJAMHURI\s*YA\s*KENYA\b/i.test(rawText);
}

/**
 * How much of the text looks like a Kenyan ID card read the right way up: printed labels and
 * the start of a machine-readable line. Upside-down or sideways photos come out of the OCR as
 * noise and score 0-1; an upright card scores 3 or more. Used only to choose between two
 * readings of the same image (as-is vs turned 180 degrees), never to decide a verification.
 */
export function kenyanBackTextScore(rawText: string | null | undefined): number {
  if (!rawText) return 0;
  const marks: RegExp[] = [
    /\bJAMHURI\b/i, /\bREPUBLIC\s+OF\s+KENYA\b/i, /\bDATE\s*OF\s*ISSUE\b/i, /\bDATE\s*OF\s*BIRTH\b/i,
    /\bSERIAL\s*N\w*/i, /\bID\s*N(?:O|UM\w*)\b/i, /\bFULL\s*NAMES?\b/i, /\bPLACE\s*OF\s*ISSUE\b/i,
    /\bDISTRICT\b/i, /\bHOLDER.?S?\s*SIGN/i, /\bPRINCIPAL\s*REGISTRAR/i, /\bSUB-?LOCATION\b/i, /\bCOUNTY\b/i,
    /(?:^|\n)\s*ID(?:KEN|KYA)\d/,
  ];
  return marks.reduce((n, re) => n + (re.test(rawText) ? 1 : 0), 0);
}

/** A real calendar date as YYYY-MM-DD, or null. */
function toIsoDate(d: string, m: string, y: string): string | null {
  const day = Number(d), month = Number(m), year = Number(y);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Printed labels and headers that must never be part of a person's name. */
const KE_NAME_LABELS = /\b(?:PLACE\s+OF\s+(?:BIRTH|ISSUE)|DATE\s+OF\s+(?:BIRTH|EXPIRY|ISSUE)|DISTRICT\s+OF\s+BIRTH|ID\s+NUMBER|SERIAL\s+NUMBER|NATIONALITY|SURNAME|GIVEN\s+NAMES?|FULL\s+NAMES?|HOLDER'?S?\s+SIGN(?:ATURE)?|SIGNATURE|NAMBA|MAISHA|REPUBLIC\s+OF\s+KENYA|JAMHURI\s*YA\s*KENYA|KITAMBULISHO(?:\s+CHA\s+TAIFA)?|NATIONAL\s+IDENTITY\s+CARD|SEX|MALE|FEMALE)\b/gi;

/** Looks like a field label or fragment of one rather than a nationality value. */
const KE_LABEL_FRAGMENT = /\b(?:date|birth|place|issue|expiry|sex|of|number|namba|serial|names?)\b/i;

/**
 * Deterministic second pass for the Kenyan national ID (incl. the Maisha card).
 * The generic label matcher misses three layouts on these cards:
 *   - "ID NUMBER 12345678 Maisha DATE OF EXPIRY ..." (value on the same line as other labels)
 *   - "21.03. 2035" (a space after the dot inside a date)
 *   - "NATIONALITY" with the value ("KEN") on a later line, so the next label is captured instead
 * It only fills a field that is missing (or, for nationality, is clearly a label), never
 * overwrites a plausible value, and never reads the 9-digit SERIAL NUMBER as the ID number.
 */
export function refineKenyanNationalId(
  ocr: { name?: string; full_name?: string; date_of_birth?: string; document_number?: string; expiration_date?: string; nationality?: string; sex?: string; date_of_issue?: string; serial_number?: string; document_variant?: string },
  rawText: string | null | undefined,
): void {
  if (!rawText) return;

  // ── Older (second-generation) card: SERIAL NUMBER + ID NUMBER on the top line, a DATE OF ISSUE,
  // and no expiry date or nationality printed anywhere. Marked so that later steps treat those
  // two fields as "not on this card" rather than "could not be read".
  const gen2 = /\bSERIAL\s*N\w*/i.test(rawText) && /\bDATE\s*OF\s*ISSUE\b/i.test(rawText)
    && !/\bDATE\s*OF\s*EXPIRY\b/i.test(rawText) && !/\bMAISHA\b/i.test(rawText);
  if (gen2) {
    ocr.document_variant = 'KE_GEN2';
    const serial = rawText.match(/\bSERIAL\s*N\w*[\s:.\-]*(\d{9})(?!\d)/i);
    if (serial) ocr.serial_number = serial[1];
    const issued = rawText.match(/\bDATE\s*OF\s*ISSUE\b[\s:.\-]*(\d{1,2})\s*[.\-\/]\s*(\d{1,2})\s*[.\-\/]\s*(\d{4})(?!\d)/i);
    if (issued) {
      const iso = toIsoDate(issued[1], issued[2], issued[3]);
      if (iso) ocr.date_of_issue = iso;
    }
  }

  // ── ID number: exactly 7-9 digits. A label's neighbour must not stick to it ("12345678Maisha").
  // The label itself is often truncated by the camera ("ID NUMBE"), so NUM + anything is enough.
  // The camera often drops or garbles the I of the label ("D NUMBER", "(D NUMBER", "1D NUMBER"),
  // so the label is: an optional stray I/1/l/|/( then D, then NO / NUMBER. The lookbehind keeps it
  // from matching inside another word.
  let idLabelled = rawText.match(/(?<![A-Za-z])[I1l|(\[]?D\s*N(?:O|UM\w*)\b[\s:.\-]*(\d{7,9})(?!\d)/i);
  if (!idLabelled && gen2) {
    // "SERIAL NUMBER: 249368662 SIN NUMBER: 39044627": the camera reads "ID" as "SIN" and the two
    // numbers share a line. Take the number after the second NUMBER label (7-8 digits; the
    // 9-digit one is the serial).
    const withoutSerial = rawText.replace(/\bSERIAL\s*N\w*[\s:.\-]*\d{9}(?!\d)/i, ' ');
    idLabelled = withoutSerial.match(/\bN(?:O|UM\w*)\b[\s:.\-]*(\d{7,8})(?!\d)/i);
  }
  // Failing that, a line that is nothing but 8 digits. The vertical serial number is 9, and
  // anything else (dates, phone-like runs) has separators, so an 8-digit line is the ID number
  // only when there is exactly one.
  const loneEight = [...rawText.matchAll(/^\s*(\d{8})\s*$/gm)].map(m => m[1]);
  const idFallback = [...new Set(loneEight)].length === 1 ? loneEight[0] : null;
  // Maisha card with the ID NUMBER label unread: the number is the 9 digits printed directly above
  // the DATE OF EXPIRY label. (The serial number is printed vertically at the card's edge, so it
  // is never the run that sits on the line before that label.)
  const idBeforeExpiry = gen2 ? null
    : rawText.match(/(?<!\d)(\d{9})(?!\d)[^\n\d]*\n\s*DATE\s*OF\s*EXPIRY\b/i);
  if (!ocr.document_number) {
    if (idLabelled) ocr.document_number = idLabelled[1];
    else if (idBeforeExpiry) ocr.document_number = idBeforeExpiry[1];
    else if (idFallback) ocr.document_number = idFallback;
  } else if (idLabelled && ocr.document_number !== idLabelled[1]
      && (ocr.document_number === ocr.serial_number || (ocr.document_number.length === 9 && idLabelled[1].length < 9))) {
    // The generic reader took the SERIAL NUMBER for the ID number (both are digit runs on the
    // same line). A number that follows an ID label is the ID number, so it wins.
    ocr.document_number = idLabelled[1];
  } else if (!/^\d{7,9}$/.test(ocr.document_number)) {
    const glued = ocr.document_number.match(/^(\d{7,9})(?=[A-Za-z])/);
    if (idLabelled) ocr.document_number = idLabelled[1];
    else if (glued) ocr.document_number = glued[1];
  }

  // ── Expiry
  if (!ocr.expiration_date) {
    // A comma is sometimes read for a full stop ("29,01.2036").
    const m = rawText.match(/\bDATE\s*OF\s*EXPIRY\b[\s:.\-]*(\d{1,2})\s*[.,\-\/]\s*(\d{1,2})\s*[.,\-\/]\s*(\d{4})(?!\d)/i);
    if (m) {
      const iso = toIsoDate(m[1], m[2], m[3]);
      if (iso) ocr.expiration_date = iso;
    }
  }

  // Expiry fallback: the only future date on the card (never on the older card: it has none).
  if (!ocr.expiration_date && !gen2) {
    const todayIso = new Date().toISOString().slice(0, 10);
    const future = [...rawText.matchAll(/(?<!\d)(\d{1,2})\s*[.,\-\/]\s*(\d{1,2})\s*[.,\-\/]\s*(\d{4})(?!\d)/g)]
      .map(m => toIsoDate(m[1], m[2], m[3]))
      .filter((d): d is string => !!d && d > todayIso && d <= '2100-01-01');
    const unique = [...new Set(future)];
    if (unique.length === 1) ocr.expiration_date = unique[0];
  }

  // ── Date of birth: the date right after the DATE OF BIRTH label, else the only past date left.
  if (!ocr.date_of_birth) {
    const DATE = /(?<!\d)(\d{1,2})\s*[.,\-\/]\s*(\d{1,2})\s*[.,\-\/]\s*(\d{4})(?!\d)/;
    const today = new Date().toISOString().slice(0, 10);
    const after = rawText.match(/\bDATE\s*OF\s*BIRTH\b([\s\S]{0,80})/i);
    let dob: string | null = null;
    if (after) {
      const m = after[1].match(DATE);
      if (m) dob = toIsoDate(m[1], m[2], m[3]);
    }
    if (!dob) {
      const found = [...rawText.matchAll(new RegExp(DATE.source, 'g'))]
        .map(m => toIsoDate(m[1], m[2], m[3]))
        .filter((d): d is string => !!d && d < today && d !== ocr.expiration_date && d >= '1900-01-01');
      const unique = [...new Set(found)];
      if (unique.length === 1) dob = unique[0];
    }
    if (dob && dob < today) ocr.date_of_birth = dob;
  }

  // ── Name. Built from the SURNAME and GIVEN NAME lines, each cut at the first stray label or
  // digit ("HARRISON MUIRURI SEX NATIONALITY ... MALI F KEN" is one OCR line on the real card).
  const cleanName = (n: string) => n.replace(KE_NAME_LABELS, ' ').replace(/\s+/g, ' ').trim();
  const STOP = '(?=\\b(?:SEX|NATIONALITY|DATE|PLACE|ID|NUMBE\\w*|MAL[EI1]|FEMALE|KEN|NAMBA|MAISHA|SURNAME|GIVEN)\\b|\\d|\\n|$)';
  const labelled = (label: string) => {
    const m = rawText.match(new RegExp(`\\b${label}\\b[\\s:]*([A-Z][A-Z'\\- ]*?)\\s*${STOP}`));
    const v = m ? cleanName(m[1]) : '';
    return v.split(' ').filter(t => t.length >= 2).join(' ');
  };
  const surname = labelled('SURNAME');
  const given = labelled('GIVEN\\s*NAMES?');
  const current = ocr.name ?? ocr.full_name ?? '';
  const cleaned = current ? cleanName(current) : '';
  const STRAY = /\b(?:MAL[EI1]|FEMALE|SEX|KEN|NATIONALITY)\b|(?:^|\s)[A-Z](?=\s|$)/;
  let next = cleaned;
  if (surname && given && (!cleaned || STRAY.test(cleaned) || cleaned.split(' ').filter(Boolean).length < 2)) {
    next = `${given} ${surname}`;
  }
  if (next && next !== current) {
    ocr.name = next;
    if (ocr.full_name !== undefined || !current) ocr.full_name = next;
  }

  // ── Sex: MALE / MALI / FEMALE printed on the card (the camera often turns the E into an I).
  if (/\bFEMALE\b/i.test(rawText)) ocr.sex = 'F';
  else if (/\bMAL[EI1]\b/i.test(rawText)) ocr.sex = 'M';

  const nat = (ocr.nationality ?? '').trim();
  // Any value that is KEN plus neighbouring text ("F KEN 20.06.1996": sex and birth date
  // read into the same cell) is just KEN. "KENYA" does not match \bKEN\b.
  if (nat && nat !== 'KEN' && /\bKEN\b/.test(nat.toUpperCase())) {
    ocr.nationality = 'KEN';
  } else if (!nat || KE_LABEL_FRAGMENT.test(nat)) {
    // "KEN" as its own upper-case token; "KENYA" in the header does not match \bKEN\b.
    if (/\bKEN\b/.test(rawText)) ocr.nationality = 'KEN';
    else if (nat) ocr.nationality = undefined;
  }
}

/**
 * Validate a document number against the country-specific format.
 */
export function validateIdNumber(country: string, documentType: string, idNumber: string): boolean {
  const format = getCountryFormat(country, documentType);
  if (!format) return true; // No format = no validation constraint
  return format.id_number_regex.test(idNumber);
}

/**
 * International document header noise phrases to filter out during OCR.
 */
export const INTERNATIONAL_HEADER_NOISE = new Set([
  // English
  'driver license', 'drivers license', "driver's license",
  'driver licence', 'drivers licence', 'driving licence',
  'identification card', 'id card', 'identity card',
  'passport', 'national id', 'real id',
  // German
  'personalausweis', 'f\u00fchrerschein', 'bundesrepublik deutschland',
  // French
  "carte nationale d'identit\u00e9", 'permis de conduire', 'r\u00e9publique fran\u00e7aise',
  // Haiti — French + Haitian Creole
  "r\u00e9publique d'ha\u00efti", "repiblik dayiti",
  "carte d'identification nationale", "kat idantifikasyon nasyonal",
  // Italian
  "carta d'identit\u00e0", 'patente di guida', 'repubblica italiana',
  // Spanish
  'documento nacional de identidad', 'permiso de conducir',
  'instituto nacional electoral',
  // Portuguese
  'carteira nacional de habilita\u00e7\u00e3o', 'carta de condu\u00e7\u00e3o',
  // Dutch
  'identiteitskaart', 'rijbewijs',
  // Albanian
  'republika e shqip\u00ebris\u00eb', 'let\u00ebrnjoftim', 'kart\u00eb identiteti',
  // Japanese
  '\u904b\u8ee2\u514d\u8a31\u8a3c', '\u30de\u30a4\u30ca\u30f3\u30d0\u30fc\u30ab\u30fc\u30c9',
  // Kenya \u2014 English + Swahili header lines
  'republic of kenya', 'jamhuri ya kenya',
  // Korean
  '\uc6b4\uc804\uba74\ud5c8\uc99d', '\uc8fc\ubbfc\ub4f1\ub85d\uc99d',
]);
