#!/usr/bin/env bash
# Export a labelled sample of verification images for model evaluation/training.
# Output goes to devtools/cases/private/dataset/, which is git-ignored. Never commit it.
# Labels are NOT inferred from the verification outcome: a rejected card is usually a genuine
# card the pipeline got wrong. Verification images start as "unlabelled" and a human sets them to
# "bona_fide" or an attack type. Volunteer samples (kind from capture_samples, subject 'v-...')
# arrive already labelled by the volunteer, with consent recorded in the database.
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=devtools/cases/private/dataset
mkdir -p "$OUT/images"
F=(-f docker-compose.yml -f docker-compose.build.yml -f docker-compose.devtools.yml -f docker-compose.tunnel.yml)
Q() { docker compose "${F[@]}" exec -T postgres psql -U idswyft -d idswyft -At -F $'\t' -c "$1"; }

: > "$OUT/manifest.tsv"
printf 'file\tkind\tsubject\toutcome\treason\tlabel\n' >> "$OUT/manifest.tsv"
Q "select d.file_path, case when d.is_back_of_id then 'back' else 'front' end,
          left(md5(r.user_id::text),8), r.status, coalesce(nullif(c.context->>'rejection_reason',''),'-'), 'unlabelled'
   from documents d join verification_requests r on r.id=d.verification_request_id
   left join verification_contexts c on c.verification_id=r.id
   union all
   select cs.file_path, cs.item_kind, 'v-' || left(md5(cs.contributor_id::text),8), 'capture', coalesce(cs.card_type,'-'), cs.label
   from capture_samples cs
   union all
   select s.file_path, 'selfie', left(md5(r.user_id::text),8), r.status, coalesce(nullif(c.context->>'rejection_reason',''),'-'), 'unlabelled'
   from selfies s join verification_requests r on r.id=s.verification_request_id
   left join verification_contexts c on c.verification_id=r.id" |
while IFS=$'\t' read -r path kind subj outcome reason label; do
  [ -n "$path" ] || continue
  name="$(basename "$path")"
  if docker compose "${F[@]}" cp "api:/app/backend/$path" "$OUT/images/$name" >/dev/null 2>&1; then
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "images/$name" "$kind" "$subj" "$outcome" "$reason" "$label" >> "$OUT/manifest.tsv"
  fi
done
echo "exported $(($(wc -l < "$OUT/manifest.tsv") - 1)) images to $OUT"
