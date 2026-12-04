# 11-811 Group MLP: implementation plan (draft)

Project: *Tracing Materials Terminology Across Languages and Decades*.
Main output: concept cards (one per concept, every name with language, years and sources) and a time-ordered DAG. We also test three hypotheses:
- **H1:** terminology changes in waves.
- **H2:** non-English literature adopts English terms after a lag.
- **H3:** extraction works worse on old and non-English text.

Our part (Xiaochuan + Neemesh) is the pipeline.

Sources read: MLP Project Proposal, Project Proposal Feedback, Project Code Guidelines/Requirements, Brainstorming notes, Metallurgy_Concept_Taxonomy.

## 1. What the data looks like

Rollett BibDesk library (`drive/bibdesk-library-rollett.bib`):

| Decade | Entries | With abstract |
|---|---:|---:|
| 1950s | 781 | 2 |
| 1960s | 1,713 | 12 |
| 1970s | 3,094 | 56 |
| 1980s | 7,063 | 159 |
| 1990s | 11,916 | 5,842 |
| 2000s | 16,417 | 11,285 |
| 2010s | 8,564 | 7,293 |
| 2020s | 1,996 | 1,629 |
| **Total** | **52,215** | **26,345** |

- Every entry has a title. Abstracts barely exist before 1990.
- For time trends before 1990 we must rely on titles, plus outside abstracts.
- 12,638 entries have a DOI. 5,329 of those are Elsevier (`10.1016`), so Elsevier TDM XML could add full text.

## 2. Scope (homework size)

- **Languages:** English and **Chinese**. The TA suggested starting with one extra language, and Chinese is the language the group can read.
- **Subfields:** two areas with known renamings. Pawan and Brian make the final call.
  - **Additive manufacturing:** SLM → LPBF, EBM → PBF-EB. The ISO/ASTM 52900 standard (2015) is the H1 event.
  - **Phase transformation / heat treatment:** 马氏体 (martensite) and 淬火 (quenching), the H2 examples.
  - The OIM → EBSD rename is in the seed list either way.
- **Corpus target:** a few thousand English titles and abstracts for trends, plus a 200–300 paper core for extraction and evaluation, as in the proposal.

## 3. Data sources

| Source | What it gives | Used for | Status |
|---|---|---|---|
| Rollett bib | English titles for all entries, abstracts mostly from 1990 on | H1 time series, English corpus | have it |
| OpenAlex API (free) | abstracts, year, language tag | fill pre-1990 English gaps; Chinese-language metallurgy papers | to try |
| 金属学报 *Acta Metallurgica Sinica* (open access, 1956–, Chinese and English abstracts side by side) | Chinese/English abstract pairs | Chinese corpus, H2 term alignment | to check access |
| Elsevier TDM (XML full text) | full text for Elsevier DOIs | richer extraction | needs a CMU API key |
| PDF → Markdown (docling / marker, as the TA suggested) | text from PDFs | papers we only have as PDF | optional |

Downloads must follow the Lab 2 politeness rules: rate limits, caching, and a User-Agent.

## 4. Code layout

```
11811/
  drive/              files downloaded from Drive (inputs, read-only)
  PLAN.md
  mlp/
    ingest/           rollett.py, openalex.py, ams.py  ->  data/docs.jsonl
    seeds.py          seed concepts + known variants (from Pawan/Brian)
    extract.py        (a) dictionary/regex baseline, (b) LLM JSON extraction
    link.py           multilingual embeddings -> candidate pairs -> relation labels
    cards.py          concept cards (JSON) + DAG (graphml/json)
    analysis/         h1_waves.py, h2_lag.py, h3_quality.py
    eval/             export_for_annotation.py, score.py
    viz/              timeline / language view of cards (static HTML)
  data -> /mnt/weka/shrd/ci/xiaochuan.li/11811/data   (caches, outputs)
  .venv -> /mnt/weka/shrd/ci/xiaochuan.li/11811/venv
```

GPU steps run as jobs in the GPU pool: LLM extraction (an open model served with vLLM, such as Qwen, which handles both Chinese and English), embeddings, and docling. Each job saves results as it goes, so a preemption only loses the current item.

## 5. Data structures

**Document**
```
doc_id, source, lang, year, venue, doi, title, abstract, fulltext_path
```

**Extracted mention**
```
doc_id, lang, year, surface_term,
type (material | process | method | property | finding),
gloss_en, evidence_sentence, char_span, extractor
```

**Concept card**
```
concept_id, canonical_en, taxonomy_code (e.g. "K.84" from the taxonomy doc),
variants: [ {surface, lang, first_year, last_year, n_docs, example_doc_ids} ],
relations: [ {type, target_concept, evidence} ]
```

**Relation types.** The TA pointed out that a link is not the same as equivalence. The brainstorming notes also found that a plain "Yes" label is ambiguous.

- `same_as`: synonym in the same language and period
- `translation_of`: same concept in another language
- `renamed_to`: same concept with a newer name. These edges form the time-ordered DAG.
- `broader` / `narrower`
- `related`
- `unrelated`

The same labels are used in the annotation sheet.

## 6. Hypothesis tests

**H1: waves**
- Yearly share of each competing variant, normalized by the number of documents that year.
- Change-point detection (PELT, `ruptures`), then compare the change years with an event list from Pawan and Brian.
- The TA suggested diachronic embeddings: per-decade word2vec aligned with Procrustes (Hamilton et al. 2016) and temporal word analogies (ACL P17-2071). These find older names for today's terms.

**H2: adoption lag**
- For each concept, the first year it appears in English vs. in Chinese.
- Label each Chinese term as transliterated (音译), translated in meaning (意译), or an older native term.

**H3: extraction quality**
- Precision, recall and F1 of extraction, split by decade and language, on the annotated sample.

## 7. Evaluation

- **Extraction:** Pawan and Brian annotate 30–50 documents, stratified by language and period. Report P/R/F1 for the dictionary baseline vs. the LLM.
- **Linking:** label about 200 candidate pairs with the relation types above. Report pairwise P/R/F1 for each embedding model (bge-m3, multilingual-e5, LaBSE).
- **Cards:** spot-check a sample for correct years, traceable sources, and completeness.

## 8. Build order

1. Environment, Rollett ingest → `docs.jsonl`, seed list, dictionary matcher, first H1 plot (SLM vs LPBF over time). No GPU needed.
2. OpenAlex and Chinese source audit: papers per year, per language, per subfield. Fix languages and subfields with Pawan and Brian.
3. LLM extraction and embeddings on the GPU pool, then candidate linking.
4. Concept cards, DAG, and a simple timeline/language viewer.
5. Annotation export and scoring, then H2 and H3.
6. Figures and tables for the report.

## 9. Open questions for the team

- Does anyone have an Elsevier TDM API key?
- Final subfields, and the event list for H1 (Pawan, Brian).
- The Project Rubric is downloaded but not read yet. The code guidelines say to give it to Claude Code as well.
