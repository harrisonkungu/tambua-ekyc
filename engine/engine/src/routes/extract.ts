/**
 * Extraction Routes — Engine Worker
 *
 * Six endpoints that perform the heavy ML extraction work:
 *   POST /extract/front        — OCR + face detection + tamper analysis
 *   POST /extract/back         — Barcode/PDF417 + MRZ detection
 *   POST /extract/live         — Face detection + liveness + deepfake analysis
 *   POST /extract/ocr          — OCR-only (address docs, utility bills)
 *   POST /extract/voice-enroll — Speaker embedding extraction (enrollment)
 *   POST /extract/voice-verify — Speaker embedding + digit transcription (verification)
 *
 * Each endpoint accepts multipart/form-data with a file and optional JSON metadata.
 * Returns typed extraction results matching the backend's type contracts.
 */

import { ocrMrzStrip, ocrMrzLines } from '@/services/mrzStripOcr.js';
import express, { Request, Response } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { logger } from '@/utils/logger.js';
import { OCRService } from '@/services/ocr.js';
import { BarcodeService } from '@/services/barcode.js';
import { FaceRecognitionService } from '@/services/faceRecognition.js';
import { extractMRZFromText, detectMRZInText, alpha3ToAlpha2 } from '@/services/mrz.js';
import {
  createLivenessProvider, verifyHeadTurnLiveness,
  HeadTurnLivenessMetadataSchema,
  SharpTamperDetector, DocumentZoneValidator, extractPortrait, analyzeRecapture, analyzeSubstitution,
  createDeepfakeDetector,
  // French MRZ-merge path (Piece C, ported from the Preuvid fork, gated to
  // French documents). isFrenchIdDocument is the gate; the rest is the merge.
  isFrenchIdDocument, readMrzFromText, mergeMrzIntoOcr, capUncheckedConfidences,
  buildKenyanMrzReport, classifyKenyanDocument, buildKenyaTd1BackResult, readKenyaTd1,
  refineKenyanNationalId, kenyanBackTextScore, isLikelyKenyanDocument, readKenyaLegacyMrz, buildKenyaLegacyBackResult,
} from '@idswyft/shared';
import type { MrzReading } from '@idswyft/shared';
import type {
  HeadTurnLivenessMetadata,
  FrontExtractionResult, BackExtractionResult, LiveCaptureResult,
  LLMProviderConfig,
} from '@idswyft/shared';
import { getLivenessThresholdSync } from '@/config/verificationThresholds.js';
import { decodeAudioToFloat32 } from '@/services/audioDecoder.js';
import { extractSpeakerEmbedding } from '@/services/voiceSpeaker.js';
import { transcribeAudio } from '@/services/voiceRecognition.js';

const router = express.Router();

// ─── Shared service instances ────────────────────────────────────
const ocrService = new OCRService();
const barcodeService = new BarcodeService();
const faceRecognitionService = new FaceRecognitionService();
const livenessProvider = createLivenessProvider();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB
    fieldSize: 10 * 1024 * 1024, // 10MB for liveness_metadata base64 frames
  },
});

// A French MRZ header at a line start: P<FRA, IDFRA, D1FRA, IRFRA, etc.
const FRENCH_MRZ_HEADER = /(^|\n)[A-Z0-9<«‹≤([{]{0,3}FRA/;

/**
 * Cheap pre-filter: whether to run the tolerant MRZ reader at all. Run it only
 * when a document is plausibly French — a French text/hint signal, or a French
 * MRZ header. This keeps the reader (and its bounded but non-trivial cost) off
 * the hot path for the common non-French document, which keeps the existing
 * behaviour unchanged.
 */
function mightBeFrench(rawText: string, issuingCountry?: string): boolean {
  return isFrenchIdDocument(rawText, issuingCountry) || FRENCH_MRZ_HEADER.test(rawText.toUpperCase());
}

// ─── Orientation handling ────────────────────────────────────────

/**
 * Rank an OCR result so competing page orientations can be compared.
 *
 * Text recognition on a sideways document does not fail loudly — it returns short,
 * garbled fragments. Counting populated fields, a detected MRZ block and the mean
 * per-field confidence separates a correct orientation from a wrong one reliably.
 */
function scoreExtraction(ocr: { [key: string]: any } | null): number {
  if (!ocr) return 0;
  let score = 0;

  for (const field of ['name', 'date_of_birth', 'document_number', 'expiration_date']) {
    if (ocr[field]) score += 2;
  }

  // A well-formed MRZ block is decisive — it only parses at the correct orientation
  if (ocr.raw_text && detectMRZInText(ocr.raw_text)) score += 6;

  const values = Object.values(ocr.confidence_scores || {})
    .filter((v): v is number => typeof v === 'number');
  if (values.length > 0) {
    score += (values.reduce((a, b) => a + b, 0) / values.length) * 3;
  }

  // Text-shape signal — the tie-breaker when no field parses at any orientation.
  // Without it every rotation scores zero and the winner is decided by iteration
  // order rather than by legibility. A correctly oriented page yields many lines of
  // mostly document-like characters; a rotated one yields few lines of noise, and an
  // upside-down one yields mirrored glyphs that fall outside the expected alphabet.
  const text: string = ocr.raw_text || '';
  if (text.length > 0) {
    const lines = text.split('\n').filter(l => l.trim().length > 2);
    const expected = (text.match(/[A-Z0-9<>.,\/ :-]/gi) || []).length;
    score += Math.min(lines.length, 8) * 0.5;
    score += (expected / text.length) * 4;
  }

  return score;
}

// Two populated fields plus a detected MRZ — no need to try further rotations
const ORIENTATION_GOOD_ENOUGH = 8;

interface OrientedExtraction {
  ocr: any;
  buffer: Buffer;
  angle: number;
  score: number;
}

/**
 * Run OCR, correcting page orientation when the image is rotated.
 *
 * EXIF orientation is honoured first, but phone cameras frequently write no such tag,
 * so the upright result is scored and, if weak, the remaining 90° rotations are tried.
 * The winning buffer is returned and reused for face detection and tamper analysis —
 * those fail on a sideways image just as OCR does.
 *
 * Cost: a single OCR pass in the common case thanks to the early exit; at most four
 * on the failure path, which is far cheaper than rejecting a valid document.
 */
async function extractWithOrientation(
  original: Buffer,
  documentType: string,
  issuingCountry: string | undefined,
  llmConfig: LLMProviderConfig | undefined,
): Promise<OrientedExtraction> {
  let base = original;
  try {
    // sharp().rotate() with no argument applies the EXIF orientation tag, if present
    base = await sharp(original).rotate().toBuffer();
  } catch {
    base = original;
  }

  // 270° first among the rotations: portrait photos of landscape documents are the
  // common real-world case and land here.
  const angles = [0, 270, 90, 180];
  let best: OrientedExtraction | null = null;

  for (const angle of angles) {
    let candidate = base;
    if (angle !== 0) {
      try {
        candidate = await sharp(base).rotate(angle).toBuffer();
      } catch {
        continue;
      }
    }

    let ocr: any = null;
    try {
      ocr = await ocrService.processDocumentFromBuffer(candidate, documentType, issuingCountry, llmConfig);
    } catch {
      continue;
    }

    const score = scoreExtraction(ocr);
    if (!best || score > best.score) best = { ocr, buffer: candidate, angle, score };
    if (score >= ORIENTATION_GOOD_ENOUGH) break;
  }

  if (best && best.angle !== 0) {
    logger.info('Corrected document orientation before extraction', {
      rotatedBy: best.angle, score: Number(best.score.toFixed(2)),
    });
  }

  return best ?? { ocr: null, buffer: base, angle: 0, score: 0 };
}

// ─── POST /extract/front ─────────────────────────────────────────

router.post('/front', upload.single('file'), async (req: Request, res: Response) => {
  const start = Date.now();
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'Image file is required (field: "file")' });
    }

    const documentType = req.body.document_type || 'auto';
    const issuingCountry = req.body.issuing_country || undefined;
    const documentId = req.body.document_id || 'unknown';
    const verificationId = req.body.verification_id || undefined;

    // Parse optional LLM config from JSON body field
    let llmConfig: LLMProviderConfig | undefined;
    if (req.body.llm_config) {
      try {
        llmConfig = typeof req.body.llm_config === 'string'
          ? JSON.parse(req.body.llm_config)
          : req.body.llm_config;
      } catch {
        logger.warn('Invalid llm_config JSON, ignoring');
      }
    }

    // 1. Run OCR, correcting page orientation when the photo is rotated.
    //    The winning buffer is reused below for face detection and tamper analysis.
    const oriented = await extractWithOrientation(req.file.buffer, documentType, issuingCountry, llmConfig);
    const imageBuffer = oriented.buffer;
    const ocrData = oriented.ocr;

    // Kenyan national ID: run the deterministic second pass over the raw text once more, now
    // that the orientation search has settled on the final reading. The generic reader mixes up
    // this card's label-above-value layout (leaked labels in the name, a truncated "ID NUMBE"
    // label, a date on the line after its label); this pass only repairs those.
    if (ocrData?.raw_text && ocrData.detected_document_type !== 'passport'
        && (issuingCountry === 'KE' || ocrData.issuing_country === 'KE' || isLikelyKenyanDocument(ocrData.raw_text))) {
      refineKenyanNationalId(ocrData as any, ocrData.raw_text);
    }

    // NOTE: average confidence is computed further below, after MRZ enrichment —
    // MRZ-sourced fields contribute their own scores and must be counted.

    // 2. Detect face from buffer
    let faceConfidence = 0;
    let faceEmbedding: number[] | null = null;
    let faceBoundingBox: { x: number; y: number; width: number; height: number } | null = null;
    let faceAge: number | undefined;
    let faceGender: string | undefined;
    try {
      const faceResult = await faceRecognitionService.detectDocumentFaceFromBuffer(imageBuffer);
      if (faceResult) {
        faceConfidence = faceResult.confidence;
        faceEmbedding = Array.from(faceResult.embedding);
        faceBoundingBox = faceResult.boundingBox;
        faceAge = faceResult.age;
        faceGender = faceResult.gender;
      }
    } catch {
      faceConfidence = 0;
    }

    // 3. MRZ detection on front document
    let mrzFromFront: string[] | null = null;
    let detectedCountry = issuingCountry || null;
    // What the OCR read from the printed zone, before any MRZ fills a gap: the Kenya
    // check compares it against the MRZ, so it must not be the MRZ echoed back.
    const printedBeforeMrz = {
      name: ocrData?.name,
      document_number: ocrData?.document_number,
      date_of_birth: ocrData?.date_of_birth,
      expiration_date: ocrData?.expiration_date,
    };
    // Read the MRZ with the tolerant reader first, so the French gate can key on
    // its issuing state (FRA). French documents take the ported Preuvid merge
    // path (check-digit verification, printed-zone cross-check). Every other
    // document keeps the existing fill-empty enrichment below, byte-for-byte
    // unchanged — its reader result is discarded.
    const frenchReading: MrzReading | null =
      ocrData?.raw_text && mightBeFrench(ocrData.raw_text, issuingCountry)
        ? readMrzFromText(ocrData.raw_text)
        : null;
    const frenchDoc = isFrenchIdDocument(
      ocrData?.raw_text, issuingCountry, frenchReading?.fields.issuing_country.value,
    );
    if (frenchDoc && ocrData?.raw_text) {
      // French with a readable MRZ: merge. French with no MRZ (2021 CNI recto):
      // nothing here — the confidence cap after the average handles it.
      if (frenchReading) {
        mrzFromFront = frenchReading.lines;
        mergeMrzIntoOcr(ocrData, frenchReading);
        const state = frenchReading.fields.issuing_country.value;
        if (!detectedCountry && state && frenchReading.valid) {
          detectedCountry = alpha3ToAlpha2(state) || null;
        }
        if (detectedCountry) ocrData.issuing_country = detectedCountry;
        logger.info('French MRZ merge applied', {
          checkDigitsValid: frenchReading.valid,
          format: frenchReading.format,
          corrections: frenchReading.corrections.length,
        });
      }
    } else if (ocrData?.raw_text) {
      const mrzResult = extractMRZFromText(ocrData.raw_text);
      if (mrzResult) {
        mrzFromFront = mrzResult.raw_lines;

        // A MRZ whose check digits validate is the most trustworthy source in the
        // pipeline — it is checksum-protected, unlike free-text OCR. Fields taken from
        // it must carry a matching confidence, otherwise they leave confidence_scores
        // empty and the downstream average collapses to its 0.5 fallback, which sits
        // below Gate 1's minimum and rejects an otherwise perfect read.
        const mrzConfidence = mrzResult.check_digits_valid ? 0.99 : 0.75;
        ocrData.confidence_scores = ocrData.confidence_scores || {};
        const takeFromMRZ = (key: string, value: string | null | undefined): boolean => {
          if (!value) return false;
          ocrData.confidence_scores![key] = mrzConfidence;
          return true;
        };

        if (!ocrData.name && takeFromMRZ('name', mrzResult.fields.full_name)) {
          ocrData.name = mrzResult.fields.full_name!;
        }
        if (!ocrData.document_number && takeFromMRZ('document_number', mrzResult.fields.document_number)) {
          ocrData.document_number = mrzResult.fields.document_number!;
        }
        if (!ocrData.date_of_birth && takeFromMRZ('date_of_birth', mrzResult.fields.date_of_birth)) {
          ocrData.date_of_birth = mrzResult.fields.date_of_birth!;
        }
        if (!ocrData.expiration_date && takeFromMRZ('expiration_date', mrzResult.fields.expiry_date)) {
          ocrData.expiration_date = mrzResult.fields.expiry_date!;
        }
        if (!detectedCountry && mrzResult.fields.issuing_country) {
          detectedCountry = alpha3ToAlpha2(mrzResult.fields.issuing_country) || null;
        }
        if (detectedCountry) ocrData.issuing_country = detectedCountry;

        logger.info('MRZ enrichment applied', {
          checkDigitsValid: mrzResult.check_digits_valid,
          format: mrzResult.format,
          confidence: mrzConfidence,
        });
      }
    }

    // Calculate average confidence — after MRZ enrichment, so MRZ-sourced fields count
    const confidenceScores = ocrData?.confidence_scores || {};
    const values = Object.values(confidenceScores).filter((v): v is number => typeof v === 'number');
    const avgConfidence = values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0.5;

    // French front with no readable MRZ (2021 CNI recto, driving licence): no
    // check digit backs the printed zone, so no identity field may read as
    // "sure". Applied after the average so Gate 1's ocr_confidence is unchanged —
    // only the per-field "sure" labels move.
    if (frenchDoc && ocrData && !frenchReading) {
      capUncheckedConfidences(ocrData);
    }

    // Resolve document type: use auto-classified type if available, otherwise raw input
    const resolvedDocType = ocrData?.detected_document_type || documentType;

    // 4. Tamper detection + zone validation
    let authenticity: FrontExtractionResult['authenticity'] = undefined;
    try {
      const tamperResult = await new SharpTamperDetector().analyze(imageBuffer);
      authenticity = {
        score: tamperResult.score,
        flags: tamperResult.flags,
        isAuthentic: tamperResult.isAuthentic,
        ganScore: tamperResult.details?.frequency?.ganScore,
      };

      if (faceBoundingBox) {
        const meta = await sharp(imageBuffer).metadata();
        if (meta.width && meta.height) {
          const zoneResult = new DocumentZoneValidator().validate(
            faceBoundingBox, meta.width, meta.height,
            resolvedDocType, detectedCountry || 'US',
          );
          authenticity.zoneScore = zoneResult.score;
          if (zoneResult.violations.length > 0) {
            authenticity.flags = [...authenticity.flags, ...zoneResult.violations.map(v => v.split(':')[0])];
          }
        }
      }

      // Photocopy / screen-replay and portrait-substitution measurements (deterministic image
      // statistics; the portal's fraud policy decides what each number means).
      if (authenticity) {
        try {
          const recapture = await analyzeRecapture(imageBuffer);
          authenticity.recapture = { risk: recapture.risk, reasons: recapture.reasons };
          if (faceBoundingBox) {
            const sub = await analyzeSubstitution(imageBuffer, faceBoundingBox);
            if (sub) authenticity.substitution = { risk: sub.risk, reasons: sub.reasons };
          }
        } catch (err) {
          logger.warn('Recapture/substitution analysis failed (non-blocking)', { error: err instanceof Error ? err.message : 'Unknown' });
        }
      }
    } catch (err) {
      logger.warn('Tamper/zone detection failed (non-blocking)', {
        error: err instanceof Error ? err.message : 'Unknown',
      });
    }

    // Kenya: ICAO check digits, Kenya rules and printed-vs-MRZ cross-check
    const kenyaMrz = buildKenyanMrzReport(ocrData?.raw_text, printedBeforeMrz, detectedCountry);
    if (ocrData && ocrData.raw_text) {
      const variant = classifyKenyanDocument(ocrData.raw_text);
      if (variant) ocrData.ke_card_variant = variant;
    }
    if (kenyaMrz) {
      logger.info('Kenya MRZ evaluation', {
        format: kenyaMrz.format, verdict: kenyaMrz.verdict, failed: kenyaMrz.failed_codes,
      });
    }

    const result: FrontExtractionResult = {
      ...(kenyaMrz ? { mrz_checks: kenyaMrz } : {}),
      ocr: {
        full_name: ocrData?.name || '',
        date_of_birth: ocrData?.date_of_birth || '',
        id_number: ocrData?.document_number || '',
        expiry_date: ocrData?.expiration_date || '',
        nationality: ocrData?.nationality || '',
        issuing_country: detectedCountry || undefined,
        ...ocrData,
      },
      face_embedding: faceEmbedding,
      face_confidence: faceConfidence,
      ocr_confidence: avgConfidence,
      mrz_from_front: mrzFromFront,
      authenticity,
      face_age: faceAge,
      face_gender: faceGender,
    };

    logger.info('Front extraction complete', {
      elapsedMs: Date.now() - start,
      ocrConfidence: avgConfidence.toFixed(3),
      faceDetected: faceConfidence > 0,
    });

    res.json({ success: true, result });
  } catch (error) {
    logger.error('Front extraction failed', {
      error: error instanceof Error ? error.message : String(error),
      elapsedMs: Date.now() - start,
    });
    res.status(500).json({
      success: false,
      error: 'Front extraction failed',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// ─── POST /extract/back ──────────────────────────────────────────

router.post('/back', upload.single('file'), async (req: Request, res: Response) => {
  const start = Date.now();
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'Image file is required (field: "file")' });
    }

    let imageBuffer = req.file.buffer;

    // 1. Barcode/PDF417 scanning from buffer
    let barcodeData;
    try {
      barcodeData = await barcodeService.scanBackOfIdFromBuffer(imageBuffer);
    } catch {
      barcodeData = null;
    }

    // 1b. Upside-down photos. When nothing was decoded and the text reads like noise (a card held
    // the wrong way up gives almost no recognisable label), read the image turned 180 degrees and
    // keep that reading only if it looks clearly more like a card. Both readings are plain OCR
    // text; the choice is a fixed count of printed labels, so the same image gives the same result.
    // (The OCR fallback can fill pdf417_data from garbled text, so that field does not mean a real
    // barcode was decoded; the text score and the country are what decide whether to retry.)
    const askedCountry = (req.body?.issuing_country as string | undefined) || undefined;
    if ((!askedCountry || askedCountry === 'KE') && !barcodeData?.barcode_data && kenyanBackTextScore(barcodeData?.raw_text) < 2) {
      try {
        const turned = await sharp(imageBuffer).rotate(180).toBuffer();
        const alt = await barcodeService.scanBackOfIdFromBuffer(turned);
        const before = kenyanBackTextScore(barcodeData?.raw_text), after = kenyanBackTextScore(alt?.raw_text);
        if (after >= 2 && after > before) {
          logger.info('Back image read upside-down; using the 180-degree reading', { before, after });
          barcodeData = alt;
          imageBuffer = turned;
        }
      } catch { /* keep the first reading */ }
    }

    // 2. Build QR payload from barcode data
    const qrPayload = barcodeData?.pdf417_data?.parsed_data ? {
      first_name: barcodeData.pdf417_data.parsed_data.firstName || '',
      last_name: barcodeData.pdf417_data.parsed_data.lastName || '',
      full_name: [barcodeData.pdf417_data.parsed_data.firstName, barcodeData.pdf417_data.parsed_data.lastName].filter(Boolean).join(' '),
      date_of_birth: barcodeData.pdf417_data.parsed_data.dateOfBirth || '',
      id_number: barcodeData.pdf417_data.parsed_data.licenseNumber || barcodeData.parsed_data?.id_number || '',
      expiry_date: barcodeData.pdf417_data.parsed_data.expirationDate || '',
      nationality: '',
      address: [
        barcodeData.pdf417_data.parsed_data.address,
        barcodeData.pdf417_data.parsed_data.city,
        barcodeData.pdf417_data.parsed_data.state,
        barcodeData.pdf417_data.parsed_data.zipCode,
      ].filter(Boolean).join(', ') || '',
    } : (barcodeData?.parsed_data ? {
      first_name: barcodeData.parsed_data.first_name || '',
      last_name: barcodeData.parsed_data.last_name || '',
      full_name: [barcodeData.parsed_data.first_name, barcodeData.parsed_data.last_name].filter(Boolean).join(' '),
      date_of_birth: barcodeData.parsed_data.date_of_birth || '',
      id_number: barcodeData.parsed_data.id_number || '',
      expiry_date: barcodeData.parsed_data.expiry_date || '',
      nationality: '',
      address: (barcodeData.parsed_data as any).address || '',
    } : null);

    // 3. MRZ detection from raw OCR text
    const rawText = barcodeData?.raw_text || '';
    const backIssuingCountry = (req.body?.issuing_country as string | undefined) || undefined;

    let finalQrPayload = qrPayload;
    let barcodeFormat: 'PDF417' | 'QR_CODE' | 'DATA_MATRIX' | 'CODE_128' | 'MRZ_TD1' | 'MRZ_TD2' | 'MRZ_TD3' | null =
      barcodeData?.pdf417_data ? 'PDF417' : (barcodeData?.barcode_data ? 'QR_CODE' : null);
    let mrzForGate: BackExtractionResult['mrz_result'] = null;
    let hasMrz = false;

    // French documents take the ported Preuvid reader so French MRZ formats (old
    // CNI, 2021 CNI TD1, driving licence) are read and check-digit verified. The
    // French back often carries only the MRZ, so the FRA issuing country in the
    // MRZ is a second gate signal on top of any printed French text. The reader
    // is pure; for non-French documents its result is discarded and the existing
    // path runs unchanged.
    const frenchReading = rawText && mightBeFrench(rawText, backIssuingCountry) ? readMrzFromText(rawText) : null;
    const frenchBack = isFrenchIdDocument(
      rawText, backIssuingCountry, frenchReading?.fields.issuing_country.value,
    );

    if (frenchBack && frenchReading) {
      hasMrz = true;
      const f = frenchReading.fields;
      // A field whose check digit failed is never passed on (the fork's literal
      // was `'fausse'`; our union uses `'failed'`).
      const usable = (x: { value: string | null; check: string }) =>
        (x.value && x.check !== 'failed' ? x.value : '');
      const fields: Record<string, string> = {};
      const put = (k: string, v: string) => { if (v) fields[k] = v; };
      put('document_number', usable(f.document_number));
      put('last_name', usable(f.last_name));
      put('first_name', usable(f.first_names));
      put('full_name', [usable(f.first_names), usable(f.last_name)].filter(Boolean).join(' '));
      put('date_of_birth', usable(f.date_of_birth));
      put('expiry_date', usable(f.expiry_date));
      put('nationality', usable(f.nationality));
      put('sex', usable(f.sex));
      put('issuing_country', usable(f.issuing_country));

      mrzForGate = {
        raw_lines: frenchReading.lines,
        fields,
        checksums_valid: frenchReading.valid,
      };
      if (!qrPayload) {
        finalQrPayload = {
          first_name: fields.first_name || '',
          last_name: fields.last_name || '',
          full_name: fields.full_name || '',
          date_of_birth: fields.date_of_birth || '',
          id_number: fields.document_number || '',
          expiry_date: fields.expiry_date || '',
          nationality: fields.nationality || '',
          address: '',
        };
        // Line-count → ICAO format. The 2021 CNI (3×30) is TD1; the one-line
        // driving licence and the old 2×36 CNI fall to TD2. Gate 2 only tests
        // the MRZ_ prefix, so this is a deliberate change: French MRZ back sides
        // now present as MRZ_ and reach Gate 2's MRZ cross-check.
        barcodeFormat = frenchReading.lines.length === 3
          ? 'MRZ_TD1'
          : (frenchReading.lines[0]?.length === 44 ? 'MRZ_TD3' : 'MRZ_TD2');
      }
    } else {
      // Non-French: existing extractMRZFromText path, byte-for-byte unchanged.
      const mrzResult = extractMRZFromText(rawText);

      if (!qrPayload && mrzResult && mrzResult.fields) {
        finalQrPayload = {
          first_name: mrzResult.fields.first_name || '',
          last_name: mrzResult.fields.last_name || '',
          full_name: mrzResult.fields.full_name || '',
          date_of_birth: mrzResult.fields.date_of_birth || '',
          id_number: mrzResult.fields.document_number || '',
          expiry_date: mrzResult.fields.expiry_date || '',
          nationality: mrzResult.fields.nationality || '',
          address: '',
        };
        const mrzFormatMap: Record<string, 'MRZ_TD1' | 'MRZ_TD2' | 'MRZ_TD3'> = {
          TD1: 'MRZ_TD1', TD2: 'MRZ_TD2', TD3: 'MRZ_TD3',
        };
        barcodeFormat = mrzFormatMap[mrzResult.format] || null;
      }

      hasMrz = mrzResult !== null;
      mrzForGate = hasMrz ? {
        raw_lines: mrzResult!.raw_lines,
        fields: mrzResult!.fields as any,
        checksums_valid: mrzResult!.check_digits_valid,
      } : (rawText && /[A-Z<]{30,}/.test(rawText) ? {
        raw_lines: rawText.split('\n').filter((l: string) => /^[A-Z0-9<]{30,}$/.test(l.trim())),
        checksums_valid: true,
      } : null);
    }

    // Kenyan ID back: a TD1 zone whose damaged OCR the generic parser cannot use. The
    // dedicated reader verifies each field by its check digit and replaces the payload,
    // so the existing gates and cross-validation compare real values.
    // The general back OCR cannot emit `<` and often loses line 1 (the ID number). When this
    // looks like a Kenyan back and the first pass could not confirm the number, read the
    // machine-readable strip again with an A-Z/0-9/< whitelist. Text only; the reader decides.
    let tdText = rawText;
    const firstPass = readKenyaTd1(rawText);
    // No barcode was decoded, so this is either a machine-readable-zone back or an unreadable one.
    // Reading the zone line by line is cheap and only ever yields a Kenyan result if the lines
    // really are a Kenyan TD1 (KEN, check digits), so it is safe to try on any such back.
    const noBarcode = !barcodeData?.pdf417_data?.parsed_data || Object.keys(barcodeData.pdf417_data.parsed_data).length === 0;
    const looksKenyan = backIssuingCountry === 'KE' || /KENYA|JAMHURI|KITAMBULISHO/i.test(rawText) || !!firstPass || noBarcode;
    const confirmed = (r: ReturnType<typeof readKenyaTd1>) => !!r && r.document_number_check === 'verified' && !!r.name_line && r.valid;
    // The older card has its own zone layout (no KEN on line 2). "Confirmed" there means both
    // dates passed their check digits and the ID number and name line were read.
    // The name line is the part the camera damages most, and the engine cannot tell a damaged
    // reading from a good one (it does not know the front's name), so the whole-strip pass
    // always runs for this card type to add its readings of that line.
    const legacyConfirmed = (_text: string) => false;
    if (looksKenyan && !confirmed(firstPass) && !legacyConfirmed(rawText)) {
      // Read each machine-readable line on its own with a character set that fits it; fall back
      // to the whole-strip read if the three lines cannot be located.
      const linesText = await ocrMrzLines(imageBuffer);
      let candidate = linesText ? linesText + '\n' + rawText : rawText;
      let second = readKenyaTd1(candidate);
      let usedStrip = false;
      if (!confirmed(second) && !legacyConfirmed(candidate)) {
        const stripText = await ocrMrzStrip(imageBuffer);
        if (stripText) {
          if (readKenyaLegacyMrz(candidate) || readKenyaLegacyMrz(stripText)) {
            // Older card: the per-line read is the better source for the digit lines, so it stays
            // first; the strip read is added after it for its extra readings of the name line.
            candidate = candidate + '\n' + stripText; usedStrip = true;
          } else {
            const alt = readKenyaTd1(stripText + '\n' + candidate);
            if (confirmed(alt) || !second) { candidate = stripText + '\n' + candidate; second = alt; usedStrip = true; }
          }
        }
      }
      logger.info('Kenya back MRZ re-read', {
        firstNumber: firstPass?.document_number_check ?? 'none',
        lineReadFound: !!linesText,
        usedStripFallback: usedStrip,
        finalNumber: second?.document_number_check ?? 'none',
        datesVerified: second?.valid ?? false,
      });
      if (second || readKenyaLegacyMrz(candidate)) tdText = candidate;
    }
    const kenyaBack = buildKenyaTd1BackResult(tdText) ?? buildKenyaLegacyBackResult(tdText);
    if (kenyaBack) {
      finalQrPayload = kenyaBack.qr_payload as typeof finalQrPayload;
      mrzForGate = kenyaBack.mrz_result as typeof mrzForGate;
      barcodeFormat = kenyaBack.barcode_format;
      hasMrz = true;
      logger.info('Kenya TD1 back read', {
        unverifiedFields: kenyaBack.qr_payload.mrz_unverified_fields || 'none',
        hasNumber: !!kenyaBack.qr_payload.id_number,
        hasNameLine: !!kenyaBack.qr_payload.mrz_name_line,
      });
    }

    const result: BackExtractionResult & { raw_text?: string } = {
      qr_payload: finalQrPayload,
      mrz_result: mrzForGate,
      barcode_format: barcodeFormat,
      raw_barcode_data: barcodeData?.pdf417_data?.raw_data || barcodeData?.barcode_data || null,
    };
    // Only the developer Test console asks for the OCR text (to inspect a new card
    // layout). The verification pipeline never sets this, so it is never persisted.
    if (req.body?.include_text === 'true') result.raw_text = rawText;

    logger.info('Back extraction complete', {
      elapsedMs: Date.now() - start,
      hasBarcode: !!finalQrPayload,
      hasMrz,
    });

    res.json({ success: true, result });
  } catch (error) {
    logger.error('Back extraction failed', {
      error: error instanceof Error ? error.message : String(error),
      elapsedMs: Date.now() - start,
    });
    res.status(500).json({
      success: false,
      error: 'Back extraction failed',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// ─── POST /extract/portrait ──────────────────────────────────────
// Cut the holder's photo out of an ID card image. clean=false keeps the printed security lines.
router.post('/portrait', upload.single('file'), async (req: Request, res: Response) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: 'Image file is required (field: "file")' });
    let faceBox: { x: number; y: number; width: number; height: number } | null = null;
    try { faceBox = (await faceRecognitionService.detectDocumentFaceFromBuffer(req.file.buffer))?.boundingBox ?? null; } catch { /* layout fallback */ }
    const out = await extractPortrait(req.file.buffer, { faceBox, clean: req.body?.clean !== 'false' });
    if (!out) return res.status(422).json({ success: false, error: 'No portrait found: no face detected and the image is not a flat card crop' });
    res.json({ success: true, result: { image_base64: out.image.toString('base64'), mime: 'image/png', box: out.box, cleaned: out.cleaned, source: out.source } });
  } catch (error) {
    logger.error('Portrait extraction failed', { error: error instanceof Error ? error.message : String(error) });
    res.status(500).json({ success: false, error: 'Portrait extraction failed' });
  }
});

// ─── POST /extract/live ──────────────────────────────────────────

router.post('/live', upload.single('file'), async (req: Request, res: Response) => {
  const start = Date.now();
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'Image file is required (field: "file")' });
    }

    const selfieBuffer = req.file.buffer;
    const isSandbox = req.body.is_sandbox === 'true' || req.body.is_sandbox === true;

    // Parse optional head-turn liveness metadata
    let headTurnMetadata: HeadTurnLivenessMetadata | undefined;
    if (req.body.head_turn_metadata) {
      try {
        const raw = typeof req.body.head_turn_metadata === 'string'
          ? JSON.parse(req.body.head_turn_metadata)
          : req.body.head_turn_metadata;
        headTurnMetadata = HeadTurnLivenessMetadataSchema.parse(raw);
      } catch (err) {
        return res.status(400).json({
          success: false,
          error: 'Invalid head_turn_metadata',
          message: err instanceof Error ? err.message : 'Validation failed',
        });
      }
    }

    // 1. Detect face from selfie buffer
    let faceConfidence = 0;
    let faceEmbedding: number[] | null = null;
    let faceBBox: { x: number; y: number; width: number; height: number } | null = null;
    let liveFaceAge: number | undefined;
    let liveFaceGender: string | undefined;
    try {
      const faceResult = await faceRecognitionService.detectFaceFromBuffer(selfieBuffer);
      if (faceResult) {
        faceConfidence = faceResult.confidence;
        faceEmbedding = Array.from(faceResult.embedding);
        faceBBox = faceResult.boundingBox;
        liveFaceAge = faceResult.age;
        liveFaceGender = faceResult.gender;
      }
    } catch {
      faceConfidence = 0;
    }

    // 2. Liveness detection: head-turn (active) or passive
    let livenessScore = 0;
    let livenessPassed = false;
    let livenessChecks: Array<{ name: string; passed: boolean; detail?: string }> | undefined;

    if (headTurnMetadata) {
      try {
        // #51: snapshot TF.js tensor memory across the per-frame detection loop.
        // A steady climb here is the signature of the WASM leak that made
        // detection return null for every frame after prolonged uptime.
        const memBefore = faceRecognitionService.tensorMemory();
        const headTurnResult = await verifyHeadTurnLiveness(headTurnMetadata, faceRecognitionService);
        const memAfter = faceRecognitionService.tensorMemory();
        livenessScore = headTurnResult.score;
        livenessPassed = headTurnResult.passed;
        livenessChecks = Object.entries(headTurnResult.checks).map(([name, c]) => ({ name, passed: c.passed, detail: c.detail }));
        logger.info('Head-turn liveness verification complete', {
          score: livenessScore.toFixed(3),
          passed: livenessPassed,
          reason: headTurnResult.reason,
          frames: headTurnMetadata.frames.length,
          tensorsBefore: memBefore.numTensors,
          tensorsAfter: memAfter.numTensors,
          tensorsLeaked: memAfter.numTensors - memBefore.numTensors,
          bytesAfter: memAfter.numBytes,
        });
      } catch (err) {
        logger.error('Head-turn liveness verifier failed, falling back to passive', { error: err });
      }
    }

    if (!headTurnMetadata || (livenessScore === 0 && !livenessPassed)) {
      try {
        livenessScore = await livenessProvider.assessLiveness({ buffer: selfieBuffer });
        const threshold = getLivenessThresholdSync(isSandbox);
        livenessPassed = livenessScore >= threshold;
        logger.info('Passive liveness assessment complete', {
          provider: livenessProvider.name,
          score: livenessScore.toFixed(3),
          threshold,
          passed: livenessPassed,
        });
      } catch (err) {
        logger.error('Liveness provider failed, defaulting to fail-safe', { error: err });
        livenessScore = 0;
        livenessPassed = false;
      }
    }

    // 3. Deepfake detection (Tier 2 — soft flag)
    let deepfake_check: LiveCaptureResult['deepfake_check'] = undefined;
    try {
      if (faceBBox) {
        const detector = createDeepfakeDetector();
        const crop = await detector.extractFaceCrop(selfieBuffer, faceBBox);
        const dfResult = await detector.detect(crop);
        deepfake_check = dfResult;
        if (dfResult.fakeProbability > 0.80) {
          logger.warn('Deepfake detected in live capture (soft flag)', {
            fakeProbability: dfResult.fakeProbability.toFixed(3),
          });
        }
      }
    } catch (err) {
      logger.warn('Deepfake detection failed (non-blocking)', {
        error: err instanceof Error ? err.message : 'Unknown',
      });
    }

    const result: LiveCaptureResult = {
      face_embedding: faceEmbedding,
      face_confidence: faceConfidence,
      liveness_passed: livenessPassed,
      liveness_score: livenessScore,
      ...(livenessChecks && { liveness_checks: livenessChecks }),
      deepfake_check,
      face_age: liveFaceAge,
      face_gender: liveFaceGender,
    };

    logger.info('Live extraction complete', {
      elapsedMs: Date.now() - start,
      faceDetected: faceConfidence > 0,
      livenessPassed,
    });

    res.json({ success: true, result });
  } catch (error) {
    logger.error('Live extraction failed', {
      error: error instanceof Error ? error.message : String(error),
      elapsedMs: Date.now() - start,
    });
    res.status(500).json({
      success: false,
      error: 'Live extraction failed',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// ─── POST /extract/ocr ──────────────────────────────────────────
// Lightweight OCR-only extraction (no face detection, tamper analysis, or MRZ parsing).
// Used by address verification and other utility document flows.

router.post('/ocr', upload.single('file'), async (req: Request, res: Response) => {
  const start = Date.now();
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'Image file is required (field: "file")' });
    }

    const documentType = req.body.document_type || 'auto';
    const ocrData = await ocrService.processDocumentFromBuffer(req.file.buffer, documentType);

    logger.info('OCR-only extraction complete', { elapsedMs: Date.now() - start, documentType });
    res.json({ success: true, result: ocrData });
  } catch (error) {
    logger.error('OCR-only extraction failed', {
      error: error instanceof Error ? error.message : String(error),
      elapsedMs: Date.now() - start,
    });
    res.status(500).json({
      success: false,
      error: 'OCR extraction failed',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// ─── POST /extract/voice-enroll ─────────────────────────────────
// Extracts a speaker embedding from audio for enrollment.
// Returns { speaker_embedding: number[], embedding_dimension: number }

router.post('/voice-enroll', upload.single('file'), async (req: Request, res: Response) => {
  const start = Date.now();
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'Audio file is required (field: "file")' });
    }

    const mimeType = req.file.mimetype || 'audio/webm';
    const samples = await decodeAudioToFloat32(req.file.buffer, mimeType);
    const embedding = extractSpeakerEmbedding(samples);

    logger.info('Voice enrollment extraction complete', {
      elapsedMs: Date.now() - start,
      embeddingDim: embedding.length,
    });

    res.json({
      success: true,
      result: {
        speaker_embedding: embedding,
        embedding_dimension: embedding.length,
      },
    });
  } catch (error) {
    logger.error('Voice enrollment extraction failed', {
      error: error instanceof Error ? error.message : String(error),
      elapsedMs: Date.now() - start,
    });
    res.status(500).json({
      success: false,
      error: 'Voice enrollment extraction failed',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// ─── POST /extract/voice-verify ─────────────────────────────────
// Extracts speaker embedding AND transcribes spoken digits.
// Returns { speaker_embedding, embedding_dimension, transcription }

router.post('/voice-verify', upload.single('file'), async (req: Request, res: Response) => {
  const start = Date.now();
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'Audio file is required (field: "file")' });
    }

    const mimeType = req.file.mimetype || 'audio/webm';
    const samples = await decodeAudioToFloat32(req.file.buffer, mimeType);

    // Both operations use the same decoded audio — run sequentially
    // (sherpa-onnx native calls are synchronous on the main thread)
    const embedding = extractSpeakerEmbedding(samples);
    const transcription = transcribeAudio(samples);

    logger.info('Voice verification extraction complete', {
      elapsedMs: Date.now() - start,
      embeddingDim: embedding.length,
      transcriptionLength: transcription.length,
    });

    res.json({
      success: true,
      result: {
        speaker_embedding: embedding,
        embedding_dimension: embedding.length,
        transcription,
      },
    });
  } catch (error) {
    logger.error('Voice verification extraction failed', {
      error: error instanceof Error ? error.message : String(error),
      elapsedMs: Date.now() - start,
    });
    res.status(500).json({
      success: false,
      error: 'Voice verification extraction failed',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

export default router;
