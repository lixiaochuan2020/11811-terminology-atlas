#!/bin/bash
# Pool job: check that the expansion LLM loads on a pool node and answers a sample prompt.
# Tries DeepSeek-V4.1-Flash first, then Qwen3-32B. Writes $OUT/<model>.json per model and $1 (done file).
set -uo pipefail
P=/mnt/weka/home/xiaochuan.li/11811
S=/mnt/weka/shrd/ci/xiaochuan.li/11811
OUT=$S/runs/llm_smoke
DONE=${1:-$OUT/DONE}
mkdir -p "$OUT"
cd $P
source scripts/llm_server.sh
nvidia-smi -L

DS=$(ls -d /mnt/weka/shrd/ci/xiaochuan.li/prefetchable-store-cache/huggingface/hub/models--deepseek-ai--DeepSeek-V4.1-Flash/snapshots/* | head -1)
QW=$(ls -d /mnt/weka/shrd/ci/xiaochuan.li/computation-theory/hf_cache/hub/models--Qwen--Qwen3-32B/snapshots/* | head -1)

try_model() {  # try_model <tag> <dir> <vllm args...>
  local tag=$1 dir=$2; shift 2
  [ -e "$OUT/$tag.json" ] && { echo "skip $tag"; return 0; }
  LLM_LOG=$OUT/$tag.vllm.log
  local t0=$(date +%s)
  llm_start "$dir" 8011 --served-model-name "$tag" "$@"
  if llm_wait 8011 2700; then
    "$S/venv/bin/python" - "$OUT/$tag.json" "$(( $(date +%s) - t0 ))" <<'EOF'
import json, sys, time
from mlp.llm import LLM, parse_json
out, load_s = sys.argv[1], int(sys.argv[2])
llm = LLM("http://127.0.0.1:8011/v1")
q = ("List up to 6 concepts in welding and joining metallurgy whose usual English name in research papers changed "
     "between 1950 and 2026 (an older name replaced by a newer one). For each give the old name(s), the new name, "
     "acronyms, the approximate year the new name took over, and the event that drove it (a standard, review, "
     "instrument or company) with its year. Answer with a JSON array only.")
res = {"model": llm.model, "load_seconds": load_s}
for mode, extra in [("think", {"chat_template_kwargs": {"thinking": True, "reasoning_effort": "high"}}),
                    ("chat", {"chat_template_kwargs": {"thinking": False, "enable_thinking": False}})]:
    t0 = time.time()
    r = llm.chat([{"role": "user", "content": q}], temperature=0.6, max_tokens=12000, extra=extra)
    res[mode] = {"seconds": round(time.time() - t0, 1), "usage": r["usage"], "finish": r["finish"],
                 "parsed": parse_json(r["content"]), "content": r["content"], "reasoning_chars": len(r["reasoning"])}
    print(mode, res[mode]["seconds"], "s", r["usage"], flush=True)
json.dump(res, open(out, "w"), indent=1, ensure_ascii=False)
EOF
    local rc=$?
    llm_stop
    return $rc
  fi
  llm_stop
  echo "{\"model\": \"$tag\", \"failed\": true}" > "$OUT/$tag.failed.json"
  return 1
}

try_model dsv41flash "$DS" --tensor-parallel-size 8 --max-model-len 32768 --gpu-memory-utilization 0.88 \
  --reasoning-parser deepseek_v41 --trust-remote-code
try_model qwen3-32b "$QW" --tensor-parallel-size 8 --max-model-len 32768 --gpu-memory-utilization 0.88 \
  --reasoning-parser qwen3
ls "$OUT"/*.json && touch "$DONE"
