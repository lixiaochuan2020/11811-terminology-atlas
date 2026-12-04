# Tracing Materials Terminology Across Languages and Decades

11-811 Group MLP (Xiaochuan Li, Neemesh Yadav, Pawan Agrawal, Brian Shin).

A pipeline that finds 110 metallurgy names (28 concepts) in 52,126 papers from the Rollett lab library and counts them per year. It then tests whether renamings happen soon after naming events, such as new standards or instruments. The results are shown in an interactive website whose start view is a 3D atlas of tags.

**How the 3D atlas is built: [`docs/ATLAS.md`](docs/ATLAS.md).**

| Path | What |
|---|---|
| `site/` | the website: static HTML, CSS and JS that read `site/data/*.json`; `site/assets/space.js` is the 3D atlas |
| `mlp/` | pipeline code |
| `mlp/seeds.yaml` | seed concepts, names, links and naming events (drafted by the team, MSE review in progress) |
| `docs/ATLAS.md` | how the 3D atlas works, and how to run it |
| `docs/SCHEMA.md` | fields of every node and link, and of the website data files |
| `docs/TIME_MODEL.md` | the time-sequence model (word2vec per period, aligned across periods) |
| `docs/RESULTS.md` | numbers from the last pipeline run |
| `drive/Metallurgy_Concept_Taxonomy.md` | the course taxonomy (codes shown on concept cards) |
| `PLAN.md` | project plan |
| `tests/` | unit tests for the matcher, the time series and the time model |

The other team Drive files are not in this repo. That includes the Rollett `.bib` library (51 MB), which the pipeline needs. To rerun the pipeline, download it from the team Drive to `drive/bibdesk-library-rollett.bib`.

## Website

```bash
python3 site/tools/wrap_static.py /tmp/atlas --link
python3 -m http.server -d /tmp/atlas 8000
# open http://localhost:8000/#space
```

## Pipeline

```bash
pip install -r requirements.txt
python -m pytest -q tests
python -m mlp.ingest_rollett      # .bib -> data/docs.jsonl
python -m mlp.match               # seed names -> data/mentions.jsonl
python -m mlp.series              # counts per year + renaming test -> data/series.json
python -m mlp.drift --workers 8   # time-sequence model -> data/drift.json
python -m mlp.export              # -> site/data/*.json
python -m mlp.check_export site/data
```

`data/` holds the pipeline outputs and is not in the repo. `scripts/run_pipeline.sh` and `scripts/setup_env.sh` are the cluster versions; their paths are specific to our cluster.
