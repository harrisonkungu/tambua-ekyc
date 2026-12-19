/**
 * Volunteer data capture (public, token-authenticated). A developer creates a collection link
 * (see developer/capture.ts); volunteers open it on a phone, consent, and upload labelled photos.
 *
 *   GET    /api/capture                        collection info + the consent wording
 *   POST   /api/capture/samples                upload one labelled photo (consent required)
 *   GET    /api/capture/mine?contributor=      what this volunteer has uploaded
 *   DELETE /api/capture/samples/:id?contributor=   remove one of their own uploads
 *
 * The collection token travels in the X-Capture-Token header, never in the path: request paths
 * are written to access logs, the activity-log table and the tunnel provider's logs, and the
 * token is a credential. It (not a login) is what authorises these calls, so every lookup answers an unknown, expired or
 * revoked link identically, and uploads are rate limited, size limited, content-sniffed and capped
 * per volunteer.
 */
import express, { Request, Response } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { catchAsync } from '@/middleware/errorHandler.js';
import { hashHandoffToken } from '@/middleware/auth.js';
import { supabase } from '@/config/database.js';
import { logger } from '@/utils/logger.js';
import { StorageService } from '@/services/storage.js';
import {
  CONSENT_TEXT, CONSENT_VERSION, ITEM_KINDS, LABELS, CARD_TYPES, MAX_FILE_BYTES,
  MAX_SAMPLES_PER_CONTRIBUTOR, isUuid, sniffImage, validateSampleInput,
} from '@/services/captureSamples.js';

const router = express.Router();
const storageService = new StorageService();

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: { error: 'Too many requests, please wait a moment.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.use(limiter);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } });

const NOT_FOUND = { success: false, error: 'This collection link is not valid.' };

async function loadCampaign(req: Request) {
  const token = req.get('x-capture-token') ?? '';
  if (!/^[0-9a-f]{64}$/i.test(token)) return null;
  const { data } = await supabase
    .from('capture_campaigns')
    .select('id, developer_id, label, expires_at, revoked_at')
    .eq('token_hash', hashHandoffToken(token))
    .maybeSingle();
  if (!data || data.revoked_at || new Date(data.expires_at) <= new Date()) return null;
  return data as { id: string; developer_id: string; label: string; expires_at: string };
}

router.get('/', catchAsync(async (req: Request, res: Response) => {
  const c = await loadCampaign(req);
  if (!c) return res.status(404).json(NOT_FOUND);
  res.json({
    success: true,
    label: c.label,
    expires_at: c.expires_at,
    consent_version: CONSENT_VERSION,
    consent_text: CONSENT_TEXT,
    item_kinds: ITEM_KINDS, labels: LABELS, card_types: CARD_TYPES,
    max_samples: MAX_SAMPLES_PER_CONTRIBUTOR,
  });
}));

router.post('/samples', upload.single('file'), catchAsync(async (req: Request, res: Response) => {
  const c = await loadCampaign(req);
  if (!c) return res.status(404).json(NOT_FOUND);

  const parsed = validateSampleInput(req.body ?? {});
  if (!parsed.ok) return res.status(400).json({ success: false, error: parsed.error });
  if (!req.file) return res.status(400).json({ success: false, error: 'Attach a photo.' });
  const mime = sniffImage(req.file.buffer);
  if (!mime) return res.status(400).json({ success: false, error: 'Only JPEG or PNG photos are accepted.' });

  const { count } = await supabase
    .from('capture_samples')
    .select('id', { count: 'exact', head: true })
    .eq('campaign_id', c.id)
    .eq('contributor_id', parsed.value.contributor_id);
  if ((count ?? 0) >= MAX_SAMPLES_PER_CONTRIBUTOR) {
    return res.status(429).json({ success: false, error: 'You have reached the upload limit for this collection.' });
  }

  const filePath = await storageService.storeDocument(
    req.file.buffer, mime === 'image/png' ? 'capture.png' : 'capture.jpg', mime, c.id, 'api',
  );
  const { data, error } = await supabase.from('capture_samples').insert({
    campaign_id: c.id,
    developer_id: c.developer_id,
    contributor_id: parsed.value.contributor_id,
    item_kind: parsed.value.item_kind,
    label: parsed.value.label,
    card_type: parsed.value.card_type,
    file_path: filePath,
    mime_type: mime,
    file_size: req.file.size,
    consent_version: CONSENT_VERSION,
  }).select('id, item_kind, label, created_at').single();
  if (error || !data) {
    await storageService.deleteFile(filePath).catch(() => {});   // never keep a file with no record
    logger.error('Capture sample insert failed', { campaignId: c.id, error: error?.message });
    return res.status(500).json({ success: false, error: 'Could not save the photo. Please try again.' });
  }
  res.status(201).json({ success: true, sample: data });
}));

router.get('/mine', catchAsync(async (req: Request, res: Response) => {
  const c = await loadCampaign(req);
  if (!c) return res.status(404).json(NOT_FOUND);
  const contributor = req.query.contributor;
  if (!isUuid(contributor)) return res.status(400).json({ success: false, error: 'Missing contributor id.' });
  const { data } = await supabase
    .from('capture_samples')
    .select('id, item_kind, label, card_type, created_at')
    .eq('campaign_id', c.id)
    .eq('contributor_id', contributor)
    .order('created_at', { ascending: false });
  res.json({ success: true, samples: data ?? [] });
}));

router.delete('/samples/:id', catchAsync(async (req: Request, res: Response) => {
  const c = await loadCampaign(req);
  if (!c) return res.status(404).json(NOT_FOUND);
  const contributor = req.query.contributor;
  if (!isUuid(contributor) || !isUuid(req.params.id)) return res.status(400).json({ success: false, error: 'Invalid request.' });
  // Only the volunteer who uploaded a photo can remove it through this link.
  const { data: row } = await supabase
    .from('capture_samples')
    .select('id, file_path')
    .eq('id', req.params.id)
    .eq('campaign_id', c.id)
    .eq('contributor_id', contributor)
    .maybeSingle();
  if (!row) return res.status(404).json({ success: false, error: 'Photo not found.' });
  await storageService.deleteFile(row.file_path).catch((err: unknown) =>
    logger.warn('Capture file delete failed', { id: row.id, error: err instanceof Error ? err.message : String(err) }));
  await supabase.from('capture_samples').delete().eq('id', row.id);
  res.json({ success: true });
}));

export default router;
