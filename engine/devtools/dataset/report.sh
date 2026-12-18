#!/usr/bin/env bash
# Is there enough labelled data to train a presentation-attack (spoof) detector?
set -euo pipefail
cd "$(dirname "$0")/../.."
M=devtools/cases/private/dataset/manifest.tsv
[ -f "$M" ] || { echo "run devtools/dataset/export.sh first"; exit 1; }
MIN_PER_CLASS=${MIN_PER_CLASS:-200}; MIN_SUBJECTS=${MIN_SUBJECTS:-30}
awk -F'\t' -v min="$MIN_PER_CLASS" -v minsub="$MIN_SUBJECTS" '
  NR==1 {next}
  {n[$6]++; kind[$2]++; sub_[$3]=1}
  END {
    print "images by label:"; for (l in n) printf "  %-14s %d\n", l, n[l]
    print "images by kind:";  for (k in kind) printf "  %-14s %d\n", k, kind[k]
    s=0; for (x in sub_) s++
    printf "distinct people: %d (need >= %d)\n", s, minsub
    bona=n["bona_fide"]+0; att=0; for (l in n) if (l!="bona_fide" && l!="unlabelled") att+=n[l]
    printf "bona fide: %d, attacks: %d, unlabelled: %d (need >= %d of each of bona fide and attack)\n", bona, att, n["unlabelled"]+0, min
    ok = (bona>=min && att>=min && s>=minsub)
    print ok ? "READY: enough labelled data to train and hold out a test set." : "NOT READY: training now would not learn to detect spoofs."
    exit ok?0:2
  }' "$M"
