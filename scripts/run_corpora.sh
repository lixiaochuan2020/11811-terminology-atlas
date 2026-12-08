#!/bin/bash
# Pool job: run the pipeline on the team corpus (corpus.bib abstracts) and on its Elsevier full text.
#   data:   $S/data/corpora/<id>/      (docs, mentions, series, time model, RESULTS.md)
#   export: $S/data/site_export/<id>/  (copy to site/data/<id>/)
# Safe to rerun: every finished step leaves a marker (.ok_<step>) in the corpus data dir and is skipped
# next time; the time model also keeps its per-period checkpoints. Delete the markers to redo a step.
# Writes the done file only after both exports pass validation.
set -euo pipefail
P=/mnt/weka/home/xiaochuan.li/11811
S=/mnt/weka/shrd/ci/xiaochuan.li/11811
RAW=$S/raw
DONE=${1:-$S/runs/corpora.DONE}
W=${WORKERS:-96}
source $S/venv/bin/activate
cd $P
python -m pytest -q tests

step() {  # step <name> <command...>
  local m=$MLP_DATA/.ok_$1; shift
  if [ -e "$m" ]; then echo "skip $(basename "$m")"; return; fi
  echo "== $(date +%T) $*"
  "$@"
  touch "$m"
}

run_corpus() {  # run_corpus <id> <extra ingest args...>
  local id=$1; shift
  export MLP_DATA=$S/data/corpora/$id
  mkdir -p "$MLP_DATA"
  step ingest python -m mlp.ingest_corpus --bib $RAW/corpus_bib/corpus.bib --workers $W "$@"
  step match python -m mlp.match --workers $W
  step series python -m mlp.series
  step drift python -m mlp.drift --workers 64
  python -m mlp.export --out $S/data/site_export/$id
  python -m mlp.check_export $S/data/site_export/$id
  python -m mlp.report --out $MLP_DATA/RESULTS.md
  echo "== $(date +%T) $id done"
}

run_corpus abstracts
run_corpus fulltext --fulltext $RAW/elsevier_zip/elsevier.zip
touch "$DONE"
