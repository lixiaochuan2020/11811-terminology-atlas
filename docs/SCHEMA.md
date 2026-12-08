# Graph schema: what every node and edge holds

The graph has **two kinds of nodes**:

| Kind | One per | Example |
|---|---|---|
| **Concept** (the "card") | underlying idea | *laser powder bed fusion process* |
| **Term** | name, in one language | "selective laser melting" (en), "laser powder bed fusion" (en), 选区激光熔化 (zh) |

A concept groups its terms. Edges between terms record renaming and translation, and edges between concepts record hierarchy and dependency. The time-ordered DAG is drawn from the terms, placed by first year on the x-axis.

## Concept node

| Field | Type | Meaning |
|---|---|---|
| `id` | str | `c.<slug>`, e.g. `c.lpbf` |
| `label` | str | canonical English name |
| `definition` | str | one-sentence definition (from seeds / MSE teammates) |
| `taxonomy.primary` | str | code from Metallurgy_Concept_Taxonomy, e.g. `K.84` |
| `taxonomy.secondary` | [str] | up to 3 more codes |
| `facets` | {facet: [str]} | the 6 taxonomy facets: `material_class`, `process_stage`, `phenomenon`, `property_target`, `method_type`, `sector` |
| `term_ids` | [str] | its terms |
| `languages` | [str] | languages that have at least one term |
| `first_year` | int | earliest year any term appears in the corpus |
| `n_docs` | int | documents that mention any term |
| `events` | [int] | event years tied to this concept (e.g. 2015 for ISO/ASTM 52900) |
| `h1` | object | result of the wave test: `crossover_year`, `from`, `to`, `change_points` |
| `status` | str | `seed` (hand-listed) or `discovered` (added by the pipeline) |

## Term node

| Field | Type | Meaning |
|---|---|---|
| `id` | str | `t.<lang>.<slug>`, e.g. `t.en.selective_laser_melting` |
| `concept_id` | str | its concept |
| `surface` | str | the name as written |
| `variants` | [str] | other spellings that count as this term ("electron back-scatter diffraction") |
| `abbrevs` | [str] | acronyms ("SLM"). Matched case-sensitively, and only in documents that also contain a concept context word |
| `lang` | str | ISO 639-1: `en`, `zh`, … |
| `romanization` | str? | pinyin for Chinese |
| `gloss_en` | str? | literal English meaning (选区激光熔化 = "selected-area laser melting") |
| `term_type` | str | `material`, `process`, `method`, `property`, `phenomenon`, `microstructure`, `model` |
| `origin` | str | how the name was formed, for H2: `native`, `native_craft` (old craft word, 淬火), `transliteration` (sound, 马氏体), `calque` (meaning, 珠光体), `acronym`, `trade_name`, `standard` |
| `first_year`, `last_year`, `peak_year` | int | from the corpus |
| `n_docs` | int | documents that mention it |
| `counts` | {year: int} | documents per year that mention it |
| `share` | {year: float} | its share among the concept's same-language terms, on 3-year centred rolling counts; only years with ≥ 3 documents in the window (the H1 curve) |
| `rate` | {year: float} | mentions per 1,000 documents of that language and year |
| `examples` | [{doc_id, year, title, doi, snippet}] | evidence, up to 5 papers |
| `provenance` | str | `seed`, `dictionary`, `embedding`, `llm`, `manual` |
| `drift_token` | str? | token in the time-sequence model, e.g. `selective_laser_melting` |

## Edge

| Field | Type | Meaning |
|---|---|---|
| `id` | str | `e.<n>` |
| `source`, `target` | str | node ids (term → term or concept → concept) |
| `type` | str | see below |
| `year` | int? | when the change happened (renamings) |
| `confidence` | float | 0–1 |
| `provenance` | str | `seed`, `embedding`, `llm`, `manual` |
| `evidence` | [{doc_id, snippet}] | supporting text |
| `review` | str | annotation: `yes`, `maybe`, `no`, `unreviewed` |
| `note` | str? | free text, e.g. "regional naming: Risø vs APS" |

**Edge types.** A link is not always an equivalence; this list follows the TA feedback and the 11/2 brainstorming note.

| Type | Between | Direction | Example |
|---|---|---|---|
| `renamed_to` | terms | older → newer; must go forward in time (this is what makes the DAG acyclic) | selective laser melting → laser powder bed fusion |
| `translation_of` | terms | other language → English | 选区激光熔化 → selective laser melting |
| `same_as` | terms | undirected synonym in the same language and period | DMLS ↔ SLM |
| `broader` | either | broader → narrower | additive manufacturing → laser powder bed fusion |
| `related` | either | undirected, linked but not equal | selective laser sintering ~ selective laser melting |
| `depends_on` | concepts | method → prerequisite | EBSD → SEM |

## Document and mention (pipeline tables, not shown as nodes)

Document (`data/docs.jsonl`): `doc_id, source, lang, year, venue, doi, url, title, abstract, keywords, has_abstract`. Team-corpus documents add `publisher, topic`; full-text documents add `body` (article text) and `body_kind` (`xml` or `ocr`).

Mention (`data/mentions.jsonl`): `doc_id, term_id, matched, field (title|abstract|body), start, end, method, confidence`.

## Files the website reads (`site/data/<corpus>/`)

`site/data/corpora.json` lists the corpus folders: `{default, corpora: [{id, label, description, n_docs}]}`.

| File | Content |
|---|---|
| `meta.json` | corpus stats (docs per year per language, abstracts per year), periods, events, taxonomy names, relation types |
| `concepts.json` | list of concept nodes |
| `terms.json` | list of term nodes |
| `edges.json` | list of edges |
| `drift.json` | time-sequence model output: neighbors per period, 2-D trajectory, period-to-period similarity, temporal analogies |
