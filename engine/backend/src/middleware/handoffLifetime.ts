/**
 * May a handoff token still be used, given the verification it is bound to?
 *
 * A handoff token must not outlive its verification (GHSA-rrm9): once that verification
 * is terminal, or its session token has expired, the token is refused. Two things stay
 * allowed: `/restart` (retrying after a failure, handled by the caller), and a read-only
 * GET of the bound verification's own `/status` once it is terminal. The phone page polls
 * that status to show the outcome; refusing it turned every rejection into an endless
 * "loading" screen. The result belongs to the same person who holds the token, which
 * still expires on its own 30-minute clock.
 */
export function handoffLifetimeAllows(opts: {
  boundStatus: string;
  tokenExpiresAt: string | null | undefined;
  method: string;
  path: string;
  boundVerificationId: string;
  now?: Date;
}): boolean {
  const TERMINAL_STATUSES = ['verified', 'failed', 'manual_review'];
  const isTerminal = TERMINAL_STATUSES.includes(opts.boundStatus);
  const tokenExpired = !!opts.tokenExpiresAt && new Date(opts.tokenExpiresAt) < (opts.now ?? new Date());
  if (!isTerminal && !tokenExpired) return true;

  const readsOwnStatus = isTerminal
    && opts.method === 'GET'
    && opts.path.endsWith('/status')
    && opts.path.split('/').includes(opts.boundVerificationId);
  return readsOwnStatus;
}

