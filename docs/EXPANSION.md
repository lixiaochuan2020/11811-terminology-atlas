# LLM-expanded seed list

The hand-written seed list (`mlp/seeds.yaml`) had 28 concepts and about 16 renamings that could be tested per corpus. Brian extended it to 143 English-only concepts on 2026-12-08 (the earlier version, with Chinese names, is `mlp/seeds.yaml.old`). The expansion step adds more renamings from two sources. An LLM checks each one, and only names that occur in our corpora are kept. The result is `mlp/seeds_llm.yaml`, a separate list: every result can be reported for the expert list, the LLM list, or both. This follows the rubric's fallback for the term pool: "expand the pool with LLM-generated candidates … and report these as a separate source".

Code: `mlp/expand.py`. Pool job: `scripts/run_expand.sh`. Then `scripts/run_seeds.sh` reruns matching, H1 and the time model on all three corpora with both lists.

## Steps

| Step | What it does | Output (in `data/expand/`) |
|---|---|---|
| propose | For each of the 175 subtopics of the metallurgy taxonomy (`drive/Metallurgy_Concept_Taxonomy.md`), ask the LLM 3 times (temperature 0.8) for concepts whose usual English name changed. Each answer gives the old and new names with acronyms, the year the new name took over, the event behind it, and context words. The prompt lists the expert names so they are not repeated. | `proposals.json` |
| drift | Take the time model's candidate older names for seed terms (words near a seed term's vector in an older period, cosine ≥ 0.45) from all three corpora. These candidates come from the data, not from the LLM's memory. | `drift_candidates.json` |
| cluster | Merge identical (old, new) pairs across subtopics and samples. Votes = how many answers proposed the pair. | `candidates.json` |
| count | Find every candidate name in the three corpora (same matcher as the pipeline; an acronym counts only when its own long form is in the same document). Keep example sentences, above all sentences that contain both names of a pair. | `counts.json` |
| judge | For each pair whose two names each occur in at least 3 documents of one corpus, ask the LLM a second time (the time model's pairs, mostly unrelated neighbours, are first screened without reasoning, and only those the screen calls a renaming get the full check): same concept or not, which name is older, which names are too generic, which acronyms are ambiguous, and whether each claimed event is real and correctly dated. | `verdicts.json` |
| write | Keep pairs the judge calls `renamed_to` or `same_as` with confidence ≥ 4 and no name flagged as too generic. Pairs that share a name form one concept; a concept that shares a name with an expert concept is added to it (`extends:`). Events are kept only if the judge confirmed them. | `mlp/seeds_llm.yaml`, `docs/seeds_llm_review.csv`, `expand_stats.json` |

## Runs

| Run | Expert list | What was redone | Kept pairs | New concepts | Expert concepts extended | New names | LLM events |
|---|---|---|---|---|---|---|---|
| v2 (2026-12-10) | 28 concepts | all steps | 574 | 463 | 17 | 1,005 | 379 |
| v3 (2026-12-10) | 143 concepts | `write` only | 574 | 393 | 58 | 896 | 338 |

The two runs share the proposals, the time-model candidates, the counts and the judge's verdicts: 1,652 LLM pairs (1,065 in the corpora, 561 kept) and 3,052 time-model pairs (2,670 in the corpora, 13 kept). The propose prompt listed only the 28-concept list's names, and the time-model candidates came from models trained with that list. In v3, 45 kept pairs are dropped from the LLM list because the expert list already links the two names (for example micro-arc oxidation → plasma electrolytic oxidation), and LLM pairs that share a name with one of Brian's concepts are added to it. The v2 outputs are kept in `data/expand/v2/`.

## Guards against circular results

- **The judge never sees years or counts over time.** It sees example sentences with their years removed. It cannot fit a pair to the switch year that H1 measures afterwards.
- **Expert pairs are compared only with expert events.** An LLM event tied to an expert concept does not change the expert results (`mlp/series.py`).
- **The LLM's own estimate of the switch year is stored separately** (`year` on the relation, `llm_year` in the review sheet). It can serve as the "LLM-inferred ordering" baseline from the rubric.
- **Events that only restate the renaming are dropped.** About a quarter of the judge-confirmed events had labels like "MIC terminology adoption" or "HiPIMS term popularized". Such an event coincides with the switch by construction. An event is kept only if its label does not describe the name change itself, or names a specific source: a document number (ASTM G15, AWS A3.0, ISO/ASTM 52900), "et al.", a conference, handbook, patent or book (`specific_event` in `mlp/expand.py`). In the first run this dropped 108 of 487 events.
- **The LLM can know the literature.** Its event years and its estimates come from what it learned, which includes papers like ours. The expert seed list has the same issue, since it was also written from knowledge of the field.

## Model

DeepSeek-V4.1-Flash, served with vLLM 0.31 on one 8×H200 pool node, with reasoning effort "low" (at "high" a single smoke-test prompt used all 12,000 tokens on reasoning). An answer cut off by the token limit or not in the requested JSON is asked again without reasoning; `proposals.json` and `verdicts.json` record how many. The answers are cached, so rerunning the job only asks what is missing. Qwen3-32B is the fallback (`LLM_MODEL=qwen3-32b`).

## Review

`docs/seeds_llm_review.csv` has one row per judged pair:
- the names, and whether the pair was kept and why;
- the judge's verdict and reason;
- the votes;
- document counts per corpus;
- one example sentence with its year.

`docs/seeds_llm_spotcheck.csv` is a fixed random sample of 50 kept pairs (seed 0), with the older and newer name in the judge's order and empty columns for the reviewer: same concept, direction, events, note. This is the rubric's spot check.

Pawan and Brian should check the kept rows and the events. Fix wrong entries in `seeds.yaml`, or drop them by rerunning `write` after editing `verdicts.json`. Do not edit `seeds_llm.yaml` by hand.
