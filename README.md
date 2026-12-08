# Tracing Materials Terminology Across Languages and Decades

11-811 Group MLP (Xiaochuan Li, Neemesh Yadav, Pawan Agrawal, Brian Shin).

A pipeline that finds 110 metallurgy names (28 concepts) in metallurgy papers and counts them per year. It runs on three corpora: the Rollett lab library (52,126 records), the team corpus of 61,900 Elsevier and Springer Nature abstracts, and the full text of 36,087 Elsevier papers from that corpus. It then tests whether renamings happen soon after naming events, such as new standards or instruments. The results are shown in an interactive website whose start view is a 3D atlas of tags.

**How the 3D atlas is built: [`docs/ATLAS.md`](docs/ATLAS.md).**

| Path | What |
|---|---|
| `site/` | the website: static HTML, CSS and JS that read `site/data/<corpus>/*.json` (`site/data/corpora.json` lists the corpora); `site/assets/space.js` is the 3D atlas |
| `mlp/` | pipeline code |
| `mlp/seeds.yaml` | seed concepts, names, links and naming events (drafted by the team, MSE review in progress) |
| `docs/ATLAS.md` | how the 3D atlas works, and how to run it |
| `docs/SCHEMA.md` | fields of every node and link, and of the website data files |
| `docs/TIME_MODEL.md` | the time-sequence model (word2vec per period, aligned across periods) |
| `docs/RESULTS.md`, `docs/RESULTS_abstracts.md`, `docs/RESULTS_fulltext.md` | numbers from the last pipeline run on each corpus (Rollett, team abstracts, Elsevier full text) |
| `drive/Metallurgy_Concept_Taxonomy.md` | the course taxonomy (codes shown on concept cards) |
| `PLAN.md` | project plan |
| `tests/` | unit tests for the matcher, the time series and the time model |

The other team Drive files are not in this repo, including the corpora the pipeline reads:

| Corpus (site folder) | File in the team Drive | Text matched |
|---|---|---|
| `rollett` | `bibdesk-library-rollett.bib` (51 MB) → `drive/` | title, abstract |
| `abstracts` | `Corpuses/corpus.bib` (117 MB, 61,900 entries) | title, abstract |
| `fulltext` | `Corpuses/elsevier.zip` (1.26 GB, 36,087 gzipped Elsevier XML files) + `corpus.bib` | title, abstract, article body |

`Corpuses/corpus_report.md` and `Corpuses/fulltext_report.md` describe how the corpus was built.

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
python -m mlp.export --out site/data/rollett
python -m mlp.check_export site/data/rollett
python -m mlp.site_index          # -> site/data/corpora.json (the corpus picker)
```

`data/` holds the pipeline outputs and is not in the repo. For the team corpus, point `MLP_DATA` at a separate data folder per corpus and use `mlp.ingest_corpus` instead of `mlp.ingest_rollett`:

```bash
export MLP_DATA=data/corpora/fulltext
python -m mlp.ingest_corpus --bib corpus.bib --fulltext elsevier.zip --workers 32
python -m mlp.match --workers 32
python -m mlp.series
python -m mlp.drift --workers 32
python -m mlp.export --out site/data/fulltext
```

`scripts/run_corpora.sh` runs both team-corpus versions on our cluster. `scripts/run_pipeline.sh` and `scripts/setup_env.sh` are the cluster versions; their paths are specific to our cluster.
