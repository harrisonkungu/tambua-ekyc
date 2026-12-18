/**
 * Developer Test Console endpoints (logged-in developers only).
 *
 *   POST /api/developer/test/ocr      Run OCR on an uploaded ID image. Nothing is stored.
 *   POST /api/developer/test/session  Mint a short-lived test verification session plus a
 *                                     phone handoff token for the hosted /verify/mobile page
 *                                     (document upload, liveness, face match).
 *   GET  /api/developer/test/config   The phone-reachable public HTTPS base URL, if any.
 *
 * Both are authenticated by the developer JWT cookie (and CSRF, via the router mount),
 * so a developer can try the product without pasting an API key. Test sessions are
 * stored like real ones (source='api'): the uploaded photos are kept for the normal
 * retention period so a reviewer can look at them next to the extracted data and the
 * reasons. (source='demo' would delete each image as soon as it was read.)
 */
import express, { Request, Response } from 'express';
import multer from 'multer';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { body } from 'express-validator';
import { authenticateDeveloperJWT, hashHandoffToken } from '@/middleware/auth.js';
import { catchAsync, ValidationError, AuthenticationError } from '@/middleware/errorHandler.js';
import { validate } from '@/middleware/validate.js';
import { supabase } from '@/config/database.js';
import { logger } from '@/utils/logger.js';
import { extractFront, extractBack, extractOCR, isEngineEnabled } from '@/services/engineClient.js';
import { VerificationService } from '@/services/verification.js';
import { saveSessionState } from '@/services/sessionPersistence.js';
import { createSession } from '@/routes/newVerification.js';
import { FLOW_PRESETS } from '@idswyft/shared';

const router = express.Router();
const verificationService = new VerificationService();

const HANDOFF_TTL_MS = 30 * 60 * 1000; // matches /api/verify/handoff/create

export interface PublicBase {
  url: string | null;
  source: 'env' | 'tunnel' | null;
}

/** Accept only a bare https origin; never a path, query, credentials or plain http. */
function toHttpsOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * Where can a phone reach this stack? Mobile browsers only allow the camera on HTTPS,
 * so a plain LAN address is useless for liveness. Resolution order:
 *   1. PUBLIC_BASE_URL     — set by the operator (named tunnel, reverse proxy, real domain)
 *   2. TUNNEL_METRICS_URL  — a cloudflared quick-tunnel sidecar; it reports its own hostname
 */
export async function resolvePublicBase(): Promise<PublicBase> {
  const fromEnv = toHttpsOrigin(process.env.PUBLIC_BASE_URL);
  if (fromEnv) return { url: fromEnv, source: 'env' };

  const metrics = process.env.TUNNEL_METRICS_URL;
  if (metrics) {
    try {
      const r = await fetch(`${metrics.replace(/\/$/, '')}/quicktunnel`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) {
        const { hostname } = (await r.json()) as { hostname?: string };
        if (hostname && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(hostname)) {
          return { url: `https://${hostname.toLowerCase()}`, source: 'tunnel' };
        }
      }
    } catch {
      /* tunnel not running yet: fall through */
    }
  }
  return { url: null, source: null };
}

const testRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: { error: 'Too many test requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB, same as the engine
  fileFilter: (_req, file, cb) => {
    if (['image/jpeg', 'image/png'].includes(file.mimetype)) cb(null, true);
    else cb(new Error('Only JPEG and PNG images are allowed'));
  },
});

const DOCUMENT_TYPES = ['auto', 'national_id', 'passport', 'drivers_license'];
// The journeys a tester can pick. Each maps to a flow preset and is followed exactly.
const TEST_SESSION_MODES = ['full', 'document_only', 'identity'] as const;

// POST /api/developer/test/ocr
router.post('/test/ocr',
  authenticateDeveloperJWT,
  testRateLimit,
  (imageUpload.single('file') as any),
  [
    body('document_type').optional().isIn(DOCUMENT_TYPES).withMessage('Invalid document type'),
    body('issuing_country').optional({ values: 'falsy' }).isLength({ min: 2, max: 2 }).isAlpha()
      .withMessage('Issuing country must be a 2-letter ISO code'),
    body('mode').optional().isIn(['front', 'back', 'ocr']).withMessage('mode must be "front", "back" or "ocr"'),
  ],
  validate,
  catchAsync(async (req: Request, res: Response) => {
    if (!req.developer) throw new AuthenticationError('Developer authentication required');
    if (!isEngineEnabled()) {
      return res.status(503).json({ success: false, error: 'The OCR engine is not configured (ENGINE_URL).' });
    }

    const file = (req as any).file;
    if (!file) throw new ValidationError('No file uploaded', 'file', null);
    // Validate magic bytes — prevent a spoofed Content-Type
    const b = file.buffer as Buffer;
    const isJpeg = b[0] === 0xff && b[1] === 0xd8;
    const isPng = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
    if (!isJpeg && !isPng) {
      throw new ValidationError('File content does not match a valid JPEG or PNG image', 'file', null);
    }

    const documentType: string = req.body.document_type || 'auto';
    const issuingCountry: string | undefined = req.body.issuing_country
      ? String(req.body.issuing_country).toUpperCase()
      : undefined;
    const mode: string = req.body.mode || 'front';
    const started = Date.now();

    let result: Record<string, unknown>;
    if (mode === 'ocr') {
      result = { ocr: await extractOCR(file.buffer, documentType) } as Record<string, unknown>;
    } else if (mode === 'back') {
      // Back of an ID: barcode / QR / MRZ plus the printed text, so a new card layout
      // can be inspected. The text is only returned here, never by the real pipeline.
      result = (await extractBack(file.buffer, { includeText: true })) as unknown as Record<string, unknown>;
    } else {
      const front = await extractFront(file.buffer, {
        documentId: `test-${crypto.randomUUID()}`,
        documentType,
        issuingCountry,
      });
      // Never return the face embedding: it is biometric data and is huge.
      const { face_embedding: _omit, ...rest } = front as unknown as Record<string, unknown>;
      result = rest;
    }

    logger.info('Developer test OCR', {
      developerId: req.developer.id, mode, documentType, issuingCountry, elapsedMs: Date.now() - started,
    });
    res.json({ success: true, mode, elapsed_ms: Date.now() - started, result });
  })
);

// GET /api/developer/test/config
router.get('/test/config',
  authenticateDeveloperJWT,
  catchAsync(async (req: Request, res: Response) => {
    if (!req.developer) throw new AuthenticationError('Developer authentication required');
    const base = await resolvePublicBase();
    res.json({ success: true, public_base_url: base.url, source: base.source });
  })
);

// POST /api/developer/test/session
router.post('/test/session',
  authenticateDeveloperJWT,
  testRateLimit,
  [
    body('verification_mode').optional().isIn([...TEST_SESSION_MODES])
      .withMessage('verification_mode must be "full", "document_only" or "identity"'),
    body('issuing_country').optional({ values: 'falsy' }).isLength({ min: 2, max: 2 }).isAlpha()
      .withMessage('Issuing country must be a 2-letter ISO code'),
  ],
  validate,
  catchAsync(async (req: Request, res: Response) => {
    const developer = req.developer;
    if (!developer) throw new AuthenticationError('Developer authentication required');

    const mode: string = req.body.verification_mode || 'full';
    const issuingCountry: string | null = req.body.issuing_country
      ? String(req.body.issuing_country).toUpperCase()
      : null;

    // The session pipeline is bound to one of the developer's API keys (for webhooks,
    // sandbox status and usage). Only the key's id is needed, never its secret.
    const { data: keys, error: keyError } = await supabase
      .from('api_keys')
      .select('id, is_sandbox, expires_at')
      .eq('developer_id', developer.id)
      .eq('is_active', true)
      .order('created_at', { ascending: false });
    if (keyError) throw new Error('Failed to look up API keys');
    const key = (keys || []).find((k: any) => !k.expires_at || new Date(k.expires_at) > new Date());
    if (!key) {
      throw new ValidationError('Create an API key first, then start a test session.', 'api_key', null);
    }

    const userId = crypto.randomUUID();
    const { error: userError } = await supabase.from('users').insert({ id: userId });
    if (userError) {
      logger.error('Failed to create test user', { error: userError.message });
      throw new Error('Failed to create test session');
    }

    const isSandbox = !!key.is_sandbox;
    const record = await verificationService.createVerificationRequest({
      user_id: userId,
      developer_id: developer.id,
      is_sandbox: isSandbox,
      source: 'api', // images kept for reviewers; removed by normal data retention
    });

    const sessionToken = crypto.randomBytes(32).toString('hex');
    const { error: updateError } = await supabase.from('verification_requests').update({
      session_started_at: new Date().toISOString(),
      verification_mode: mode,
      client_ip: req.ip || req.socket?.remoteAddress || null,
      step_timestamps: { init: new Date().toISOString() },
      api_key_id: key.id,
      ...(issuingCountry && { issuing_country: issuingCountry }),
      session_token_hash: hashHandoffToken(sessionToken),
      session_token_expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      session_api_key_id: key.id,
    }).eq('id', record.id);
    if (updateError) {
      logger.error('Failed to finalise test session', { verificationId: record.id, error: updateError.message });
      throw new Error('Failed to create test session');
    }

    const flow = (FLOW_PRESETS as Record<string, any>)[mode] ?? (FLOW_PRESETS as Record<string, any>).full;
    const session = createSession(isSandbox, { session_id: record.id, issuing_country: issuingCountry }, {}, undefined, flow);
    await saveSessionState(record.id, session.getState());

    // Phone handoff: the same token the hosted page would mint for "continue on phone",
    // bound to this verification, so the portal can hand a QR code to the phone directly.
    const handoffToken = crypto.randomBytes(32).toString('hex');
    const handoffExpiresAt = new Date(Date.now() + HANDOFF_TTL_MS);
    const { error: handoffError } = await supabase.from('mobile_handoff_sessions').insert({
      token: hashHandoffToken(handoffToken),
      api_key_id: key.id,
      user_id: userId,
      source: 'demo',
      expires_at: handoffExpiresAt.toISOString(),
      verification_id: record.id,
    });
    if (handoffError) {
      logger.error('Failed to create test handoff', { verificationId: record.id, error: handoffError.message });
      throw new Error('Failed to create test session');
    }

    logger.info('Developer test session created', { developerId: developer.id, verificationId: record.id, mode });
    res.status(201).json({
      success: true,
      verification_id: record.id,
      session_token: sessionToken,
      handoff_token: handoffToken,
      handoff_expires_at: handoffExpiresAt.toISOString(),
      verification_mode: mode,
      expires_in_seconds: 3600,
    });
  })
);

export default router;
