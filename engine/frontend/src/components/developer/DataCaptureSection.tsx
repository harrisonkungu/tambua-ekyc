import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import QRCode from 'react-qr-code'
import { API_BASE_URL } from '../../config/api'
import { csrfHeader } from '../../lib/csrf'
import { C } from '../../theme'
import { copyToClipboard } from './types'

interface Props { token: string; onUnauthorized: () => void }

type Summary = {
  total: number; by_label: Record<string, number>; by_kind: Record<string, number>; people: number
  bona_fide: number; attacks: number; ready: boolean
  needs: { bona_fide: number; attacks: number; people: number }
}
type Campaign = { id: string; label: string; expires_at: string; revoked_at: string | null }

const LABEL_NAMES: Record<string, string> = {
  bona_fide: 'Genuine', print: 'Printed photo', screen_replay: 'Screen replay', photocopy: 'Photocopy', mask: 'Mask / cut-out', other: 'Other fake',
}

/** Organiser view for consented volunteer data capture: make a link, watch the set grow. */
export function DataCaptureSection({ token, onUnauthorized }: Props) {
  const authHeaders = (token === 'session' ? {} : { Authorization: `Bearer ${token}` }) as Record<string, string>
  const opts = (extra: RequestInit = {}): RequestInit => ({
    credentials: 'include' as RequestCredentials,
    ...extra,
    headers: { ...authHeaders, ...csrfHeader(), ...(extra.headers as Record<string, string> | undefined) },
  })
  const [summary, setSummary] = useState<Summary | null>(null)
  const [campaigns, setCampaigns] = useState<Campaign[]>([])
  const [base, setBase] = useState<string | null>(null)
  const [label, setLabel] = useState('')
  const [hours, setHours] = useState(24)
  const [link, setLink] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const call = async (path: string, init?: RequestInit) => {
    const res = await fetch(`${API_BASE_URL}/api/developer${path}`, opts(init))
    if (res.status === 401) { onUnauthorized(); throw new Error('unauthorized') }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : data?.error?.message || `HTTP ${res.status}`)
    return data
  }
  const refresh = async () => {
    try {
      const [s, c] = await Promise.all([call('/capture/summary'), call('/capture/campaigns')])
      setSummary(s); setCampaigns(c.campaigns)
    } catch { /* shown as empty */ }
  }
  useEffect(() => {
    refresh()
    call('/test/config').then(d => setBase(d.public_base_url ?? null)).catch(() => {})
  }, [])

  const create = async () => {
    setBusy(true)
    try {
      const d = await call('/capture/campaigns', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label, hours }) })
      // The token goes in the URL fragment so it is never sent to a server or written to a log.
      setLink(`${base ?? window.location.origin}/capture#t=${d.token}`)
      refresh()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not create the link') }
    finally { setBusy(false) }
  }
  const revoke = async (id: string) => { try { await call(`/capture/campaigns/${id}`, { method: 'DELETE' }); refresh() } catch (e) { toast.error('Could not revoke') } }

  const card: React.CSSProperties = { background: C.codeBg, border: `1px solid ${C.border}`, padding: 14 }
  const small: React.CSSProperties = { color: C.dim, fontSize: 12 }
  const need = summary && !summary.ready
    ? [summary.needs.bona_fide && `${summary.needs.bona_fide} more genuine`, summary.needs.attacks && `${summary.needs.attacks} more fakes`, summary.needs.people && `${summary.needs.people} more people`].filter(Boolean).join(', ')
    : ''

  return (
    <section style={{ marginTop: 32 }}>
      <h3 style={{ marginBottom: 4 }}>Data capture</h3>
      <p style={{ ...small, marginTop: 0 }}>
        Collect consented photos for testing and training fraud detection. Volunteers open a link on their phone, agree to the terms,
        then upload genuine photos or deliberate fakes (printed, on a screen, photocopied, masked). They can delete their own photos at any time.
      </p>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
        <div style={card}>
          <div style={{ ...small, textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 8 }}>New collection link</div>
          <input value={label} onChange={e => setLabel(e.target.value)} placeholder="Name, e.g. Branch pilot" maxLength={80}
            style={{ width: '100%', padding: 8, marginBottom: 8, background: C.surface, color: C.text, border: `1px solid ${C.border}` }} />
          <label style={small}>Valid for (hours, max 72)&nbsp;
            <input type="number" min={1} max={72} value={hours} onChange={e => setHours(Math.max(1, Math.min(72, Number(e.target.value) || 24)))}
              style={{ width: 70, padding: 6, background: C.surface, color: C.text, border: `1px solid ${C.border}` }} />
          </label>
          <button onClick={create} disabled={busy} style={{ display: 'block', marginTop: 10, padding: '8px 14px', cursor: 'pointer', background: C.accent, color: C.accentInk, border: 0, fontWeight: 600 }}>
            {busy ? 'Creating…' : 'Create link'}
          </button>
          {!base && <p style={{ ...small, color: C.amber }}>No public HTTPS address detected: phones need one to open the link. Start the tunnel first (see the Test console).</p>}
          {link && (
            <div style={{ marginTop: 12 }}>
              <div style={{ background: '#fff', padding: 10, display: 'inline-block' }}><QRCode value={link} size={160} /></div>
              <p style={{ ...small, wordBreak: 'break-all' }}>{link}</p>
              <button onClick={() => copyToClipboard(link)} style={{ padding: '6px 10px', cursor: 'pointer' }}>Copy link</button>
              <p style={{ ...small, color: C.amber }}>Shown once. Anyone with this link can upload until it expires or you revoke it.</p>
            </div>
          )}
        </div>

        <div style={card}>
          <div style={{ ...small, textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 8 }}>Collected so far</div>
          {!summary || summary.total === 0 ? <p style={small}>Nothing yet.</p> : (
            <>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <tbody>
                  {Object.entries(summary.by_label).map(([k, v]) => (
                    <tr key={k}><td style={{ padding: '3px 0', color: C.dim }}>{LABEL_NAMES[k] ?? k}</td><td style={{ textAlign: 'right', fontFamily: C.mono }}>{v}</td></tr>
                  ))}
                  <tr><td style={{ paddingTop: 6, color: C.dim }}>People</td><td style={{ textAlign: 'right', fontFamily: C.mono, paddingTop: 6 }}>{summary.people}</td></tr>
                </tbody>
              </table>
              <p style={{ fontSize: 13, color: summary.ready ? C.green : C.amber, marginBottom: 0 }}>
                {summary.ready ? 'Enough to train and hold out a test set.' : `Not enough to train yet: ${need}.`}
              </p>
            </>
          )}
        </div>
      </div>

      {campaigns.length > 0 && (
        <div style={{ ...card, marginTop: 12 }}>
          <div style={{ ...small, textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 8 }}>Links</div>
          {campaigns.map(c => {
            const live = !c.revoked_at && new Date(c.expires_at) > new Date()
            return (
              <div key={c.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderTop: `1px solid ${C.border}` }}>
                <span style={{ fontSize: 13 }}>{c.label || 'Untitled'} <span style={small}>· {live ? `until ${new Date(c.expires_at).toLocaleString()}` : c.revoked_at ? 'revoked' : 'expired'}</span></span>
                {live && <button onClick={() => revoke(c.id)} style={{ padding: '4px 10px', cursor: 'pointer', color: C.red, background: 'transparent', border: `1px solid ${C.border}` }}>Revoke</button>}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
