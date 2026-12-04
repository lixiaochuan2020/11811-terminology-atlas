#!/bin/bash
# Build the project venv. Safe to rerun; writes DONE only after imports are verified.
set -euo pipefail
S=/mnt/weka/shrd/ci/xiaochuan.li/11811
export UV_CACHE_DIR=/mnt/weka/shrd/ci/xiaochuan.li/cache/uv
export UV_PYTHON_INSTALL_DIR=/mnt/weka/shrd/ci/xiaochuan.li/cache/uv-python
UV=/mnt/weka/shrd/ci/xiaochuanl/bin/uv
[ -x $S/venv/bin/python ] || $UV venv --python 3.11 $S/venv
$UV pip install --python $S/venv/bin/python -r /mnt/weka/home/xiaochuan.li/11811/requirements.txt
$S/venv/bin/python -c "import gensim, numpy, scipy, pandas, sklearn, pylatexenc, ruptures, yaml, jieba; print('imports ok', gensim.__version__, numpy.__version__)"
touch $S/runs/setup_env.DONE
