#!/bin/bash
# Slurm job (cpuonly): one expert seed file on one corpus -> matching, H1 series, time model, site export, report.
#   usage:  sbatch ... run_seedfile.sh <seed list: seeds | seeds_29 | seeds_77> <corpus: rollett | abstracts | fulltext | zh>
#   data:   $S/data/runs_2977/<seed list>/<corpus>/   (docs.jsonl and docs_stats.json link to the ingested corpus)
#   export: $S/data/site_2977/<seed list>/<corpus>/
#   done:   $S/runs/2977/<seed list>.<corpus>.DONE, written last, after the export check passes
# Safe to rerun and to requeue after preemption: finished steps leave .ok_<step> markers and the time model
# keeps one checkpoint per period. The time model reads English text only, so it is skipped for zh.
set -euo pipefail
S=/mnt/weka/shrd/ci/xiaochuan.li/11811
P=$S/src/seeds-29-77
SEED=${1:?seed list}
CORPUS=${2:?corpus}
DONE=$S/runs/2977/$SEED.$CORPUS.DONE
if [ -e "$DONE" ]; then echo "already done: $DONE"; exit 0; fi
N=${SLURM_CPUS_PER_TASK:-8}

export MLP_SEEDSETS=expert
export MLP_SEEDS_FILE=$P/mlp/$SEED.yaml
export MLP_DATA=$S/data/runs_2977/$SEED/$CORPUS
OUT=$S/data/site_2977/$SEED/$CORPUS
source $S/venv/bin/activate
cd $P
echo "== $(date +%T) $SEED x $CORPUS on ${SLURMD_NODENAME:-?} with $N CPUs (restart ${SLURM_RESTART_COUNT:-0})"

case $CORPUS in
  rollett) SRC=$S/data ;;
  abstracts|fulltext) SRC=$S/data/corpora/$CORPUS ;;
  zh) SRC=$S/data/corpora/zh ;;
  *) echo "unknown corpus $CORPUS"; exit 2 ;;
esac

if [ "$CORPUS" = zh ] && [ ! -e $SRC/.ok_ingest ]; then
  # first zh job to get here ingests the corpus; the others wait on the lock and then reuse it
  mkdir -p $SRC
  exec 9>$SRC/.ingest.lock
  flock 9
  if [ ! -e $SRC/.ok_ingest ]; then
    echo "== $(date +%T) ingest corpus_zh.bib"
    MLP_DATA=$SRC python -m mlp.ingest_corpus --bib $S/raw/corpus_zh/corpus_zh.bib --out $SRC/docs.jsonl --id zh --name "NAPSTIC Chinese abstracts"
    touch $SRC/.ok_ingest
  fi
  flock -u 9
fi

mkdir -p "$MLP_DATA"
ln -sfn "$SRC/docs.jsonl" "$MLP_DATA/docs.jsonl"
ln -sfn "$SRC/docs_stats.json" "$MLP_DATA/docs_stats.json"
python -m mlp.seeds

step() {  # step <name> <command...>
  local m=$MLP_DATA/.ok_$1; shift
  if [ -e "$m" ]; then echo "skip $(basename "$m")"; return; fi
  echo "== $(date +%T) $*"
  "$@"
  touch "$m"
}

step match python -m mlp.match --workers $N
step series python -m mlp.series
if [ "$CORPUS" != zh ]; then
  step drift python -m mlp.drift --workers $N
fi
python -m mlp.export --out $OUT
python -m mlp.check_export $OUT
python -m mlp.report --out $MLP_DATA/RESULTS.md
mkdir -p $(dirname $DONE)
touch $DONE
echo "== $(date +%T) $SEED x $CORPUS done"
