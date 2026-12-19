/**
 * Developer side of consented data capture (developer JWT + CSRF via the router mount).
 *
 *   POST   /api/developer/capture/campaigns        create a time-limited collection link
 *   GET    /api/developer/capture/campaigns        list this developer's links
 *   DELETE /api/developer/capture/campaigns/:id    revoke a link (stops new uploads)
 *   GET    /api/developer/capture/summary          counts, people and readiness to train
 *   DELETE /api/developer/capture/samples/:id      remove any sample from this developer's set
 *
 * The link's token is shown once, at creation; only its hash is stored.
 */
import express, { Request, Response } from 'express';
import crypto from 'crypto';
import { body } from 'express-validator';
import { authenticateDeveloperJWT, hashHandoffToken } from '@/middleware/auth.js';
import { catchAsync, AuthenticationError } from '@/middleware/errorHandler.js';
import { validate } from '@/middleware/validate.js';
import { supabase } from '@/config/database.js';
import { logger } from '@/utils/logger.js';
import { StorageService } from '@/services/storage.js';
import { isUuid, summarize } from '@/services/captureSamples.js';

const router = express.Router();
const storageService = new StorageService();

router.post('/capture/campaigns',
  authenticateDeveloperJWT,
  [
    body('label').optional({ values: 'falsy' }).isString().isLength({ max: 80 }),
    body('hours').optional().isInt({ min: 1, max: 72 }).withMessage('hours must be between 1 and 72'),
  ],
  validate,
  catchAsync(async (req: Request, res: Response) => {
    if (!req.developer) throw new AuthenticationError('Developer authentication required');
    const token = crypto.randomBytes(32).toString('hex');
    const hours = Number(req.body.hours ?? 24);
    const expiresAt = new Date(Date.now() + hours * 3600 * 1000);
    const { data, error } = await supabase.from('capture_campaigns').insert({
      developer_id: req.developer.id,
      label: String(req.body.label ?? '').trim(),
      token_hash: hashHandoffToken(token),
      expires_at: expiresAt.toISOString(),
    }).select('id, label, expires_at').single();
    if (error || !data) {
      logger.error('Capture campaign create failed', { error: error?.message });
      throw new Error('Failed to create the collection link');
    }
    res.status(201).json({ success: true, campaign: data, token });
  }));

router.get('/capture/campaigns',
  authenticateDeveloperJWT,
  catchAsync(async (req: Request, res: Response) => {
    if (!req.developer) throw new AuthenticationError('Developer authentication required');
    const { data: campaigns } = await supabase
      .from('capture_campaigns')
      .select('id, label, expires_at, revoked_at, created_at')
      .eq('developer_id', req.developer.id)
      .order('created_at', { ascending: false })
      .limit(50);
    res.json({ success: true, campaigns: campaigns ?? [] });
  }));

router.delete('/capture/campaigns/:id',
  authenticateDeveloperJWT,
  catchAsync(async (req: Request, res: Response) => {
    if (!req.developer) throw new AuthenticationError('Developer authentication required');
    if (!isUuid(req.params.id)) return res.status(400).json({ success: false, error: 'Invalid id.' });
    await supabase.from('capture_campaigns')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', req.params.id).eq('developer_id', req.developer.id);
    res.json({ success: true });
  }));

router.get('/capture/summary',
  authenticateDeveloperJWT,
  catchAsync(async (req: Request, res: Response) => {
    if (!req.developer) throw new AuthenticationError('Developer authentication required');
    const { data } = await supabase
      .from('capture_samples')
      .select('label, contributor_id, item_kind')
      .eq('developer_id', req.developer.id)
      .limit(50000);
    res.json({ success: true, ...summarize(data ?? []) });
  }));

router.delete('/capture/samples/:id',
  authenticateDeveloperJWT,
  catchAsync(async (req: Request, res: Response) => {
    if (!req.developer) throw new AuthenticationError('Developer authentication required');
    if (!isUuid(req.params.id)) return res.status(400).json({ success: false, error: 'Invalid id.' });
    const { data: row } = await supabase.from('capture_samples')
      .select('id, file_path').eq('id', req.params.id).eq('developer_id', req.developer.id).maybeSingle();
    if (!row) return res.status(404).json({ success: false, error: 'Sample not found.' });
    await storageService.deleteFile(row.file_path).catch(() => {});
    await supabase.from('capture_samples').delete().eq('id', row.id);
    res.json({ success: true });
  }));

export default router;
