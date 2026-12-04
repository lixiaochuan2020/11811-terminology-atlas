#!/bin/bash
# Full data pipeline (pool job): tests -> ingest -> match -> series -> drift model -> export -> check.
# Safe to rerun: every step writes atomically; drift reuses trained per-period models.
# Writes the done file only after the export passes validation.
set -euo pipefail
P=/mnt/weka/home/xiaochuan.li/11811
S=/mnt/weka/shrd/ci/xiaochuan.li/11811
DONE=${1:-$S/runs/pipeline.DONE}
source $S/venv/bin/activate
cd $P
python -m pytest -q tests
python -m mlp.ingest_rollett
python -m mlp.match
python -m mlp.series
python -m mlp.drift --workers 64
python -m mlp.export --out $S/data/site_export
python -m mlp.check_export $S/data/site_export
python -m mlp.report
touch "$DONE"
