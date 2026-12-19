#!/usr/bin/env node
// Score the engine on a folder of real Kenyan ID crops (*_front.jpg, *_back.jpg).
// Prints rates only — never field values — so the output is safe to paste.
// Run inside the engine container (it needs the engine on localhost:3002):
//   docker compose cp <dir> engine:/tmp/ke_samples
//   docker compose cp devtools/dataset/benchmark_ke.mjs engine:/app/engine/benchmark_ke_tmp.mjs
//   docker compose exec -T engine node /app/engine/benchmark_ke_tmp.mjs /tmp/ke_samples
//   docker compose exec -T -u root engine rm -rf /tmp/ke_samples /app/engine/benchmark_ke_tmp.mjs
import fs from 'node:fs';
const dir = process.argv[2] || '/tmp/ke_samples';
const URL = process.env.ENGINE_URL || 'http://localhost:3002';
const call = async (route, file) => {
  const fd = new FormData();
  fd.append('file', new Blob([fs.readFileSync(`${dir}/${file}`)], { type: 'image/jpeg' }), 'a.jpg');
  fd.append('document_type', 'national_id'); fd.append('issuing_country', 'KE');
  return (await (await fetch(`${URL}/extract/${route}`, { method: 'POST', body: fd })).json()).result || {};
};
const tally = {}; const add = (g, k, ok) => { const t = (tally[g] ??= {}); const c = (t[k] ??= [0, 0]); c[1]++; if (ok) c[0]++; };
for (const f of fs.readdirSync(dir).filter(n => /_front\.jpg$/.test(n))) {
  const o = (await call('front', f)).ocr || {}; const g = 'front:' + (o.document_variant || 'maisha');
  add(g, 'name', !!o.full_name); add(g, 'id_number', /^\d{7,9}$/.test(o.id_number || ''));
  add(g, 'date_of_birth', !!o.date_of_birth);
  if (g !== 'front:KE_GEN2') add(g, 'expiry_date', !!o.expiry_date);
}
for (const f of fs.readdirSync(dir).filter(n => /_back\.jpg$/.test(n))) {
  const x = await call('back', f); const q = x.qr_payload || {}; const m = x.mrz_result;
  const g = 'back:' + (q.document_variant || (m ? 'maisha' : 'barcode'));
  add(g, 'id_number', /^\d{7,9}$/.test(q.id_number || ''));
  if (m) {
    add(g, 'mrz_checksums_valid', m.checksums_valid === true); add(g, 'date_of_birth', !!q.date_of_birth);
    // The name line should have no run of two or more K/C/Z left over (a damaged chevron) and be 30 long.
    const nl = q.mrz_name_line || '';
    add(g, 'name_line_clean', nl.length === 30 && !/[KCZ]{2,}/.test(nl));
    if (process.env.SHAPES) console.log('  shape', f.slice(0, 6), nl.replace(/[A-Z]/g, 'A'));
  }
}
for (const [g, t] of Object.entries(tally)) console.log(g.padEnd(14), Object.entries(t).map(([k, [a, n]]) => `${k} ${a}/${n}`).join('  '));
