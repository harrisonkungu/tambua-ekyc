import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import QRCode from 'react-qr-code'
import { API_BASE_URL } from '../../config/api'
import { csrfHeader } from '../../lib/csrf'
import { copyToClipboard } from './types'

interface TestConsoleSectionProps {
  token: string
  onUnauthorized: () => void
}

type OcrMode = 'front' | 'back' | 'ocr'

interface OcrResponse {
  mode: OcrMode
  elapsed_ms: number
  result: Record<string, any>
}

interface SessionResponse {
  verification_id: string
  session_token: string
  handoff_token: string
  handoff_expires_at: string
  verification_mode: string
  expires_in_seconds: number
}

interface PublicConfig {
  public_base_url: string | null
  source: 'env' | 'tunnel' | null
}

const TUNNEL_CMD =
  'docker compose -f docker-compose.yml -f docker-compose.build.yml -f docker-compose.tunnel.yml --profile tunnel up -d'

const DOCUMENT_TYPES = [
  { value: 'auto', label: 'Auto-detect' },
  { value: 'national_id', label: 'National ID' },
  { value: 'passport', label: 'Passport' },
  { value: 'drivers_license', label: "Driver's licence" },
]

/** Pull a readable message out of whatever error shape the API returned. */
function apiError(data: any, status: number): string {
  const e = data?.error
  if (typeof e === 'string') return e
  if (e && typeof e.message === 'string') return e.message
  if (typeof data?.message === 'string') return data.message
  return `Request failed (HTTP ${status})`
}

/** Flatten the OCR payload into displayable key/value rows (skips nested objects and raw text). */
function toRows(res: Record<string, any>): Array<[string, string]> {
  const ocr = res.ocr ?? res
  const rows: Array<[string, string]> = []
  for (const [k, v] of Object.entries(ocr)) {
    if (k === 'raw_text' || k === 'face_embedding') continue
    if (v === null || v === undefined || v === '' || typeof v === 'object') continue
    rows.push([k, String(v)])
  }
  for (const k of ['ocr_confidence', 'face_confidence', 'face_age', 'face_gender']) {
    if (res[k] !== undefined && res[k] !== null) rows.push([k, String(res[k])])
  }
  if (res.authenticity) rows.push(['authenticity', JSON.stringify(res.authenticity)])
  // Kenya MRZ verdict (front) and back-of-ID scan results
  if (res.mrz_checks) {
    rows.push(['mrz_verdict', String(res.mrz_checks.verdict)])
    if (res.mrz_checks.failed_codes?.length) rows.push(['mrz_failed_checks', res.mrz_checks.failed_codes.join(', ')])
  }
  if ('barcode_format' in res) rows.push(['back.barcode_format', String(res.barcode_format ?? 'none found')])
  if (res.mrz_result) rows.push(['back.mrz_checksums_valid', String(res.mrz_result.checksums_valid)])
  if (res.qr_payload && typeof res.qr_payload === 'object') {
    for (const [k, v] of Object.entries(res.qr_payload)) {
      if (typeof v === 'string' && v.trim()) rows.push([`back.${k}`, v])
    }
  }
  return rows
}

export function TestConsoleSection({ token, onUnauthorized }: TestConsoleSectionProps) {
  const authHeaders = (token === 'session' ? {} : { Authorization: `Bearer ${token}` }) as Record<string, string>

  // ── OCR test ───────────────────────────────────────────────
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string>('')
  const [documentType, setDocumentType] = useState('auto')
  const [country, setCountry] = useState('')
  const [mode, setMode] = useState<OcrMode>('front')
  const [running, setRunning] = useState(false)
  const [ocrError, setOcrError] = useState('')
  const [ocr, setOcr] = useState<OcrResponse | null>(null)

  useEffect(() => {
    if (!file) { setPreview(''); return }
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  const runOcr = async () => {
    if (!file) { setOcrError('Choose an ID or passport image first.'); return }
    setRunning(true); setOcrError(''); setOcr(null)
    try {
      const fd = new FormData()
      fd.append('file', file)
      fd.append('document_type', documentType)
      fd.append('mode', mode)
      if (country.trim()) fd.append('issuing_country', country.trim().toUpperCase())
      const res = await fetch(`${API_BASE_URL}/api/developer/test/ocr`, {
        method: 'POST',
        headers: { ...authHeaders, ...csrfHeader() },
        credentials: 'include' as RequestCredentials,
        body: fd,
      })
      if (res.status === 401) { onUnauthorized(); return }
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.success) throw new Error(apiError(data, res.status))
      setOcr(data as OcrResponse)
    } catch (e) {
      setOcrError(e instanceof Error ? e.message : 'OCR test failed')
    } finally {
      setRunning(false)
    }
  }

  // ── Full verification test (ID + liveness + face match) ────
  const [sessionMode, setSessionMode] = useState<'full' | 'document_only' | 'identity'>('full')
  const [sessionCountry, setSessionCountry] = useState('')
  const [starting, setStarting] = useState(false)
  const [sessionError, setSessionError] = useState('')
  const [session, setSession] = useState<SessionResponse | null>(null)
  const [publicCfg, setPublicCfg] = useState<PublicConfig>({ public_base_url: null, source: null })

  const loadConfig = async (): Promise<PublicConfig> => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/developer/test/config`, {
        headers: authHeaders,
        credentials: 'include' as RequestCredentials,
      })
      if (res.status === 401) { onUnauthorized(); return publicCfg }
      if (!res.ok) return publicCfg
      const data = await res.json()
      const cfg: PublicConfig = { public_base_url: data.public_base_url ?? null, source: data.source ?? null }
      setPublicCfg(cfg)
      return cfg
    } catch {
      return publicCfg
    }
  }

  useEffect(() => { loadConfig() }, [])

  const mobilePath = (s: SessionResponse) =>
    `/verify/mobile?token=${s.handoff_token}&verification_mode=${s.verification_mode}`

  const startSession = async () => {
    setStarting(true); setSessionError(''); setSession(null)
    try {
      // Re-check the public address first: a quick tunnel gets a new one every start.
      await loadConfig()
      const res = await fetch(`${API_BASE_URL}/api/developer/test/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders, ...csrfHeader() },
        credentials: 'include' as RequestCredentials,
        body: JSON.stringify({
          verification_mode: sessionMode,
          ...(sessionCountry.trim() && { issuing_country: sessionCountry.trim().toUpperCase() }),
        }),
      })
      if (res.status === 401) { onUnauthorized(); return }
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.success) throw new Error(apiError(data, res.status))
      setSession(data as SessionResponse)
    } catch (e) {
      setSessionError(e instanceof Error ? e.message : 'Could not start a test session')
    } finally {
      setStarting(false)
    }
  }

  const phoneUrl = session && publicCfg.public_base_url ? `${publicCfg.public_base_url}${mobilePath(session)}` : ''
  const expiresAt = session ? new Date(session.handoff_expires_at) : null

  const rows = ocr ? toRows(ocr.result) : []
  const rawText: string = ocr ? (ocr.result.ocr ?? ocr.result).raw_text || '' : ''
  const prettyJson = ocr ? JSON.stringify(ocr.result, null, 2) : ''

  return (
    <>
      <div className="section-title">
        <h2><span className="num">§ 05</span>Test console</h2>
        <span className="meta">try OCR and liveness with test IDs · nothing here counts toward usage</span>
      </div>

      {/* ── OCR ─────────────────────────────────────────────── */}
      <section className="card">
        <div className="card-head">
          <h3>Test OCR on an ID or passport</h3>
          <span className="sub">// JPEG or PNG, up to 10 MB · the image is not stored</span>
        </div>

        <div className="field-grid">
          <div className="lbl"><b>Image</b><span>front of the document</span></div>
          <div className="ctl">
            <input
              type="file"
              accept="image/jpeg,image/png"
              onChange={(e) => { setFile(e.target.files?.[0] ?? null); setOcr(null); setOcrError('') }}
            />
          </div>

          <div className="lbl"><b>Document type</b><span>auto-detect works for most</span></div>
          <div className="ctl">
            <div className="input">
              <select value={documentType} onChange={(e) => setDocumentType(e.target.value)} style={{ width: '100%', background: 'transparent', border: 0 }}>
                {DOCUMENT_TYPES.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
              </select>
            </div>
          </div>

          <div className="lbl"><b>Issuing country</b><span>2-letter code, blank to auto-detect</span></div>
          <div className="ctl">
            <div className="input">
              <input
                type="text"
                value={country}
                maxLength={2}
                placeholder="KE"
                onChange={(e) => setCountry(e.target.value.replace(/[^a-zA-Z]/g, ''))}
              />
            </div>
          </div>

          <div className="lbl"><b>Pipeline</b><span>what to run on the image</span></div>
          <div className="ctl">
            <div className="input">
              <select value={mode} onChange={(e) => setMode(e.target.value as OcrMode)} style={{ width: '100%', background: 'transparent', border: 0 }}>
                <option value="front">Front of ID: full pipeline (OCR + face + tamper + MRZ)</option>
                <option value="back">Back of ID: barcode / QR / MRZ + printed text</option>
                <option value="ocr">OCR only</option>
              </select>
            </div>
          </div>
        </div>

        <div style={{ padding: '12px 18px', display: 'flex', alignItems: 'center', gap: 12 }}>
          <button type="button" className="btn primary" onClick={runOcr} disabled={running || !file}>
            {running ? 'Reading…' : 'Run OCR'}
          </button>
          {ocr && <span className="mono" style={{ fontSize: 11 }}>done in {(ocr.elapsed_ms / 1000).toFixed(1)}s</span>}
          {ocrError && <span role="alert" style={{ color: 'var(--flag)', fontSize: 13 }}>{ocrError}</span>}
        </div>

        {(preview || ocr) && (
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 20, padding: '0 18px 18px' }}>
            <div>{preview && <img src={preview} alt="Uploaded document preview" style={{ maxWidth: '100%', border: '1px solid var(--rule)' }} />}</div>
            <div>
              {ocr && (
                <>
                  <table className="tbl">
                    <thead><tr><th>Field</th><th>Value</th></tr></thead>
                    <tbody>
                      {rows.length === 0
                        ? <tr><td colSpan={2}>No fields extracted</td></tr>
                        : rows.map(([k, v]) => <tr key={k}><td className="mono">{k}</td><td>{v}</td></tr>)}
                    </tbody>
                  </table>
                  <h4 style={{ margin: '16px 0 6px', fontSize: 12 }}>Raw OCR text</h4>
                  <pre className="code-block" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{rawText || '(empty)'}</pre>
                  <details style={{ marginTop: 12 }}>
                    <summary style={{ cursor: 'pointer', fontSize: 12 }}>Full response</summary>
                    <pre className="code-block" style={{ whiteSpace: 'pre-wrap', maxHeight: 280, overflow: 'auto' }}>{prettyJson}</pre>
                  </details>
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* ── Liveness / full flow ────────────────────────────── */}
      <section className="card" style={{ marginTop: 20 }}>
        <div className="card-head">
          <h3>Run a full verification with liveness on your phone</h3>
          <span className="sub">// one click: creates the session and a QR code for the phone · link valid for 30 minutes</span>
        </div>

        <div className="field-grid">
          <div className="lbl"><b>Flow</b><span>the journey is followed exactly</span></div>
          <div className="ctl">
            <div className="input">
              <select value={sessionMode} onChange={(e) => setSessionMode(e.target.value as 'full' | 'document_only' | 'identity')} style={{ width: '100%', background: 'transparent', border: 0 }}>
                <option value="full">ID front + back, then liveness and face match</option>
                <option value="document_only">ID front + back only (no selfie)</option>
                <option value="identity">ID front only, then liveness and face match</option>
              </select>
            </div>
          </div>

          <div className="lbl"><b>Issuing country</b><span>blank to auto-detect</span></div>
          <div className="ctl">
            <div className="input">
              <input
                type="text"
                value={sessionCountry}
                maxLength={2}
                placeholder="KE"
                onChange={(e) => setSessionCountry(e.target.value.replace(/[^a-zA-Z]/g, ''))}
              />
            </div>
          </div>
        </div>

        <div style={{ padding: '12px 18px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button type="button" className="btn primary" onClick={startSession} disabled={starting}>
            {starting ? 'Starting…' : session ? 'Generate a new link' : 'Generate and start'}
          </button>
          <span className="mono" style={{ fontSize: 11 }}>
            {publicCfg.public_base_url
              ? `phone address: ${publicCfg.public_base_url} (${publicCfg.source === 'tunnel' ? 'auto-detected tunnel' : 'PUBLIC_BASE_URL'})`
              : 'no phone-reachable HTTPS address yet'}
          </span>
          {sessionError && <span role="alert" style={{ color: 'var(--flag)', fontSize: 13 }}>{sessionError}</span>}
        </div>

        {session && (
          <div style={{ padding: '0 18px 18px' }}>
            {phoneUrl ? (
              <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                <div style={{ background: '#fff', padding: 12, border: '1px solid var(--rule)' }}>
                  <QRCode value={phoneUrl} size={180} />
                </div>
                <div style={{ flex: 1, minWidth: 240 }}>
                  <div style={{ fontSize: 13, marginBottom: 8 }}>
                    Scan with your phone camera. This link works once, on <b>one device</b>, until {expiresAt?.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
                    Don&apos;t open it on this computer first, or you may use up the session.
                  </div>
                  <pre className="code-block" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0 }}>{phoneUrl}</pre>
                  <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={async () => { await copyToClipboard(phoneUrl); toast.success('Link copied') }}
                    >Copy link</button>
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => window.open(`${window.location.origin}${mobilePath(session)}`, '_blank', 'noopener,noreferrer')}
                    >Open on this computer instead</button>
                  </div>
                </div>
              </div>
            ) : (
              <div role="status" style={{ border: '1px solid var(--rule)', padding: 14, fontSize: 13 }}>
                <b>Session created, but your phone can&apos;t reach this stack yet.</b>
                <div style={{ margin: '6px 0 8px' }}>
                  Phone cameras only work over HTTPS. Start the free temporary tunnel once. This page finds its address by itself, so
                  then press <i>Generate a new link</i> again:
                </div>
                <pre className="code-block" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0 }}>{TUNNEL_CMD}</pre>
                <div style={{ marginTop: 8 }} className="mono">
                  Or set <code>PUBLIC_BASE_URL=https://your-domain</code> in <code>.env</code> if you already have an HTTPS address.
                  The tunnel exposes this stack, including the login page, to the internet while it runs.
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <button type="button" className="btn ghost sm" onClick={async () => { await copyToClipboard(TUNNEL_CMD); toast.success('Command copied') }}>Copy command</button>
                  <button type="button" className="btn ghost sm" onClick={() => { void loadConfig() }}>Check again</button>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => window.open(`${window.location.origin}${mobilePath(session)}`, '_blank', 'noopener,noreferrer')}
                  >Test on this computer (no camera for liveness)</button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </>
  )
}
