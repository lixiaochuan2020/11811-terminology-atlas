#!/bin/bash
# Pool job: build the LLM-expanded seed list (mlp/seeds_llm.yaml). Method: docs/EXPANSION.md.
#   LLM_MODEL=dsv41flash (default) | qwen3-32b
# Safe to rerun: each stage leaves $MLP_EXPAND/.ok_<stage>, and every LLM answer is cached in llm_cache.jsonl.
# Writes the done file only after the new seed list loads together with the expert list.
set -euo pipefail
P=/mnt/weka/home/xiaochuan.li/11811
S=/mnt/weka/shrd/ci/xiaochuan.li/11811
DONE=${1:-$S/runs/expand.DONE}
export MLP_EXPAND=${MLP_EXPAND:-$S/data/expand}
LLM_MODEL=${LLM_MODEL:-dsv41flash}
mkdir -p "$MLP_EXPAND"
cd $P
PY=$S/venv/bin/python
$PY -m pytest -q tests
source scripts/llm_server.sh

case $LLM_MODEL in
  dsv41flash)
    MODEL=$(ls -d /mnt/weka/shrd/ci/xiaochuan.li/prefetchable-store-cache/huggingface/hub/models--deepseek-ai--DeepSeek-V4.1-Flash/snapshots/* | head -1)
    ARGS=(--reasoning-parser deepseek_v41 --trust-remote-code) ;;
  qwen3-32b)
    MODEL=$(ls -d /mnt/weka/shrd/ci/xiaochuan.li/computation-theory/hf_cache/hub/models--Qwen--Qwen3-32B/snapshots/* | head -1)
    ARGS=(--reasoning-parser qwen3) ;;
esac

step() {  # step <name> <command...>
  local m=$MLP_EXPAND/.ok_$1; shift
  if [ -e "$m" ]; then echo "skip $(basename "$m")"; return; fi
  echo "== $(date +%T) $*"
  "$@"
  touch "$m"
}

server_up=0
need_llm() {
  [ $server_up = 1 ] && return
  LLM_LOG=$MLP_EXPAND/vllm.${POOL_ATTEMPT:-0}.log
  llm_start "$MODEL" 8011 --served-model-name "$LLM_MODEL" --tensor-parallel-size 8 --max-model-len 32768 \
    --gpu-memory-utilization 0.88 --max-num-seqs 128 "${ARGS[@]}"
  llm_wait 8011 2700
  server_up=1
}
trap llm_stop EXIT

[ -e $MLP_EXPAND/.ok_propose ] || need_llm
step propose $PY -m mlp.expand propose --workers 96
step drift $PY -m mlp.expand drift
step cluster $PY -m mlp.expand cluster
step count $PY -m mlp.expand count --workers 100
[ -e $MLP_EXPAND/.ok_judge ] || need_llm
step judge $PY -m mlp.expand judge --workers 96
llm_stop; server_up=0
$PY -m mlp.expand write
MLP_SEEDSETS=expert,llm $PY -m mlp.seeds
touch "$DONE"
