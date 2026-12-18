import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { API_BASE_URL } from '../../config/api'
import { csrfHeader } from '../../lib/csrf'
import { C } from '../../theme'

interface Props { token: string; onUnauthorized: () => void }

type Setting = { enabled: boolean; review_at: number | null; reject_at: number | null }
type FaceMatch = { reject_below: number; auto_approve_at: number | null }
type Policy = { version: 1; preset: string; controls: Record<string, Setting>; face_match: FaceMatch }
type Info = { id: string; title: string; description: string; applies_to: string }
type Status = { available: boolean; note: string }
type Payload = { policy: Policy; is_default: boolean; presets: Record<string, Policy>; controls: Info[]; detector_status: Record<string, Status> }

const PRESET_BLURB: Record<string, string> = {
  lenient: 'Fewest false alarms. Sends only strong signals to review and never refuses on its own.',
  recommended: 'Starting point. Clear copies and edits are refused; borderline cases go to a person.',
  strict: 'Most cases reviewed or refused. Expect more genuine customers to be held back.',
}

/** A cut-off input: empty means "never take this action". */
function Cut({ value, onChange, label }: { value: number | null; onChange: (v: number | null) => void; label: string }) {
  return (
    <label style={{ fontSize: 12, color: C.dim, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      {label}
      <input type="number" step={0.05} min={0} max={1} value={value ?? ''} placeholder="never"
        onChange={e => onChange(e.target.value === '' ? null : Math.min(1, Math.max(0, Number(e.target.value))))}
        style={{ width: 72, padding: 5, background: C.surface, color: C.text, border: `1px solid ${C.border}`, fontFamily: C.mono }} />
    </label>
  )
}

/** Fraud controls: a preset, then per-control cut-offs. Risk runs 0 (looks genuine) to 1 (looks fake). */
export function FraudControlsSection({ token, onUnauthorized }: Props) {
  const authHeaders = (token === 'session' ? {} : { Authorization: `Bearer ${token}` }) as Record<string, string>
  const opts = (extra: RequestInit = {}): RequestInit => ({
    credentials: 'include' as RequestCredentials, ...extra,
    headers: { ...authHeaders, ...csrfHeader(), ...(extra.headers as Record<string, string> | undefined) },
  })
  const call = async (path: string, init?: RequestInit) => {
    const res = await fetch(`${API_BASE_URL}/api/developer${path}`, opts(init))
    if (res.status === 401) { onUnauthorized(); throw new Error('unauthorized') }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : data?.error?.message || `HTTP ${res.status}`)
    return data
  }
  const [data, setData] = useState<Payload | null>(null)
  const [draft, setDraft] = useState<Policy | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    call('/settings/fraud-controls').then((d: Payload) => { setData(d); setDraft(d.policy) }).catch(() => {})
  }, [])

  if (!data || !draft) return null
  const dirty = JSON.stringify(draft) !== JSON.stringify(data.policy)
  const card: React.CSSProperties = { background: C.codeBg, border: `1px solid ${C.border}`, padding: 14, marginTop: 10 }
  const small: React.CSSProperties = { color: C.dim, fontSize: 12 }

  const setControl = (id: string, patch: Partial<Setting>) =>
    setDraft({ ...draft, preset: 'custom', controls: { ...draft.controls, [id]: { ...draft.controls[id], ...patch } } })
  const setFace = (patch: Partial<FaceMatch>) => setDraft({ ...draft, preset: 'custom', face_match: { ...draft.face_match, ...patch } })

  const save = async (body: Record<string, unknown>) => {
    setBusy(true)
    try {
      const r = await call('/settings/fraud-controls', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      setData({ ...data, policy: r.policy, is_default: false }); setDraft(r.policy)
      toast.success('Fraud controls saved. They apply to new verifications.')
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not save') }
    finally { setBusy(false) }
  }

  const btn = (primary: boolean): React.CSSProperties => ({ padding: '7px 12px', cursor: 'pointer', border: primary ? 0 : `1px solid ${C.border}`, background: primary ? C.accent : 'transparent', color: primary ? C.accentInk : C.text, fontWeight: primary ? 600 : 400 })

  return (
    <section style={{ marginTop: 32 }}>
      <h3 style={{ marginBottom: 4 }}>Fraud controls</h3>
      <p style={{ ...small, marginTop: 0 }}>
        Each control measures a <b>risk</b> from 0 (looks genuine) to 1 (looks fake). At or above <b>Review</b> a person must look at the case;
        at or above <b>Refuse</b> the verification is rejected. Leave a box empty to never take that action. Changes apply to new verifications only.
        {data.is_default && ' You are on the recommended defaults.'}
      </p>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {Object.keys(data.presets).map(name => (
          <button key={name} onClick={() => save({ preset: name })} disabled={busy}
            title={PRESET_BLURB[name]}
            style={{ ...btn(draft.preset === name), textTransform: 'capitalize' }}>{name}</button>
        ))}
        <span style={small}>{draft.preset === 'custom' ? 'Custom values' : PRESET_BLURB[draft.preset]}</span>
      </div>

      {data.controls.map(info => {
        const c = draft.controls[info.id]; const st = data.detector_status[info.id]
        return (
          <div key={info.id} style={{ ...card, opacity: c.enabled ? 1 : 0.6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <label style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
                <input type="checkbox" checked={c.enabled} onChange={e => setControl(info.id, { enabled: e.target.checked })} />
                {info.title}
              </label>
              <span style={{ display: 'inline-flex', gap: 14 }}>
                <Cut label="Review at" value={c.review_at} onChange={v => setControl(info.id, { review_at: v })} />
                <Cut label="Refuse at" value={c.reject_at} onChange={v => setControl(info.id, { reject_at: v })} />
              </span>
            </div>
            <p style={{ ...small, margin: '6px 0 0' }}>{info.description}</p>
            {st && <p style={{ ...small, margin: '4px 0 0', color: st.available ? C.dim : C.amber }}>{st.available ? '' : 'Not active: '}{st.note}</p>}
          </div>
        )
      })}

      <div style={card}>
        <div style={{ fontWeight: 600 }}>Face match (ID portrait vs live photo)</div>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 8 }}>
          <label style={{ fontSize: 12, color: C.dim, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            Refuse below similarity
            <input type="number" step={0.05} min={0} max={1} value={draft.face_match.reject_below}
              onChange={e => setFace({ reject_below: Math.min(1, Math.max(0, Number(e.target.value) || 0)) })}
              style={{ width: 72, padding: 5, background: C.surface, color: C.text, border: `1px solid ${C.border}`, fontFamily: C.mono }} />
          </label>
          <Cut label="Approve without a person at" value={draft.face_match.auto_approve_at} onChange={v => setFace({ auto_approve_at: v })} />
        </div>
        <p style={{ ...small, margin: '6px 0 0', color: C.amber }}>
          Leave auto-approve empty. Measured here, the face matcher scored a different person higher than the same person on printed ID
          portraits, so a good score is not trusted: every case that clears the refuse line goes to a reviewer.
        </p>
      </div>

      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button style={btn(true)} disabled={!dirty || busy} onClick={() => save({ policy: draft })}>{busy ? 'Saving…' : 'Save changes'}</button>
        <button style={btn(false)} disabled={!dirty || busy} onClick={() => setDraft(data.policy)}>Discard</button>
      </div>
    </section>
  )
}
