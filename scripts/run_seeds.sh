#!/bin/bash
# Pool job: rerun matching, H1 and the time model on all three corpora with the expert + LLM seed lists.
#   usage:  run_seeds.sh <run name> [done file]   (v2: 28-concept expert list; v3: Brian's 143-concept list)
#   data:   $S/data/seeds_<run>/<id>/   (docs.jsonl and docs_stats.json are links to the v1 corpus folders)
#   export: $S/data/site_export_<run>/<id>/
# Safe to rerun: finished steps leave .ok_<step> markers; the time model keeps per-period checkpoints.
set -euo pipefail
P=/mnt/weka/home/xiaochuan.li/11811
S=/mnt/weka/shrd/ci/xiaochuan.li/11811
RUN=${1:?run name, e.g. v3}
DONE=${2:-$S/runs/seeds_$RUN.DONE}
export MLP_SEEDSETS=expert,llm
source $S/venv/bin/activate
cd $P
python -m pytest -q tests
python -m mlp.seeds

step() {  # step <name> <command...>
  local m=$MLP_DATA/.ok_$1; shift
  if [ -e "$m" ]; then echo "skip $(basename "$m")"; return; fi
  echo "== $(date +%T) $*"
  "$@"
  touch "$m"
}

run_corpus() {  # run_corpus <id> <v1 data dir>
  local id=$1 src=$2
  export MLP_DATA=$S/data/seeds_$RUN/$id
  mkdir -p "$MLP_DATA"
  ln -sfn "$src/docs.jsonl" "$MLP_DATA/docs.jsonl"
  ln -sfn "$src/docs_stats.json" "$MLP_DATA/docs_stats.json"
  step match python -m mlp.match --workers 96
  step series python -m mlp.series
  step drift python -m mlp.drift --workers 64
  python -m mlp.export --out $S/data/site_export_$RUN/$id
  python -m mlp.check_export $S/data/site_export_$RUN/$id
  python -m mlp.report --out $MLP_DATA/RESULTS.md
  echo "== $(date +%T) $id done"
}

run_corpus abstracts $S/data/corpora/abstracts
run_corpus rollett $S/data
run_corpus fulltext $S/data/corpora/fulltext
touch "$DONE"
