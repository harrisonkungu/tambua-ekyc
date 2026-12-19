import { C } from '../../theme'
import type { DecisionExplanation } from './types'

const SEVERITY: Record<string, { label: string; color: string; bg: string }> = {
  blocking: { label: 'Blocking', color: C.red, bg: C.redDim },
  review: { label: 'Needs review', color: C.amber, bg: C.amberDim },
  info: { label: 'Note', color: C.muted, bg: C.surface },
}
const OUTCOME: Record<string, { label: string; color: string }> = {
  match: { label: 'Match', color: C.green },
  mismatch: { label: 'Different', color: C.red },
  unreadable_on_back: { label: 'Not readable on back', color: C.amber },
  unreadable_on_front: { label: 'Not readable on front', color: C.amber },
  not_compared: { label: 'Not compared', color: C.muted },
  not_on_card: { label: 'Not printed on this card', color: C.muted },
}
const STAGE: Record<string, string> = {
  front: 'Front of ID', back: 'Back of ID', cross_validation: 'Front vs back',
  liveness: 'Liveness', face_match: 'Face match', risk: 'Risk',
}

/** Why a verification ended the way it did, and what each side of the ID said. */
export function DecisionExplanationPanel({ explanation }: { explanation: DecisionExplanation }) {
  const { headline, reasons, field_comparison } = explanation
  const cell = { padding: '6px 8px', fontFamily: C.mono, fontSize: 12, color: C.text, borderTop: `1px solid ${C.border}`, wordBreak: 'break-word' as const }
  return (
    <div style={{ gridColumn: '1 / -1', background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: 14 }}>
      <div style={{ color: C.muted, fontSize: 11, marginBottom: 6, fontWeight: 600 }}>Why this result</div>
      <div style={{ color: C.text, fontSize: 14, marginBottom: reasons.length ? 10 : 0 }}>{headline}</div>

      {reasons.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {reasons.map((r, i) => {
            const s = SEVERITY[r.severity] ?? SEVERITY.info
            return (
              <div key={r.code + i} style={{ background: s.bg, border: `1px solid ${s.color}33`, borderRadius: 6, padding: '8px 10px' }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', marginBottom: 2 }}>
                  <span style={{ color: s.color, fontSize: 11, fontWeight: 600 }}>{s.label}</span>
                  <span style={{ color: C.muted, fontSize: 11 }}>{STAGE[r.stage] ?? r.stage}</span>
                  <span style={{ color: C.muted, fontSize: 10, fontFamily: C.mono, marginLeft: 'auto' }}>{r.code}</span>
                </div>
                <div style={{ color: C.text, fontSize: 13, lineHeight: 1.45 }}>{r.message}</div>
              </div>
            )
          })}
        </div>
      )}

      {field_comparison.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div style={{ color: C.muted, fontSize: 11, marginBottom: 6, fontWeight: 600 }}>Front vs back, field by field</div>
          <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
            <thead>
              <tr>
                {['Field', 'Front', 'Back', 'Result'].map(h => (
                  <th key={h} style={{ textAlign: 'left', color: C.muted, fontSize: 11, fontWeight: 500, padding: '4px 8px' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {field_comparison.map(f => {
                const o = OUTCOME[f.outcome] ?? OUTCOME.not_compared
                return (
                  <tr key={f.field}>
                    <td style={{ ...cell, fontFamily: 'inherit' }}>{f.label}</td>
                    <td style={cell}>{f.front ?? <span style={{ color: C.muted }}>not read</span>}</td>
                    <td style={cell}>{f.back ?? <span style={{ color: C.muted }}>not read</span>}</td>
                    <td style={{ ...cell, color: o.color, fontFamily: 'inherit' }}>
                      {o.label}{f.score != null && f.outcome !== 'match' ? ` (${(f.score * 100).toFixed(0)}%)` : ''}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
