import { C } from '../../theme'

type Extracted = {
  front: Record<string, unknown> | null
  back: Record<string, unknown> | null
  back_format: string | null
  front_face_detected: boolean | null
}

const HIDE = new Set(['detected_document_type', 'classification_confidence', 'name', 'expiration_date', 'ke_card_variant', 'document_variant'])
const NOT_PRINTED = 'not printed on this card'
// Fields the older Kenyan ID simply does not carry, as opposed to ones the engine failed to read.
const ABSENT_ON_GEN2 = new Set(['expiry_date', 'nationality'])
const label = (k: string) => k.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase())

function rows(obj: Record<string, unknown> | null, gen2: boolean) {
  if (!obj) return []
  return Object.entries(obj)
    .filter(([k, v]) => !HIDE.has(k) && v !== null && v !== undefined && typeof v !== 'object')
    .map(([k, v]) => [label(k), gen2 && ABSENT_ON_GEN2.has(k) && String(v) === '' ? NOT_PRINTED : String(v)] as const)
}

function Table({ title, note, data }: { title: string; note?: string; data: ReadonlyArray<readonly [string, string]> }) {
  return (
    <div style={{ background: C.codeBg, border: `1px solid ${C.border}`, padding: 12, minWidth: 0 }}>
      <div style={{ color: C.dim, fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 4 }}>{title}</div>
      {note && <div style={{ color: C.muted, fontSize: 11, marginBottom: 8 }}>{note}</div>}
      {data.length === 0 ? (
        <div style={{ color: C.muted, fontSize: 12 }}>Nothing was extracted.</div>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <tbody>
            {data.map(([k, v]) => (
              <tr key={k}>
                <td style={{ padding: '4px 10px 4px 0', color: C.dim, fontSize: 11, whiteSpace: 'nowrap', verticalAlign: 'top', borderTop: `1px solid ${C.border}` }}>{k}</td>
                <td style={{ padding: '4px 0', color: v === '' || v === NOT_PRINTED ? C.muted : C.text, fontFamily: C.mono, fontSize: 12, wordBreak: 'break-word', borderTop: `1px solid ${C.border}` }}>{v === '' ? 'not read' : v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

/** What the engine read from each side of the ID, side by side with the photos. */
export function ExtractedFieldsPanel({ extracted }: { extracted: Extracted }) {
  const gen2 = extracted.front?.document_variant === 'KE_GEN2' || extracted.back?.document_variant === 'KE_GEN2'
  const front = rows(extracted.front, gen2)
  const back = rows(extracted.back, gen2)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 12 }}>
      <Table
        title="Extracted from the front"
        note={extracted.front_face_detected === false ? 'No portrait was detected on this image.' : undefined}
        data={front}
      />
      <Table
        title="Extracted from the back"
        note={[extracted.back_format ? `Read as ${extracted.back_format}` : '', gen2 ? 'Older Kenyan ID: no expiry date or nationality is printed' : ''].filter(Boolean).join(' · ') || undefined}
        data={back}
      />
    </div>
  )
}
