"""Per-term time series, the H1 wave test, and co-mention evidence for edges -> data/series.json

For every term: documents per year (`counts`), share among the concept's terms in the same
language (`share`), mentions per 1,000 documents (`rate`), first/onset/peak/last year, examples.

H1 test, for every `renamed_to` edge between two English terms (old -> new):
  * share_new(y) = new / (old + new) on 3-year rolling document counts
  * crossover_year: first year the new name holds > 50% and keeps it in >= 75% of later years
  * change_year: single best change point in share_new (ruptures, binary segmentation, L2 cost)
  * nearest event and the gap (change_year - event_year)

    python -m mlp.series
"""
import argparse
import collections
import html

import numpy as np
import ruptures as rpt

from .seeds import load_seeds
from .util import DATA, read_json, read_jsonl, write_json

MAX_YEAR = 2026


def snippet(text: str, s: int, e: int, width: int = 110) -> str:
    a, b = max(0, s - width), min(len(text), e + width)
    pre = ("…" if a > 0 else "") + html.escape(text[a:s])
    post = html.escape(text[e:b]) + ("…" if b < len(text) else "")
    return f"{pre}<mark>{html.escape(text[s:e])}</mark>{post}"


def rolling(arr: np.ndarray, k: int = 3) -> np.ndarray:
    return np.convolve(arr, np.ones(k), mode="same")


def h1_pair(old_counts: dict, new_counts: dict, events: list, concept_id: str, provenance: str = "seed"):
    years = sorted(set(old_counts) | set(new_counts))
    if not years:
        return None
    y0 = min(years)
    ys = np.arange(y0, MAX_YEAR + 1)
    old = rolling(np.array([old_counts.get(y, 0) for y in ys], float))
    new = rolling(np.array([new_counts.get(y, 0) for y in ys], float))
    tot = old + new
    valid = tot >= 3
    if valid.sum() < 4:
        return None
    vy = ys[valid]
    share = new[valid] / tot[valid]
    crossover = None
    for i in range(len(vy)):
        if share[i] > 0.5 and (share[i:] > 0.5).mean() >= 0.75:
            crossover = int(vy[i])
            break
    change = None
    if len(share) >= 6:
        try:
            bk = rpt.Binseg(model="l2", min_size=2).fit(share.reshape(-1, 1)).predict(n_bkps=1)
            if bk and bk[0] < len(vy):
                change = int(vy[bk[0]])
        except Exception:
            change = None
    # only events tied to this concept; an expert pair is compared with expert events only
    rel = [e for e in events if concept_id in e.get("concepts", [])
           and (provenance == "llm" or e.get("provenance", "seed") == "seed")]
    ref = change or crossover
    nearest = min(rel, key=lambda e: abs(e["year"] - ref)) if (ref and rel) else None
    return {
        "crossover_year": crossover,
        "change_year": change,
        "nearest_event": {"year": nearest["year"], "label": nearest["label"]} if nearest else None,
        "gap_years": (ref - nearest["year"]) if nearest else None,
        "share_new": {str(int(y)): round(float(s), 4) for y, s in zip(vy, share)},
        "n_old": int(sum(old_counts.values())),
        "n_new": int(sum(new_counts.values())),
        "testable": bool(sum(old_counts.values()) >= 10 and sum(new_counts.values()) >= 10),
    }


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--docs", default=str(DATA / "docs.jsonl"))
    ap.add_argument("--mentions", default=str(DATA / "mentions.jsonl"))
    ap.add_argument("--out", default=str(DATA / "series.json"))
    a = ap.parse_args(argv)

    seeds = load_seeds()
    terms = {t["id"]: t for t in seeds["terms"]}
    docs = {d["doc_id"]: d for d in read_jsonl(a.docs)}
    stats = read_json(DATA / "docs_stats.json")
    docs_per_year = {l: {int(y): c for y, c in v.items()} for l, v in stats["docs_per_year"].items()}

    term_docs = collections.defaultdict(dict)  # tid -> doc_id -> first mention
    for m in read_jsonl(a.mentions):
        d = term_docs[m["term_id"]]
        if m["doc_id"] not in d or (d[m["doc_id"]]["field"] == "title" and m["field"] == "abstract"):
            d[m["doc_id"]] = m  # prefer an abstract mention for the snippet

    out_terms = {}
    for tid, t in terms.items():
        dm = term_docs.get(tid, {})
        counts, title_counts = collections.Counter(), collections.Counter()
        for did, m in dm.items():
            y = docs[did]["year"]
            if y and y <= MAX_YEAR:
                counts[y] += 1
                if m["field"] == "title":
                    title_counts[y] += 1
        ys = sorted(counts)
        cum, onset = 0, None
        for y in ys:
            cum += counts[y]
            if cum >= 3:
                onset = y
                break
        dated = sorted((docs[d]["year"], d) for d in dm if docs[d]["year"])
        picks = []
        if dated:
            idx = sorted({0, len(dated) - 1, *np.linspace(0, len(dated) - 1, 5).astype(int).tolist()})
            for i in idx[:5]:
                y, did = dated[i]
                m, doc = dm[did], docs[did]
                text = doc[m["field"]]
                picks.append({"doc_id": did, "year": y, "title": doc["title"], "venue": doc["venue"],
                              "doi": doc["doi"], "url": doc["url"], "snippet": snippet(text, m["start"], m["end"])})
        lang_years = docs_per_year.get(t["lang"], {})
        out_terms[tid] = {
            "n_docs": len(dm),
            "counts": {str(y): counts[y] for y in ys},
            "title_counts": {str(y): title_counts[y] for y in sorted(title_counts)},
            "rate": {str(y): round(1000 * counts[y] / lang_years[y], 3) for y in ys if lang_years.get(y)},
            "first_year": ys[0] if ys else None,
            "onset_year": onset,
            "last_year": ys[-1] if ys else None,
            "peak_year": max(ys, key=lambda y: counts[y]) if ys else None,
            "examples": picks,
        }

    # share among the concept's terms of the same language
    out_concepts = {}
    for c in seeds["concepts"]:
        by_lang = collections.defaultdict(list)
        for tid in c["term_ids"]:
            by_lang[terms[tid]["lang"]].append(tid)
        for lang, tids in by_lang.items():
            # 3-year centred rolling counts, so a single paper does not make a 100% spike
            roll = {}
            for tid in tids:
                cnt = {int(y): n for y, n in out_terms[tid]["counts"].items()}
                roll[tid] = {y: sum(cnt.get(y + k, 0) for k in (-1, 0, 1)) for y in range(1900, MAX_YEAR + 1)}
            tot = {y: sum(roll[tid][y] for tid in tids) for y in range(1900, MAX_YEAR + 1)}
            for tid in tids:
                out_terms[tid]["share"] = {str(y): round(roll[tid][y] / tot[y], 4) for y in sorted(tot) if tot[y] >= 3}
        all_docs = set()
        for tid in c["term_ids"]:
            all_docs |= set(term_docs.get(tid, {}))
        years = [docs[d]["year"] for d in all_docs if docs[d]["year"]]
        out_concepts[c["id"]] = {"n_docs": len(all_docs), "first_year": min(years) if years else None}

    # H1 on renamed_to edges between English terms
    h1 = []
    for e in seeds["edges"]:
        if e["type"] != "renamed_to":
            continue
        s, t = terms.get(e["source"]), terms.get(e["target"])
        if not s or not t or s["lang"] != "en" or t["lang"] != "en":
            continue
        oc = {int(y): n for y, n in out_terms[s["id"]]["counts"].items()}
        nc = {int(y): n for y, n in out_terms[t["id"]]["counts"].items()}
        r = h1_pair(oc, nc, seeds["events"], s["concept_id"], e["provenance"])
        if r:
            h1.append({"edge_id": e["id"], "concept_id": s["concept_id"], "from": s["id"], "to": t["id"],
                       "seed_year": e["year"], "provenance": e["provenance"], **r})

    # co-mention evidence for term-term edges
    edge_ev = {}
    for e in seeds["edges"]:
        if e["source"] not in terms or e["target"] not in terms:
            continue
        a_docs, b_docs = term_docs.get(e["source"], {}), term_docs.get(e["target"], {})
        both = sorted(set(a_docs) & set(b_docs), key=lambda d: docs[d]["year"] or 0)
        ev = []
        for did in both[:2]:
            m, doc = a_docs[did], docs[did]
            ev.append({"doc_id": did, "year": doc["year"], "title": doc["title"],
                       "snippet": snippet(doc[m["field"]], m["start"], m["end"])})
        edge_ev[e["id"]] = {"cooc_docs": len(both), "evidence": ev}

    write_json(a.out, {"terms": out_terms, "concepts": out_concepts, "h1": h1, "edges": edge_ev})
    print(f"wrote {a.out}: {len(out_terms)} terms, {len(h1)} H1 pairs")
    for r in h1:
        print(f"  {r['from']} -> {r['to']}: crossover={r['crossover_year']} change={r['change_year']} "
              f"event={r['nearest_event']} gap={r['gap_years']} (n_old={r['n_old']}, n_new={r['n_new']})")


if __name__ == "__main__":
    main()
