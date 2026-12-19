import { describe, it, expect, vi } from 'vitest';
import { AuthorizationError, ValidationError } from '../../middleware/errorHandler.js';

// --- AuthorizationError class tests ---
describe('AuthorizationError', () => {
  it('is exported and is a class', () => {
    expect(typeof AuthorizationError).toBe('function');
  });

  it('produces a 403 status code', () => {
    const err = new AuthorizationError();
    expect((err as any).statusCode).toBe(403);
  });

  it('has default message', () => {
    const err = new AuthorizationError();
    expect(err.message).toBe('Not authorized to access this resource');
  });

  it('accepts a custom message', () => {
    const err = new AuthorizationError('custom');
    expect(err.message).toBe('custom');
  });
});

// --- IDOR ownership protection: atomic query pattern ---
describe('IDOR ownership protection — getVerificationRequestForDeveloper pattern', () => {
  function makeVerification(developerId: string) {
    return { id: 'ver-1', developer_id: developerId, user_id: 'user-1', status: 'pending' as const };
  }

  // Simulates the route logic: call atomic query, throw ValidationError if null
  async function simulateOwnershipCheck(
    queryResult: ReturnType<typeof makeVerification> | null
  ) {
    if (!queryResult) {
      throw new ValidationError('Verification request not found', 'verification_id', 'ver-1');
    }
    return queryResult;
  }

  it('returns the verification when the developer owns it', async () => {
    const ver = makeVerification('dev-A');
    const result = await simulateOwnershipCheck(ver);
    expect(result.id).toBe('ver-1');
  });

  it('throws ValidationError when the atomic query returns null (not found or wrong developer)', async () => {
    await expect(simulateOwnershipCheck(null)).rejects.toBeInstanceOf(ValidationError);
  });

  it('atomic query mock returns null when developer_id does not match — routes receive null', async () => {
    const mockService = {
      getVerificationRequestForDeveloper: vi.fn(
        async (id: string, devId: string) =>
          devId === 'dev-A' ? makeVerification('dev-A') : null
      ),
    };

    const resultOwned = await mockService.getVerificationRequestForDeveloper('ver-1', 'dev-A');
    expect(resultOwned).not.toBeNull();

    const resultUnowned = await mockService.getVerificationRequestForDeveloper('ver-1', 'dev-B');
    expect(resultUnowned).toBeNull();
  });

  it('ValidationError has correct statusCode (404-like behavior — no information leak)', () => {
    const err = new ValidationError('Verification request not found', 'verification_id', 'ver-1');
    // ValidationError maps to 400 via errorHandler — not a 403 that would confirm resource existence
    expect((err as any).statusCode).toBe(400);
  });
});

// --- Session/handoff token binding to a single verification (GHSA-hvgx, GHSA-6fwm) ---
describe('session-token binding guard', () => {
  // Mirrors the guard in requireOwnedVerification and the one now added to
  // addressVerification.ts: a bound session token may only act on its own
  // verification; absence of a binding falls back to the developer-only check.
  function bindingAllows(sessionVerificationId: string | undefined, verificationId: string): boolean {
    return !(sessionVerificationId && sessionVerificationId !== verificationId);
  }

  it('allows access when the token is bound to the same verification', () => {
    expect(bindingAllows('ver-1', 'ver-1')).toBe(true);
  });

  it('denies access when a bound token targets a different verification (IDOR)', () => {
    expect(bindingAllows('ver-1', 'ver-2')).toBe(false);
  });

  it('falls back to the developer-only check when no binding is present (API-key / legacy handoff)', () => {
    expect(bindingAllows(undefined, 'ver-2')).toBe(true);
  });

  // GHSA-6fwm: a handoff minted from a session token now carries that session's
  // verification id (handoff.ts /create → auth.ts authenticateHandoffToken),
  // so the same guard rejects cross-verification use of a handoff token.
  it('handoff minted from a session token binds to the session verification', () => {
    const sessionVerification = { id: 'ver-1' };
    const handoffRow: { verification_id?: string } = {};
    handoffRow.verification_id = sessionVerification.id;       // /create session branch
    const sessionVerificationId = handoffRow.verification_id;  // authenticateHandoffToken
    expect(bindingAllows(sessionVerificationId, 'ver-2')).toBe(false);
    expect(bindingAllows(sessionVerificationId, 'ver-1')).toBe(true);
  });
});

// --- Handoff token lifetime vs its bound verification (GHSA-rrm9, finding 2) ---
import { handoffLifetimeAllows } from '../../middleware/handoffLifetime.js';

describe('handoff token lifetime guard (real function)', () => {
  const VID = '76919a03-9768-4f0f-bdf9-b9f090f90218';
  const past = new Date(Date.now() - 1000).toISOString();
  const future = new Date(Date.now() + 60_000).toISOString();
  const allow = (boundStatus: string, tokenExpiresAt: string | null, method: string, path: string, id = VID) =>
    handoffLifetimeAllows({ boundStatus, tokenExpiresAt, method, path, boundVerificationId: id });

  it('allows an active (non-terminal, unexpired) verification for any call', () => {
    expect(allow('AWAITING_BACK', future, 'GET', `/${VID}/status`)).toBe(true);
    expect(allow('AWAITING_BACK', future, 'POST', `/${VID}/back-document`)).toBe(true);
  });

  it('lets the phone page READ its own result once the verification is terminal', () => {
    for (const st of ['verified', 'failed', 'manual_review']) {
      expect(allow(st, past, 'GET', `/${VID}/status`)).toBe(true);
    }
  });

  it('still refuses every other call once terminal: uploads, live capture, restart-less writes', () => {
    expect(allow('failed', past, 'POST', `/${VID}/front-document`)).toBe(false);
    expect(allow('failed', past, 'POST', `/${VID}/back-document`)).toBe(false);
    expect(allow('verified', past, 'POST', `/${VID}/live-capture`)).toBe(false);
    expect(allow('failed', past, 'GET', `/${VID}/results`)).toBe(false);
    expect(allow('failed', past, 'POST', `/${VID}/status`)).toBe(false);
  });

  it('never lets a token read the status of a different verification', () => {
    expect(allow('failed', past, 'GET', '/some-other-id/status')).toBe(false);
  });

  it('refuses an expired session token on a non-terminal verification, even for status', () => {
    expect(allow('AWAITING_LIVE', past, 'GET', `/${VID}/status`)).toBe(false);
    expect(allow('AWAITING_LIVE', past, 'POST', `/${VID}/live-capture`)).toBe(false);
  });
});
