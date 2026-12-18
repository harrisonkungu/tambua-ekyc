import { useEffect, useMemo, useRef, useState } from 'react'
import { API_BASE_URL } from '../config/api'
import { C } from '../theme'

/**
 * Volunteer data capture (opened from a developer's collection link: /capture#t=<token>).
 * The token is in the URL fragment so it never reaches a server log. The volunteer is only a
 * random id kept in this browser; nothing here asks who they are.
 */

type Info = {
  label: string; expires_at: string; consent_version: string; consent_text: string[]
  max_samples: number
}
type Mine = { id: string; item_kind: string; label: string; card_type: string | null; created_at: string }

const ITEMS = [
  { value: 'id_front', label: 'Front of an ID card' },
  { value: 'id_back', label: 'Back of an ID card' },
  { value: 'selfie', label: 'A face' },
]
const KINDS: Array<{ value: string; label: string; how: string; for: string[] }> = [
  { value: 'bona_fide', label: 'Genuine', how: 'A normal photo, taken live, of the real card or real face.', for: ['id_front', 'id_back', 'selfie'] },
  { value: 'print', label: 'Fake: printed photo', how: 'Photograph a printed picture of the card or face.', for: ['id_front', 'id_back', 'selfie'] },
  { value: 'screen_replay', label: 'Fake: shown on a screen', how: 'Photograph a phone or laptop screen showing the card or face.', for: ['id_front', 'id_back', 'selfie'] },
  { value: 'photocopy', label: 'Fake: photocopy', how: 'Photograph a black-and-white or colour photocopy of the card.', for: ['id_front', 'id_back'] },
  { value: 'mask', label: 'Fake: mask or cut-out', how: 'Photograph a face held behind a printed mask or cut-out.', for: ['selfie'] },
  { value: 'other', label: 'Fake: something else', how: 'Any other way you would try to fool a camera. Describe it to the organiser.', for: ['id_front', 'id_back', 'selfie'] },
]
const CARDS = [
  { value: 'maisha', label: 'Maisha card (new)' },
  { value: 'gen2', label: 'Older card (no expiry date)' },
  { value: 'other', label: 'Other' },
]

const contributorId = () => {
  let id = localStorage.getItem('capture_contributor')
  if (!id) { id = crypto.randomUUID(); localStorage.setItem('capture_contributor', id) }
  return id
}

/** Shrink a phone photo so it stays well under the upload limit; keeps enough detail to be useful. */
async function shrink(file: File, maxSide = 2200): Promise<Blob> {
  const bmp = await createImageBitmap(file)
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height))
  if (scale === 1 && file.size < 6 * 1024 * 1024 && file.type === 'image/jpeg') return file
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale)
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  return await new Promise<Blob>((ok, bad) => canvas.toBlob(b => (b ? ok(b) : bad(new Error('encode'))), 'image/jpeg', 0.92))
}

const box: React.CSSProperties = { background: C.panel, border: `1px solid ${C.border}`, padding: 16, marginBottom: 14 }
const btn = (primary = false, disabled = false): React.CSSProperties => ({
  width: '100%', padding: '14px 16px', fontSize: 15, fontWeight: 600, cursor: disabled ? 'not-allowed' : 'pointer',
  border: `1px solid ${primary ? C.accent : C.border}`, background: primary ? C.accent : 'transparent',
  color: primary ? C.accentInk : C.text, opacity: disabled ? 0.5 : 1,
})
const label: React.CSSProperties = { color: C.dim, fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 6, display: 'block' }

export default function CapturePage() {
  const token = useMemo(() => new URLSearchParams(window.location.hash.replace(/^#/, '')).get('t') ?? '', [])
  const me = useMemo(contributorId, [])
  const [info, setInfo] = useState<Info | null>(null)
  const [invalid, setInvalid] = useState(false)
  const [agreed, setAgreed] = useState(localStorage.getItem('capture_consent') === 'yes')
  const [item, setItem] = useState('id_front')
  const [kind, setKind] = useState('bona_fide')
  const [card, setCard] = useState('maisha')
  const [mine, setMine] = useState<Mine[]>([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const input = useRef<HTMLInputElement>(null)

  // The token goes in a header, not the path: paths end up in access logs.
  const base = `${API_BASE_URL}/api/capture`
  const auth = { 'X-Capture-Token': token }
  const loadMine = async () => {
    const r = await fetch(`${base}/mine?contributor=${me}`, { headers: auth })
    if (r.ok) setMine((await r.json()).samples)
  }

  useEffect(() => {
    if (!token) { setInvalid(true); return }
    fetch(base, { headers: auth }).then(async r => {
      if (!r.ok) { setInvalid(true); return }
      setInfo(await r.json()); loadMine()
    }).catch(() => setInvalid(true))
  }, [])

  // Keep the chosen kind valid for the chosen subject (a mask only applies to a face, etc.).
  const allowed = KINDS.filter(k => k.for.includes(item))
  useEffect(() => { if (!allowed.some(k => k.value === kind)) setKind('bona_fide') }, [item])

  const consent = () => { localStorage.setItem('capture_consent', 'yes'); setAgreed(true) }

  const upload = async (file: File) => {
    if (!info) return
    setBusy(true); setMsg(null)
    try {
      const blob = await shrink(file)
      const fd = new FormData()
      fd.append('file', blob, 'photo.jpg')
      fd.append('consent', 'true'); fd.append('consent_version', info.consent_version)
      fd.append('contributor_id', me); fd.append('item_kind', item); fd.append('label', kind)
      if (item !== 'selfie') fd.append('card_type', card)
      const r = await fetch(`${base}/samples`, { method: 'POST', body: fd, headers: auth })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(data.error || `Upload failed (${r.status})`)
      setMsg({ ok: true, text: 'Saved. Thank you. Take another, or change what you are photographing.' })
      loadMine()
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Upload failed' })
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  const remove = async (id: string) => {
    const r = await fetch(`${base}/samples/${id}?contributor=${me}`, { method: 'DELETE', headers: auth })
    if (r.ok) setMine(m => m.filter(x => x.id !== id))
  }

  const shell = (children: React.ReactNode) => (
    <div style={{ minHeight: '100vh', background: C.bg, color: C.text, padding: 16 }}>
      <div style={{ maxWidth: 480, margin: '0 auto' }}>{children}</div>
    </div>
  )

  if (invalid) return shell(<div style={box}><h2 style={{ margin: 0 }}>This link is not valid</h2><p style={{ color: C.dim }}>It may have expired or been switched off. Ask the organiser for a new one.</p></div>)
  if (!info) return shell(<p style={{ color: C.dim }}>Loading…</p>)

  if (!agreed) {
    return shell(<>
      <h2 style={{ marginTop: 8 }}>Help test ID-fraud detection</h2>
      <div style={box}>
        {info.consent_text.map((t, i) => <p key={i} style={{ margin: '0 0 10px', lineHeight: 1.5, color: C.text }}>{t}</p>)}
      </div>
      <button style={btn(true)} onClick={consent}>I understand and agree</button>
      <p style={{ color: C.muted, fontSize: 12 }}>If you do not agree, just close this page. Nothing has been collected.</p>
    </>)
  }

  const selected = KINDS.find(k => k.value === kind)!
  return shell(<>
    <h2 style={{ marginTop: 8, marginBottom: 4 }}>Add a photo</h2>
    {info.label && <p style={{ color: C.dim, marginTop: 0 }}>{info.label}</p>}

    <div style={box}>
      <span style={label}>1. What are you photographing?</span>
      <div style={{ display: 'grid', gap: 8 }}>
        {ITEMS.map(i => <button key={i.value} onClick={() => setItem(i.value)} style={{ ...btn(item === i.value), padding: 10, fontSize: 14 }}>{i.label}</button>)}
      </div>
    </div>

    <div style={box}>
      <span style={label}>2. Genuine, or what kind of fake?</span>
      <div style={{ display: 'grid', gap: 8 }}>
        {allowed.map(k => <button key={k.value} onClick={() => setKind(k.value)} style={{ ...btn(kind === k.value), padding: 10, fontSize: 14 }}>{k.label}</button>)}
      </div>
      <p style={{ color: C.dim, fontSize: 13, marginBottom: 0 }}>{selected.how}</p>
    </div>

    {item !== 'selfie' && (
      <div style={box}>
        <span style={label}>3. Which card?</span>
        <select value={card} onChange={e => setCard(e.target.value)} style={{ width: '100%', padding: 10, background: C.surface, color: C.text, border: `1px solid ${C.border}` }}>
          {CARDS.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
      </div>
    )}

    <input ref={input} type="file" accept="image/*" capture={item === 'selfie' ? 'user' : 'environment'} style={{ display: 'none' }}
      onChange={e => { const f = e.target.files?.[0]; if (f) upload(f) }} />
    <button style={btn(true, busy)} disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Uploading…' : 'Take photo'}</button>
    {msg && <p style={{ color: msg.ok ? C.green : C.red, fontSize: 14 }}>{msg.text}</p>}

    <h3 style={{ marginTop: 28 }}>Your photos ({mine.length})</h3>
    {mine.length === 0 && <p style={{ color: C.dim, fontSize: 14 }}>None yet.</p>}
    {mine.map(m => (
      <div key={m.id} style={{ ...box, display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: 10, marginBottom: 8 }}>
        <span style={{ fontSize: 13 }}>{ITEMS.find(i => i.value === m.item_kind)?.label} · {KINDS.find(k => k.value === m.label)?.label}</span>
        <button onClick={() => remove(m.id)} style={{ background: 'transparent', color: C.red, border: `1px solid ${C.border}`, padding: '6px 10px', cursor: 'pointer' }}>Delete</button>
      </div>
    ))}
  </>)
}
