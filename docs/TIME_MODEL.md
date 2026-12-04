# The time-sequence model (what the TA suggested)

**Question it answers:** for a term like "laser powder bed fusion", what did people call the same thing 20 years ago?

## How it works

1. **Split the corpus by time** into five periods: 1950–1989, 1990–1999, 2000–2009, 2010–2014, 2015–2026.
2. **Train one word2vec model per period** on titles and abstracts. Word2vec learns a vector for each word from the words around it, so words used in similar contexts end up close together. Before training, each seed term becomes one token. For example, "SLM" and "selective laser melting" both become `selective_laser_melting`.
3. **Align the periods.** Each model's vectors are rotated arbitrarily, so 2005 vectors can't be compared with 2020 vectors directly. We find the rotation that best maps words common to both periods (e.g. *grain*, *laser*, *alloy*) onto each other. This is *orthogonal Procrustes*, one SVD per pair of periods (Hamilton et al. 2016, the TA's first link). After alignment, every period lives in one shared space.
4. **Ask questions across time:**
   - **Neighbors per period:** which words sit closest to a term in each decade.
   - **Stability:** cosine similarity of a term with itself across periods. A low value means its meaning or usage changed.
   - **Temporal analogy** (Szymanski 2017, the TA's ACL link): take today's vector for "laser powder bed fusion" and find the closest word in the 2000–2009 space. If the answer is `selective_laser_melting`, the model rediscovered the renaming without being told.

## How we evaluate it

Each seed renaming (old → new) is a test case. `hit_rank` is the rank of the old name among the nearest words. The model output (`data/drift.json` → `model.analogy_eval`) reports hits@1, hits@10, hits@100 and the median rank. This number goes in the report.

Neighbors that are not in our seed list (`candidates`) are leads for new concept cards for Pawan and Brian to review.

## Training

There is nothing to tune by hand. It runs inside the pipeline:

```bash
python -m mlp.drift --workers 64      # trained models are cached in data/drift/
```

It takes a few minutes on one pool node, and there is no GPU or fine-tuning.

## Limits and upgrades

- Before 1990, the Rollett library has titles only. The 1950–1989 period is therefore small and noisy. Adding OpenAlex abstracts would fix this.
- **Possible upgrades:**
  - Dynamic embeddings that train all periods jointly (Bamler & Mandt 2017, the TA's second link). These are smoother when data is sparse.
  - Contextual embeddings (a BERT model per period), if time allows.
