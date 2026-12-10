# Tracing Materials Terminology Across Languages and Decades

11-811 Group MLP (Xiaochuan Li, Neemesh Yadav, Pawan Agrawal, Brian Shin).

A pipeline that finds metallurgy names (an expert list of 313 names for 143 concepts, plus an LLM-added list; see `docs/EXPANSION.md`) in metallurgy papers and counts them per year. It runs on three corpora: the Rollett lab library (52,126 records), the team corpus of 61,900 Elsevier and Springer Nature abstracts, and the full text of 36,087 Elsevier papers from that corpus. It then tests whether renamings happen soon after naming events, such as new standards or instruments. The results are shown in an interactive website whose start view is a 3D atlas of tags.

**How the 3D atlas is built: [`docs/ATLAS.md`](docs/ATLAS.md).**

| Path | What |
|---|---|
| `site/` | the website: static HTML, CSS and JS that read `site/data/<corpus>/*.json` (`site/data/corpora.json` lists the corpora); `site/assets/space.js` is the 3D atlas |
| `mlp/` | pipeline code |
| `mlp/seeds.yaml` | seed concepts, names, links and naming events (drafted by the team, MSE review in progress) |
| `mlp/seeds_llm.yaml` | renamings added by the LLM expansion, kept as a separate source (`docs/EXPANSION.md`); `docs/seeds_llm_review.csv` is the sheet for checking them |
| `docs/EXPANSION.md` | how the seed list is expanded with an LLM and checked against the corpora |
| `docs/COMPARE.md` | H1 and the time model side by side for the three corpora, with a chance baseline (`python -m mlp.compare`) |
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

### LLM-expanded seed list

`mlp.expand` proposes more renamings with an LLM served by vLLM (OpenAI-compatible API), counts them in the corpora and has the LLM judge each pair. Method and guards: [`docs/EXPANSION.md`](docs/EXPANSION.md).

```bash
python -m mlp.expand propose --llm http://localhost:8011/v1
python -m mlp.expand drift && python -m mlp.expand cluster && python -m mlp.expand count
python -m mlp.expand judge --llm http://localhost:8011/v1
python -m mlp.expand write        # -> mlp/seeds_llm.yaml, docs/seeds_llm_review.csv
MLP_SEEDSETS=expert,llm python -m mlp.match   # then series, drift, export as above
```

`python -m mlp.compare rollett=<data> abstracts=<data> fulltext=<data>` then writes `docs/COMPARE.md`: H1 per corpus and source against a chance baseline (event years drawn at random), only the switches that happen inside the corpus, switch years compared between corpora, and the time model's hit rates.

Without `MLP_SEEDSETS` the pipeline uses the expert list only. With `expert,llm`, every renaming and naming event carries its source (`provenance`), the H1 test compares expert renamings only with expert events, and the results and the website's Findings page split the numbers by source.

`scripts/run_expand.sh` and `scripts/run_seeds.sh` are the cluster jobs for these two steps. `scripts/run_corpora.sh` runs both team-corpus versions on our cluster. `scripts/run_pipeline.sh` and `scripts/setup_env.sh` are the cluster versions; their paths are specific to our cluster.
