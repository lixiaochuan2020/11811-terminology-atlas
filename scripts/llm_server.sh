# Source inside a pool job: start a vLLM OpenAI-compatible server on this node and wait for it.
#   source scripts/llm_server.sh
#   llm_start <model_dir> <port> [extra vllm serve args...]   # background, log in $LLM_LOG
#   llm_wait <port> <timeout_seconds>                          # returns 1 if the server died or timed out
#   llm_stop
# vLLM comes from a separate venv ($LLM_VENV; default: the kv-midtrain generation venv, vLLM 0.31,
# which supports DeepSeek-V4.1). Caches go to $S/cache so nothing lands in $HOME.
S=${S:-/mnt/weka/shrd/ci/xiaochuan.li/11811}
LLM_VENV=${LLM_VENV:-/mnt/weka/shrd/ci/xiaochuan.li/kv-midtrain/venv-gen}
export HF_HUB_OFFLINE=1 VLLM_WORKER_MULTIPROC_METHOD=spawn VLLM_NO_USAGE_STATS=1 DO_NOT_TRACK=1
# JIT kernels: ninja from the vLLM venv, nvcc from the node's CUDA (/usr/local/cuda, 13.1; the pip nvcc in the
# venv does not match its own headers). The FlashInfer all-reduce (built for multi-node NVLink) is switched off
# so vLLM uses its own single-node all-reduce.
[ -x /usr/local/cuda/bin/nvcc ] && export CUDA_HOME=/usr/local/cuda
export PATH=$LLM_VENV/bin:${CUDA_HOME:+$CUDA_HOME/bin:}$PATH
export VLLM_ALLREDUCE_USE_FLASHINFER=0
export XDG_CACHE_HOME=$S/cache/xdg VLLM_CACHE_ROOT=$S/cache/vllm TORCHINDUCTOR_CACHE_DIR=$S/cache/inductor
export TRITON_CACHE_DIR=$S/cache/triton/${POOL_JOB_ID//\//_}.${POOL_ATTEMPT:-0}  # fresh per attempt
export TMPDIR=$S/tmp/${POOL_JOB_ID//\//_}.${POOL_ATTEMPT:-0}
mkdir -p "$XDG_CACHE_HOME" "$VLLM_CACHE_ROOT" "$TORCHINDUCTOR_CACHE_DIR" "$TRITON_CACHE_DIR" "$TMPDIR"
LLM_PID=

llm_start() {
  local model=$1 port=$2; shift 2
  LLM_LOG=${LLM_LOG:-$TMPDIR/vllm.$port.log}
  # DeepSeek-V4.1-Flash takes about 10 min to load. Reading the shards into the page cache first did not
  # shorten it (586 s from cache vs 516 s cold), so the time goes into processing the weights.
  echo "== $(date +%T) starting vLLM: $model on port $port (log $LLM_LOG)"
  "$LLM_VENV/bin/vllm" serve "$model" --host 127.0.0.1 --port "$port" "$@" >"$LLM_LOG" 2>&1 &
  LLM_PID=$!
}

llm_wait() {
  local port=$1 limit=$2 t=0
  while [ $t -lt "$limit" ]; do
    if curl -sf "http://127.0.0.1:$port/v1/models" >/dev/null 2>&1; then
      echo "== $(date +%T) vLLM ready after ${t}s"; return 0
    fi
    if ! kill -0 "$LLM_PID" 2>/dev/null; then
      echo "== vLLM exited during startup; last log lines:"; tail -40 "$LLM_LOG"; return 1
    fi
    sleep 10; t=$((t + 10))
  done
  echo "== vLLM not ready after ${limit}s; last log lines:"; tail -40 "$LLM_LOG"; return 1
}

llm_stop() {
  [ -n "$LLM_PID" ] && kill "$LLM_PID" 2>/dev/null && wait "$LLM_PID" 2>/dev/null
  LLM_PID=
}
