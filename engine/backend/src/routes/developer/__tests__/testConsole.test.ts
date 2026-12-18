/**
 * Developer Test Console endpoints (developer/testConsole.ts).
 *
 *   POST /api/developer/test/ocr      OCR an uploaded ID, nothing stored, no face embedding returned
 *   POST /api/developer/test/session  mint a one-time test session bound to the developer's own key
 *
 * Auth is stubbed (driven by the x-test-principal header); the engine, database and
 * session layers are mocked so these tests pin the route's own behaviour: validation,
 * the embedding strip, key selection, and that the token is stored only as a hash.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';
import { hashHandoffToken } from '@/middleware/auth.js';

const DEV = 'dev-uuid';

const state = vi.hoisted(() => ({
  keys: [] as any[],
  usersInserted: [] as any[],
  handoffInserted: [] as any[],
  handoffError: null as null | { message: string },
  verificationUpdates: [] as any[],
  engineEnabled: true,
  frontCalls: [] as any[],
  backCalls: [] as any[],
  ocrCalls: [] as any[],
  createdRequests: [] as any[],
  savedSessions: [] as any[],
}));

vi.mock('@/config/database.js', () => ({
  supabase: {
    from: (table: string) => {
      if (table === 'api_keys') {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          order: () => Promise.resolve({ data: state.keys, error: null }),
        };
        return chain;
      }
      if (table === 'users') {
        return { insert: (row: any) => { state.usersInserted.push(row); return Promise.resolve({ error: null }); } };
      }
      if (table === 'mobile_handoff_sessions') {
        return {
          insert: (row: any) => {
            state.handoffInserted.push(row);
            return Promise.resolve({ error: state.handoffError });
          },
        };
      }
      if (table === 'verification_requests') {
        return {
          update: (patch: any) => ({
            eq: () => { state.verificationUpdates.push(patch); return Promise.resolve({ error: null }); },
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  },
}));

vi.mock('@/middleware/auth.js', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    authenticateDeveloperJWT: (req: any, res: any, next: any) => {
      if (req.headers['x-test-principal'] !== 'dev') return res.status(401).json({ error: 'unauthenticated' });
      req.developer = { id: DEV, status: 'active' };
      next();
    },
  };
});

vi.mock('@/utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

vi.mock('@/services/engineClient.js', () => ({
  isEngineEnabled: () => state.engineEnabled,
  extractFront: vi.fn(async (_buf: Buffer, opts: any) => {
    state.frontCalls.push(opts);
    return {
      ocr: { full_name: 'WANJIKU MUTHONI KAMAU', issuing_country: opts.issuingCountry ?? null },
      face_embedding: [0.1, 0.2, 0.3],
      face_confidence: 0.9,
      ocr_confidence: 0.95,
    };
  }),
  extractBack: vi.fn(async (_buf: Buffer, opts: any) => {
    state.backCalls.push(opts);
    return { qr_payload: null, mrz_result: null, barcode_format: null, raw_barcode_data: null, raw_text: opts?.includeText ? 'BACK TEXT' : undefined };
  }),
  extractOCR: vi.fn(async (_buf: Buffer, documentType: string) => {
    state.ocrCalls.push(documentType);
    return { name: 'X' };
  }),
}));

vi.mock('@/services/verification.js', () => ({
  VerificationService: class {
    async createVerificationRequest(data: any) {
      state.createdRequests.push(data);
      return { id: 'ver-uuid', ...data };
    }
  },
}));

vi.mock('@/services/sessionPersistence.js', () => ({
  saveSessionState: vi.fn(async (id: string, s: any) => { state.savedSessions.push([id, s]); }),
  loadSessionState: vi.fn(),
}));

vi.mock('@/routes/newVerification.js', () => ({
  createSession: vi.fn(() => ({ getState: () => ({ status: 'AWAITING_FRONT' }) })),
}));

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);

let app: Express;

async function buildApp() {
  const mod = await import('../testConsole.js');
  const a = express();
  a.use(express.json());
  a.use('/api/developer', mod.default);
  a.use((err: any, _req: any, res: any, _next: any) => {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code });
  });
  return a;
}

beforeEach(async () => {
  state.keys = [{ id: 'key-1', is_sandbox: false, expires_at: null }];
  state.usersInserted = [];
  state.handoffInserted = [];
  state.handoffError = null;
  state.verificationUpdates = [];
  state.engineEnabled = true;
  state.frontCalls = [];
  state.backCalls = [];
  state.ocrCalls = [];
  state.createdRequests = [];
  state.savedSessions = [];
  app = await buildApp();
});

describe('POST /api/developer/test/ocr', () => {
  it('requires a developer session', async () => {
    const res = await request(app).post('/api/developer/test/ocr').attach('file', PNG, 'id.png');
    expect(res.status).toBe(401);
    expect(state.frontCalls).toHaveLength(0);
  });

  it('returns extracted fields and never the face embedding', async () => {
    const res = await request(app)
      .post('/api/developer/test/ocr')
      .set('x-test-principal', 'dev')
      .field('document_type', 'national_id')
      .field('issuing_country', 'ke')
      .attach('file', PNG, { filename: 'id.png', contentType: 'image/png' });
    expect(res.status).toBe(200);
    expect(res.body.result.ocr.full_name).toBe('WANJIKU MUTHONI KAMAU');
    expect(res.body.result).not.toHaveProperty('face_embedding');
    expect(JSON.stringify(res.body)).not.toContain('0.1,0.2,0.3');
    // country is upper-cased before it reaches the engine
    expect(state.frontCalls[0]).toMatchObject({ documentType: 'national_id', issuingCountry: 'KE' });
  });

  it('leaves the country unset when none is supplied so the engine can auto-detect', async () => {
    const res = await request(app)
      .post('/api/developer/test/ocr')
      .set('x-test-principal', 'dev')
      .attach('file', JPEG, { filename: 'id.jpg', contentType: 'image/jpeg' });
    expect(res.status).toBe(200);
    expect(state.frontCalls[0].issuingCountry).toBeUndefined();
    expect(state.frontCalls[0].documentType).toBe('auto');
  });

  it('uses the OCR-only endpoint when mode=ocr', async () => {
    const res = await request(app)
      .post('/api/developer/test/ocr')
      .set('x-test-principal', 'dev')
      .field('mode', 'ocr')
      .attach('file', PNG, { filename: 'id.png', contentType: 'image/png' });
    expect(res.status).toBe(200);
    expect(state.ocrCalls).toEqual(['auto']);
    expect(state.frontCalls).toHaveLength(0);
  });

  it('mode=back scans the back of the ID and asks for the printed text', async () => {
    const res = await request(app)
      .post('/api/developer/test/ocr')
      .set('x-test-principal', 'dev')
      .field('mode', 'back')
      .attach('file', PNG, { filename: 'back.png', contentType: 'image/png' });
    expect(res.status).toBe(200);
    expect(state.backCalls).toEqual([{ includeText: true }]);
    expect(res.body.result.raw_text).toBe('BACK TEXT');
    expect(state.frontCalls).toHaveLength(0);
  });

  it('rejects a file whose bytes are not an image even if the content-type says so', async () => {
    const res = await request(app)
      .post('/api/developer/test/ocr')
      .set('x-test-principal', 'dev')
      .attach('file', Buffer.from('<html>not an image</html>'), { filename: 'x.png', contentType: 'image/png' });
    expect(res.status).toBe(400);
    expect(state.frontCalls).toHaveLength(0);
  });

  it('rejects a missing file, a bad document type and a bad country', async () => {
    const noFile = await request(app).post('/api/developer/test/ocr').set('x-test-principal', 'dev');
    expect(noFile.status).toBe(400);

    const badType = await request(app)
      .post('/api/developer/test/ocr').set('x-test-principal', 'dev')
      .field('document_type', 'selfie')
      .attach('file', PNG, { filename: 'id.png', contentType: 'image/png' });
    expect(badType.status).toBe(400);

    const badCountry = await request(app)
      .post('/api/developer/test/ocr').set('x-test-principal', 'dev')
      .field('issuing_country', 'KEN')
      .attach('file', PNG, { filename: 'id.png', contentType: 'image/png' });
    expect(badCountry.status).toBe(400);
  });

  it('answers 503 when the engine is not configured', async () => {
    state.engineEnabled = false;
    const res = await request(app)
      .post('/api/developer/test/ocr')
      .set('x-test-principal', 'dev')
      .attach('file', PNG, { filename: 'id.png', contentType: 'image/png' });
    expect(res.status).toBe(503);
  });
});

describe('POST /api/developer/test/session', () => {
  it('requires a developer session', async () => {
    const res = await request(app).post('/api/developer/test/session').send({});
    expect(res.status).toBe(401);
  });

  it('asks the developer to create an API key when they have none', async () => {
    state.keys = [];
    const res = await request(app).post('/api/developer/test/session').set('x-test-principal', 'dev').send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/API key/i);
    expect(state.createdRequests).toHaveLength(0);
  });

  it('skips expired keys and binds the session to the newest live one', async () => {
    state.keys = [
      { id: 'expired', is_sandbox: false, expires_at: '2000-01-01T00:00:00Z' },
      { id: 'live', is_sandbox: true, expires_at: null },
    ];
    const res = await request(app).post('/api/developer/test/session').set('x-test-principal', 'dev').send({});
    expect(res.status).toBe(201);
    const patch = state.verificationUpdates[0];
    expect(patch.api_key_id).toBe('live');
    expect(patch.session_api_key_id).toBe('live');
    expect(state.createdRequests[0]).toMatchObject({ developer_id: DEV, is_sandbox: true, source: 'api' });
  });

  it('returns a one-time token and stores only its hash', async () => {
    const res = await request(app)
      .post('/api/developer/test/session')
      .set('x-test-principal', 'dev')
      .send({ verification_mode: 'document_only', issuing_country: 'ke' });
    expect(res.status).toBe(201);
    expect(res.body.verification_id).toBe('ver-uuid');
    expect(res.body.session_token).toMatch(/^[0-9a-f]{64}$/);

    const patch = state.verificationUpdates[0];
    expect(patch.session_token_hash).toBeTruthy();
    expect(patch.session_token_hash).not.toBe(res.body.session_token);
    // the same HMAC the verify pipeline uses to look the token up later
    expect(patch.session_token_hash).toBe(hashHandoffToken(res.body.session_token));
    expect(new Date(patch.session_token_expires_at).getTime()).toBeGreaterThan(Date.now());
    expect(patch.verification_mode).toBe('document_only');
    expect(patch.issuing_country).toBe('KE');
    expect(state.savedSessions[0][0]).toBe('ver-uuid');
    // a throwaway user, never a real one
    expect(state.usersInserted).toHaveLength(1);
    expect(state.createdRequests[0].user_id).toBe(state.usersInserted[0].id);
  });

  it('mints a phone handoff token bound to the verification, stored only as a hash', async () => {
    const before = Date.now();
    const res = await request(app).post('/api/developer/test/session').set('x-test-principal', 'dev').send({});
    expect(res.status).toBe(201);
    expect(res.body.handoff_token).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.handoff_token).not.toBe(res.body.session_token);

    const row = state.handoffInserted[0];
    expect(row.token).toBe(hashHandoffToken(res.body.handoff_token));
    expect(row.token).not.toBe(res.body.handoff_token);
    expect(row).toMatchObject({ api_key_id: 'key-1', verification_id: 'ver-uuid', source: 'demo' });
    expect(row.user_id).toBe(state.usersInserted[0].id);
    // 30 minutes, same as /api/verify/handoff/create
    const ttl = new Date(row.expires_at).getTime() - before;
    expect(ttl).toBeGreaterThan(29 * 60 * 1000);
    expect(ttl).toBeLessThanOrEqual(30 * 60 * 1000 + 5000);
    expect(res.body.handoff_expires_at).toBe(row.expires_at);
  });

  it('fails the request if the handoff cannot be stored', async () => {
    state.handoffError = { message: 'boom' };
    const res = await request(app).post('/api/developer/test/session').set('x-test-principal', 'dev').send({});
    expect(res.status).toBe(500);
    expect(res.body).not.toHaveProperty('handoff_token');
  });

  it.each(['full', 'document_only', 'identity'])('accepts the %s journey and stores it on the verification', async (mode) => {
    const res = await request(app)
      .post('/api/developer/test/session').set('x-test-principal', 'dev')
      .send({ verification_mode: mode });
    expect(res.status).toBe(201);
    expect(res.body.verification_mode).toBe(mode);
    expect(state.verificationUpdates.some((u: any) => u.verification_mode === mode)).toBe(true);
  });

  it('rejects unsupported verification modes', async () => {
    const res = await request(app)
      .post('/api/developer/test/session').set('x-test-principal', 'dev')
      .send({ verification_mode: 'age_only' });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/developer/test/config', () => {
  const OLD_ENV = { ...process.env };
  afterEach(() => {
    process.env = { ...OLD_ENV };
    vi.unstubAllGlobals();
  });

  it('requires a developer session', async () => {
    const res = await request(app).get('/api/developer/test/config');
    expect(res.status).toBe(401);
  });

  it('reports no public URL when nothing is configured', async () => {
    delete process.env.PUBLIC_BASE_URL;
    delete process.env.TUNNEL_METRICS_URL;
    const res = await request(app).get('/api/developer/test/config').set('x-test-principal', 'dev');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ public_base_url: null, source: null });
  });

  it('uses PUBLIC_BASE_URL, reduced to its origin', async () => {
    process.env.PUBLIC_BASE_URL = 'https://kyc.example.co.ke/some/path?x=1';
    const res = await request(app).get('/api/developer/test/config').set('x-test-principal', 'dev');
    expect(res.body).toMatchObject({ public_base_url: 'https://kyc.example.co.ke', source: 'env' });
  });

  it('refuses a plain-http or credentialed PUBLIC_BASE_URL (phone cameras need HTTPS)', async () => {
    delete process.env.TUNNEL_METRICS_URL;
    for (const bad of ['http://192.168.1.5', 'https://user:pw@kyc.example.co.ke', 'not a url']) {
      process.env.PUBLIC_BASE_URL = bad;
      const res = await request(app).get('/api/developer/test/config').set('x-test-principal', 'dev');
      expect(res.body.public_base_url).toBeNull();
    }
  });

  it('discovers a cloudflared quick tunnel from its metrics endpoint', async () => {
    delete process.env.PUBLIC_BASE_URL;
    process.env.TUNNEL_METRICS_URL = 'http://tunnel:2000/';
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ hostname: 'Random-Words.trycloudflare.com' }) }));
    vi.stubGlobal('fetch', fetchMock);
    // supertest uses its own http client, so only the route's fetch() is stubbed
    const res = await request(app).get('/api/developer/test/config').set('x-test-principal', 'dev');
    expect(fetchMock).toHaveBeenCalledWith('http://tunnel:2000/quicktunnel', expect.anything());
    expect(res.body).toMatchObject({ public_base_url: 'https://random-words.trycloudflare.com', source: 'tunnel' });
  });

  it('ignores a malformed tunnel hostname and a tunnel that is down', async () => {
    delete process.env.PUBLIC_BASE_URL;
    process.env.TUNNEL_METRICS_URL = 'http://tunnel:2000';
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ hostname: 'evil.com/../x' }) })));
    let res = await request(app).get('/api/developer/test/config').set('x-test-principal', 'dev');
    expect(res.body.public_base_url).toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    res = await request(app).get('/api/developer/test/config').set('x-test-principal', 'dev');
    expect(res.body.public_base_url).toBeNull();
  });
});
