"""Time-sequence model: diachronic word embeddings (Hamilton et al. 2016, as the TA suggested).

1. Build one English corpus per period from titles + abstracts. Every seed-term mention found by
   the matcher (long form or acronym) is replaced by one token, e.g. "SLM" and "selective laser
   melting" both become `selective_laser_melting`. Other frequent phrases are joined by gensim
   Phrases (`grain_boundary`, `melt_pool`).
2. Train a skip-gram word2vec model per period.
3. Rotate every period into the space of the next one with orthogonal Procrustes on shared
   anchor words (seed terms excluded), chaining back from the newest period. After this, a vector
   means the same thing in every period and can be compared across time.
4. Outputs (data/drift.json):
   * neighbors of each seed term in each period, and its stability (cosine between periods)
   * temporal analogies (Szymanski 2017): take the vector of a new name ("laser powder bed fusion"
     in 2015-2026) and look up its nearest words in an older period. If the old name
     ("selective laser melting") ranks high, the model rediscovered the renaming. `hit_rank` is
     that rank, an automatic check of the model against the seed renamings.
   * candidates: older phrases nearest to today's terms that are not in the seed list, as leads
     for new concept cards
   * a 2-D projection (PCA) per term for the trajectory plot

    python -m mlp.drift [--workers 64]
"""
import argparse
import multiprocessing as mp
import collections
import hashlib
import json
import pickle
import re

import numpy as np
from gensim.models import Word2Vec
from gensim.models.phrases import ENGLISH_CONNECTOR_WORDS, Phrases
from sklearn.decomposition import PCA

from .match import Matcher
from .seeds import load_seeds
from .util import DATA, norm_dashes, read_json, read_jsonl, slug, write_json

PERIODS = [
    ("p1", "1950–1989", 1950, 1989),
    ("p2", "1990–1999", 1990, 1999),
    ("p3", "2000–2009", 2000, 2009),
    ("p4", "2010–2014", 2010, 2014),
    ("p5", "2015–2026", 2015, 2026),
]
OUTDIR = DATA / "drift"
DIM = 100
STOP = set("""a an the of and or in on at to for with by from as is are was were be been being this that these
those it its which who whom whose than then into onto over under between during after before about above below
not no nor but if so such can could may might will would shall should do does did done has have had having
we our us they their them he she his her i you your also both each either neither all any some more most
other same very via per using used use based show shows shown results result study studies paper new two one three
however thus therefore here there where when while what how""".split())
TOKEN_RE = re.compile(r"[a-z_][a-z0-9_\-]*[a-z0-9_]|[a-z]")
SENT_RE = re.compile(r"(?<=[.!?;])\s+")


def period_of(year):
    for pid, _, a, b in PERIODS:
        if year and a <= year <= b:
            return pid
    return None


def term_token(term: dict) -> str:
    return slug(term["surface"])


def internal_token(term: dict) -> str:
    """Hyphenated form used inside the corpus so gensim Phrases (which joins with '_') can't hide it."""
    return term_token(term).replace("_", "-")


def unphrase(sent, seed_internal):
    """Undo any phrase that swallowed a seed token, map seed tokens to their public name, and drop
    immediate repeats ("selective laser melting (SLM)" -> one token)."""
    out = []
    for w in sent:
        parts = w.split("_") if "_" in w and any(x in seed_internal for x in w.split("_")) else [w]
        for x in parts:
            x = x.replace("-", "_") if x in seed_internal else x
            if not out or out[-1] != x:
                out.append(x)
    return out


def doc_sentences(doc: dict, matcher: Matcher, terms: dict):
    """Title + abstract (+ full-text body) -> list of token lists, seed-term mentions merged into one token."""
    spans = collections.defaultdict(list)
    for m in matcher.match_doc(doc):
        t = terms[m["term_id"]]
        if t["lang"] == "en":
            spans[m["field"]].append((m["start"], m["end"], internal_token(t)))
    sents = []
    for field in ("title", "abstract", "body"):
        text = norm_dashes(doc.get(field) or "")
        if not text:
            continue
        # replace from the end so earlier offsets stay valid; skip overlapping spans
        last = len(text) + 1
        for s, e, tok in sorted(spans[field], key=lambda x: -x[0]):
            if e <= last:
                text = f"{text[:s]} {tok} {text[e:]}"
                last = s
        for sent in SENT_RE.split(text.lower()):
            toks = [w for w in TOKEN_RE.findall(sent) if not w.replace("-", "").isdigit()]
            if len(toks) >= 3:
                sents.append(toks)
    return sents


_W = None


def _init_worker():
    global _W
    seeds = load_seeds()
    _W = (Matcher(seeds), {t["id"]: t for t in seeds["terms"]})


def _doc_job(d):
    return period_of(d["year"]), doc_sentences(d, *_W)


def _en_docs():
    for d in read_jsonl(DATA / "docs.jsonl"):
        if d["lang"] == "en" and period_of(d["year"]):
            yield d


def build_corpora(seeds: dict, workers: int = 1):
    corp = collections.defaultdict(list)
    if workers > 1:
        with mp.Pool(workers, initializer=_init_worker) as pool:
            for pid, sents in pool.imap(_doc_job, _en_docs(), chunksize=16):
                corp[pid].extend(sents)
    else:
        _init_worker()
        for pid, sents in map(_doc_job, _en_docs()):
            corp[pid].extend(sents)
    return corp


def save_model(model: Word2Vec, path) -> None:
    """Write a checkpoint atomically: to <path>.tmp, then rename. gensim puts arrays above `sep_limit` into
    side files named after the file it writes (<path>.tmp.wv.vectors.npy), which the rename would leave
    behind, so every array is kept inside the one file."""
    tmp = path.with_name(path.name + ".tmp")
    model.save(str(tmp), sep_limit=2 ** 62)
    tmp.rename(path)


def load_model(path):
    """-> the checkpoint, or None if there is none or it cannot be read (the period is then trained again)."""
    if not path.exists():
        return None
    try:
        return Word2Vec.load(str(path))
    except (OSError, EOFError, ValueError, pickle.UnpicklingError) as e:  # missing side file, truncated file
        print(f"  checkpoint {path.name} cannot be read ({e}); training again", flush=True)
        return None


def unit(m: np.ndarray) -> np.ndarray:
    return m / np.maximum(np.linalg.norm(m, axis=1, keepdims=True), 1e-9)


def procrustes(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    u, _, vt = np.linalg.svd(a.T @ b)
    return u @ vt


def nearest(vec, mat, words, freq, k, min_freq, exclude=()):
    sims = mat @ (vec / max(np.linalg.norm(vec), 1e-9))
    out = []
    for i in np.argsort(-sims):
        w = words[i]
        if w in exclude or w in STOP or len(w) < 3 or freq[w] < min_freq:
            continue
        out.append((w, round(float(sims[i]), 4)))
        if len(out) >= k:
            break
    return out


def rank_of(vec, mat, words, target):
    if target not in words:
        return None
    sims = mat @ (vec / max(np.linalg.norm(vec), 1e-9))
    return int((sims > sims[words.index(target)]).sum()) + 1


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument("--out", default=str(DATA / "drift.json"))
    a = ap.parse_args(argv)
    OUTDIR.mkdir(parents=True, exist_ok=True)

    seeds = load_seeds()
    en_terms = [t for t in seeds["terms"] if t["lang"] == "en"]
    tok2term = {term_token(t): t for t in en_terms}
    seed_toks = set(tok2term)
    seed_internal = {internal_token(t) for t in en_terms}

    print("building corpora…", flush=True)
    corp = build_corpora(seeds, a.workers)
    all_sents = [s for pid, _, _, _ in PERIODS for s in corp[pid]]
    phr = Phrases(all_sents, min_count=15, threshold=0.5, scoring="npmi", connector_words=ENGLISH_CONNECTOR_WORDS).freeze()

    kv, freqs, ntok = {}, {}, {}
    for pid, label, _, _ in PERIODS:
        sents = [unphrase(phr[s], seed_internal) for s in corp[pid]]
        n = sum(len(s) for s in sents)
        ntok[pid] = n
        mc = 5 if n > 1_000_000 else 3
        epochs = 10 if n > 3_000_000 else 25
        sig = hashlib.md5(f"{n}-{len(sents)}-{mc}-{epochs}-{DIM}".encode()).hexdigest()[:10]
        path = OUTDIR / f"w2v_{pid}_{sig}.model"
        model = load_model(path)  # checkpoint from an earlier (preempted) run
        if model is None:
            print(f"training {pid} ({label}): {n:,} tokens, {len(sents):,} sentences", flush=True)
            model = Word2Vec(sents, vector_size=DIM, window=5, min_count=mc, sg=1, negative=10,
                             epochs=epochs, workers=a.workers, seed=42)
            save_model(model, path)
        kv[pid] = model.wv
        freqs[pid] = collections.Counter({w: model.wv.get_vecattr(w, "count") for w in model.wv.index_to_key})
        print(f"  {pid}: vocab {len(model.wv):,}", flush=True)

    # align: newest period is the reference, chain backwards
    pids = [p[0] for p in PERIODS]
    words = {p: list(kv[p].index_to_key) for p in pids}
    aligned = {pids[-1]: unit(kv[pids[-1]].vectors.copy())}
    anchors_used = {}
    for i in range(len(pids) - 2, -1, -1):
        p, q = pids[i], pids[i + 1]
        idx_q = {w: j for j, w in enumerate(words[q])}
        shared = [w for w in words[p] if w in idx_q and w not in seed_toks
                  and freqs[p][w] >= 10 and freqs[q][w] >= 10 and w not in STOP]
        shared = sorted(shared, key=lambda w: -min(freqs[p][w], freqs[q][w]))[:8000]
        anchors_used[f"{p}->{q}"] = len(shared)
        A = unit(kv[p][shared])
        B = aligned[q][[idx_q[w] for w in shared]]
        aligned[p] = unit(kv[p].vectors) @ procrustes(A, B)
    index = {p: {w: j for j, w in enumerate(words[p])} for p in pids}

    def vec(p, w):
        return aligned[p][index[p][w]] if w in index[p] else None

    def present(p, w):
        mc = 5 if ntok[p] > 1_000_000 else 3
        return w in index[p] and freqs[p][w] >= mc

    out_terms = {}
    for tok, t in tok2term.items():
        by = {}
        for p in pids:
            if not present(p, tok):
                continue
            nb = nearest(vec(p, tok), aligned[p], words[p], freqs[p], 10, 5, exclude={tok})
            by[p] = {"freq": int(freqs[p][tok]), "neighbors": nb}
        if not by:
            continue
        ps = list(by)
        stab = [{"from": x, "to": y, "cos": round(float(vec(x, tok) @ vec(y, tok)), 4)} for x, y in zip(ps, ps[1:])]
        # 2-D projection: the term in each period + its top-5 neighbors there
        pts, labels = [], []
        for p in ps:
            pts.append(vec(p, tok)); labels.append((p, tok, True))
            for w, _ in by[p]["neighbors"][:5]:
                pts.append(vec(p, w)); labels.append((p, w, False))
        xy = PCA(n_components=2, random_state=0).fit_transform(np.array(pts)) if len(pts) >= 3 else np.zeros((len(pts), 2))
        xy = xy / max(np.abs(xy).max(), 1e-9)
        for (p, w, is_term), (x, y) in zip(labels, xy):
            if is_term:
                by[p]["xy"] = [round(float(x), 3), round(float(y), 3)]
                by[p].setdefault("neighbors_xy", [])
            else:
                by[p].setdefault("neighbors_xy", []).append([w, round(float(x), 3), round(float(y), 3)])
        out_terms[tok] = {"label": t["surface"], "concept_id": t["concept_id"], "term_id": t["id"],
                          "by_period": by, "stability": stab}

    # temporal analogies on the seed renamings (both directions)
    terms_by_id = {t["id"]: t for t in seeds["terms"]}
    analogies, hits = [], []
    hits_by = collections.defaultdict(list)
    for e in seeds["edges"]:
        if e["type"] not in ("renamed_to", "same_as"):
            continue
        s, t = terms_by_id.get(e["source"]), terms_by_id.get(e["target"])
        if not s or not t or s["lang"] != "en" or t["lang"] != "en":
            continue
        old, new = term_token(s), term_token(t)
        for query, expect, newest_first in ((new, old, True), (old, new, False)):
            have = [p for p in pids if present(p, query)]
            if not have:
                continue
            src = have[-1] if newest_first else have[0]
            for p in pids:
                if p == src or (newest_first and p > src) or (not newest_first and p < src):
                    continue
                v = vec(src, query)
                res = nearest(v, aligned[p], words[p], freqs[p], 10, 5, exclude={query})
                r = rank_of(v, aligned[p], words[p], expect) if present(p, expect) else None
                analogies.append({"query": query, "from_period": src, "to_period": p, "edge_type": e["type"],
                                  "provenance": e["provenance"], "expected": expect, "hit_rank": r, "results": res})
                if r is not None:
                    hits.append(r)
                    hits_by[e["provenance"]].append(r)

    # candidate older names for today's terms (not in the seed list)
    candidates = []
    for tok in out_terms:
        if not present(pids[-1], tok):
            continue
        v = vec(pids[-1], tok)
        for p in pids[:-1]:
            for w, sim in nearest(v, aligned[p], words[p], freqs[p], 25, 5, exclude=seed_toks):
                if "_" in w and sim >= 0.45:
                    candidates.append({"query": tok, "period": p, "word": w, "cos": sim})

    def summary(hs):
        return {"n": len(hs), "hits_at_1": sum(r <= 1 for r in hs), "hits_at_10": sum(r <= 10 for r in hs),
                "hits_at_100": sum(r <= 100 for r in hs), "median_rank": float(np.median(hs)) if hs else None}

    meta = {
        "method": "skip-gram word2vec per period + orthogonal Procrustes alignment (Hamilton et al. 2016)",
        "periods": pids,
        "period_labels": {p: l for p, l, _, _ in PERIODS},
        "dim": DIM,
        "tokens": ntok,
        "vocab": {p: len(words[p]) for p in pids},
        "anchors": anchors_used,
        "analogy_eval": summary(hits),
        "analogy_eval_by_provenance": {p: summary(h) for p, h in sorted(hits_by.items())},
        "seed_sets": seeds.get("sets", ["expert"]),
    }
    write_json(a.out, {"model": meta, "terms": out_terms, "analogies": analogies, "candidates": candidates})
    print(json.dumps(meta, indent=1))
    print(f"terms with drift: {len(out_terms)}; analogies: {len(analogies)}; candidates: {len(candidates)}")


if __name__ == "__main__":
    main()
