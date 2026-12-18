/**
 * Volunteer data capture: the pure rules (services/captureSamples.ts) and the public,
 * token-authenticated routes (routes/capture.ts). The database and file storage are mocked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  CONSENT_VERSION, MAX_SAMPLES_PER_CONTRIBUTOR, READINESS, sniffImage, summarize, validateSampleInput,
} from '@/services/captureSamples.js';

const state = vi.hoisted(() => ({
  campaign: null as any,
  count: 0,
  sample: null as any,           // row returned for a delete lookup
  inserted: [] as any[],
  insertError: null as null | { message: string },
  stored: [] as any[],
  deletedFiles: [] as string[],
  deletedRows: [] as string[],
  filters: [] as Array<[string, unknown]>,
}));

vi.mock('@/config/database.js', () => ({
  supabase: {
    from: (table: string) => {
      if (table === 'capture_campaigns') {
        const chain: any = { select: () => chain, eq: () => chain, maybeSingle: () => Promise.resolve({ data: state.campaign }) };
        return chain;
      }
      if (table === 'capture_samples') {
        let head = false;
        const chain: any = {
          select: (_c: string, o?: any) => { head = !!o?.head; return chain; },
          eq: (k: string, v: unknown) => { state.filters.push([k, v]); return chain; },
          order: () => Promise.resolve({ data: [] }),
          maybeSingle: () => Promise.resolve({ data: state.sample }),
          then: (res: any) => res(head ? { count: state.count } : { data: [] }),
          insert: (row: any) => {
            state.inserted.push(row);
            return { select: () => ({ single: () => Promise.resolve(state.insertError ? { data: null, error: state.insertError } : { data: { id: 'new-id', ...row }, error: null }) }) };
          },
          delete: () => ({ eq: (_k: string, v: string) => { state.deletedRows.push(v); return Promise.resolve({}); } }),
        };
        return chain;
      }
      throw new Error(`unexpected table ${table}`);
    },
  },
}));
vi.mock('@/services/storage.js', () => ({
  StorageService: class {
    async storeDocument(buf: Buffer, name: string, mime: string) { state.stored.push({ name, mime, size: buf.length }); return 'uploads/documents/x.jpg'; }
    async deleteFile(p: string) { state.deletedFiles.push(p); }
  },
}));
vi.mock('@/utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const TOKEN = 'a'.repeat(64);
const WHO = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const good = (over: Record<string, string> = {}) => ({
  consent: 'true', consent_version: CONSENT_VERSION, contributor_id: WHO,
  item_kind: 'id_front', label: 'print', card_type: 'maisha', ...over,
});

async function app() {
  const { default: router } = await import('@/routes/capture.js');
  const a = express();
  a.use('/api/capture', router);
  return a;
}
const post = async (fields: Record<string, string>, file: Buffer | null = JPEG, token = TOKEN) => {
  let r = request(await app()).post('/api/capture/samples').set('X-Capture-Token', token);
  for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
  return file ? r.attach('file', file, 'p.jpg') : r;
};

beforeEach(() => {
  state.campaign = { id: 'camp-1', developer_id: 'dev-1', label: 'pilot', expires_at: new Date(Date.now() + 3600e3).toISOString(), revoked_at: null };
  state.count = 0; state.sample = null; state.inserted = []; state.insertError = null;
  state.stored = []; state.deletedFiles = []; state.deletedRows = []; state.filters = [];
});

describe('capture rules', () => {
  it('identifies images by content, not by claimed type', () => {
    expect(sniffImage(JPEG)).toBe('image/jpeg');
    expect(sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('image/png');
    expect(sniffImage(Buffer.from('<html>not an image</html>'))).toBeNull();
  });

  it('requires explicit consent to the current wording', () => {
    expect(validateSampleInput(good()).ok).toBe(true);
    expect(validateSampleInput(good({ consent: 'false' })).ok).toBe(false);
    expect(validateSampleInput(good({ consent_version: 'old' })).ok).toBe(false);
    expect(validateSampleInput({ ...good(), consent: undefined as any }).ok).toBe(false);
  });

  it('rejects impossible combinations and bad ids', () => {
    expect(validateSampleInput(good({ label: 'mask', item_kind: 'id_front' })).ok).toBe(false);
    expect(validateSampleInput(good({ label: 'photocopy', item_kind: 'selfie' })).ok).toBe(false);
    expect(validateSampleInput(good({ contributor_id: 'nope' })).ok).toBe(false);
    expect(validateSampleInput(good({ label: 'bogus' })).ok).toBe(false);
    expect(validateSampleInput(good({ item_kind: 'passport' })).ok).toBe(false);
    const selfie = validateSampleInput(good({ item_kind: 'selfie', label: 'mask' }));
    expect(selfie.ok && selfie.value.card_type).toBeNull();
  });

  it('says when the set is big enough to train on, and what is missing', () => {
    const rows = (label: string, n: number, who: (i: number) => string) =>
      Array.from({ length: n }, (_, i) => ({ label, contributor_id: who(i), item_kind: 'selfie' }));
    const small = summarize([...rows('bona_fide', 5, () => WHO), ...rows('print', 2, () => OTHER)]);
    expect(small.ready).toBe(false);
    expect(small.needs.bona_fide).toBe(READINESS.per_class - 5);
    const big = summarize([...rows('bona_fide', 200, i => `p${i % 40}`), ...rows('screen_replay', 200, i => `p${i % 40}`)]);
    expect(big.ready).toBe(true);
    expect(big.people).toBe(40);
  });
});

describe('POST /api/capture/samples', () => {
  it('stores a consented, labelled photo and records the consent version', async () => {
    const res = await post(good());
    expect(res.status).toBe(201);
    expect(state.stored).toHaveLength(1);
    expect(state.inserted[0]).toMatchObject({ campaign_id: 'camp-1', developer_id: 'dev-1', contributor_id: WHO, label: 'print', item_kind: 'id_front', consent_version: CONSENT_VERSION });
  });

  it('keeps the token out of the URL: a token in the path does nothing', async () => {
    const res = await request(await app()).post(`/api/capture/${TOKEN}/samples`).field('consent', 'true');
    expect(res.status).toBe(404);
    expect(state.stored).toHaveLength(0);
  });

  it('treats unknown, expired and revoked links identically', async () => {
    const unknown = await post(good(), JPEG, 'not-a-token');
    state.campaign = null;
    const missing = await post(good());
    state.campaign = { id: 'c', developer_id: 'd', label: '', expires_at: new Date(Date.now() - 1000).toISOString(), revoked_at: null };
    const expired = await post(good());
    state.campaign = { id: 'c', developer_id: 'd', label: '', expires_at: new Date(Date.now() + 1e6).toISOString(), revoked_at: new Date().toISOString() };
    const revoked = await post(good());
    for (const r of [unknown, missing, expired, revoked]) { expect(r.status).toBe(404); expect(r.body.error).toBe(unknown.body.error); }
    expect(state.stored).toHaveLength(0);
  });

  it('refuses without consent, without a photo, and for non-image content', async () => {
    expect((await post(good({ consent: 'false' }))).status).toBe(400);
    expect((await post(good(), null)).status).toBe(400);
    expect((await post(good(), Buffer.from('<?php echo 1; ?>'))).status).toBe(400);
    expect(state.stored).toHaveLength(0);
    expect(state.inserted).toHaveLength(0);
  });

  it('caps what one volunteer can add', async () => {
    state.count = MAX_SAMPLES_PER_CONTRIBUTOR;
    expect((await post(good())).status).toBe(429);
    expect(state.stored).toHaveLength(0);
  });

  it('does not keep a file that has no record', async () => {
    state.insertError = { message: 'boom' };
    expect((await post(good())).status).toBe(500);
    expect(state.deletedFiles).toEqual(['uploads/documents/x.jpg']);
  });
});

describe('DELETE /api/capture/samples/:id', () => {
  const del = async (id: string, contributor: string) =>
    request(await app()).delete(`/api/capture/samples/${id}?contributor=${contributor}`).set('X-Capture-Token', TOKEN);
  const ID = '33333333-3333-4333-8333-333333333333';

  it('lets a volunteer remove their own photo, file and record', async () => {
    state.sample = { id: ID, file_path: 'uploads/documents/mine.jpg' };
    expect((await del(ID, WHO)).status).toBe(200);
    expect(state.deletedFiles).toEqual(['uploads/documents/mine.jpg']);
    expect(state.deletedRows).toEqual([ID]);
    expect(state.filters).toContainEqual(['contributor_id', WHO]);   // the lookup is scoped to them
  });

  it('finds nothing for someone else\'s photo', async () => {
    state.sample = null;   // the scoped lookup returns no row
    expect((await del(ID, OTHER)).status).toBe(404);
    expect(state.deletedFiles).toHaveLength(0);
  });
});
