"""Combine seeds + series + drift into the JSON files the website reads (docs/SCHEMA.md).

    python -m mlp.export [--out site/data]
"""
import argparse
import datetime as dt
import re
from pathlib import Path

from .seeds import load_seeds
from .util import DATA, DRIVE, SITE_DATA, read_json, write_json

RELATION_TYPES = {
    "renamed_to": "older name → newer name for the same concept",
    "translation_of": "same concept in another language → English name",
    "same_as": "synonyms used at the same time",
    "broader": "broader → narrower",
    "related": "linked but not the same",
    "depends_on": "concept → prerequisite concept",
}


def parse_taxonomy(path: Path) -> dict:
    tax, letter = {}, None
    for line in path.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^#\s+\*\*([A-R])\.\s+(.+?)\*\*", line)
        if m:
            letter = m.group(1)
            tax[letter] = m.group(2).strip()
            continue
        m = re.match(r"^>?\s*(\d+)\\?\.\s*\*\*(.+?)\*\*", line)
        if m and letter:
            tax[f"{letter}.{m.group(1)}"] = m.group(2).strip()
    return tax


def clean_text(obj):
    """Drop U+FFFD (undecodable bytes in OCR'd full text) from every string; the site host rejects it."""
    if isinstance(obj, str):
        return obj.replace("\ufffd", "")
    if isinstance(obj, list):
        return [clean_text(x) for x in obj]
    if isinstance(obj, dict):
        return {k: clean_text(v) for k, v in obj.items()}
    return obj


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(SITE_DATA))
    a = ap.parse_args(argv)
    out = Path(a.out)

    seeds = load_seeds()
    series = read_json(DATA / "series.json")
    drift = read_json(DATA / "drift.json") if (DATA / "drift.json").exists() else None
    stats = read_json(DATA / "docs_stats.json")
    drift_tok = {v["term_id"]: k for k, v in (drift or {}).get("terms", {}).items()}

    periods = []
    if drift:
        for p in drift["model"]["periods"]:
            label = drift["model"]["period_labels"][p]
            a_, b_ = re.split(r"[–-]", label)
            periods.append({"id": p, "label": label, "start": int(a_), "end": int(b_)})

    meta = {
        "generated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "mock": False,
        "sources": [stats.get("source") or {"id": "rollett", "name": "Rollett BibDesk library (CMU MSE)", "lang": "en",
                                            "text": "title and abstract",
                                            "n_docs": stats["n_docs"], "n_abstracts": stats["n_abstracts"]}],
        "docs_per_year": {l: v for l, v in stats["docs_per_year"].items() if l in ("en", "zh")},
        "abstracts_per_year": {l: v for l, v in stats["abstracts_per_year"].items() if l in ("en", "zh")},
        "periods": periods,
        "events": seeds["events"],
        "taxonomy": parse_taxonomy(DRIVE / "Metallurgy_Concept_Taxonomy.md"),
        "relation_types": RELATION_TYPES,
        "languages": {"en": "English", "zh": "Chinese"},
    }

    h1_by_concept = {}
    for r in series["h1"]:
        h1_by_concept.setdefault(r["concept_id"], []).append(r)
    terms_by_id = {t["id"]: t for t in seeds["terms"]}

    concepts = []
    for c in seeds["concepts"]:
        cs = series["concepts"][c["id"]]
        pairs = sorted(h1_by_concept.get(c["id"], []), key=lambda r: -(r["n_old"] + r["n_new"]))
        main_pair = pairs[0] if pairs else None
        concepts.append({
            "id": c["id"], "label": c["label"], "definition": c["definition"],
            "taxonomy": c["taxonomy"], "facets": c["facets"], "term_ids": c["term_ids"],
            "languages": sorted({terms_by_id[t]["lang"] for t in c["term_ids"]}),
            "first_year": cs["first_year"], "n_docs": cs["n_docs"],
            "events": sorted({e["year"] for e in seeds["events"] if c["id"] in e.get("concepts", [])}),
            "h1": ({"from": main_pair["from"], "to": main_pair["to"], "crossover_year": main_pair["crossover_year"],
                    "change_points": [main_pair["change_year"]] if main_pair["change_year"] else [],
                    "nearest_event": main_pair["nearest_event"], "gap_years": main_pair["gap_years"]}
                   if main_pair else None),
            "h1_all": pairs,
            "status": c["status"],
        })

    terms = []
    for t in seeds["terms"]:
        st = series["terms"][t["id"]]
        terms.append({**{k: v for k, v in t.items() if k not in ("needs_context", "context")},
                      "first_year": st["first_year"], "onset_year": st["onset_year"],
                      "last_year": st["last_year"], "peak_year": st["peak_year"], "n_docs": st["n_docs"],
                      "counts": st["counts"], "share": st.get("share", {}), "rate": st["rate"],
                      "examples": st["examples"], "drift_token": drift_tok.get(t["id"])})

    edges = []
    for e in seeds["edges"]:
        ev = series["edges"].get(e["id"], {})
        edges.append({**e, "evidence": ev.get("evidence", []), "cooc_docs": ev.get("cooc_docs", 0)})

    meta, concepts, terms, edges = (clean_text(x) for x in (meta, concepts, terms, edges))
    write_json(out / "meta.json", meta)
    write_json(out / "concepts.json", concepts)
    write_json(out / "terms.json", terms)
    write_json(out / "edges.json", edges)
    if drift:
        drift["analogies"].sort(key=lambda a: (a["hit_rank"] is None, a["hit_rank"] or 0))
    write_json(out / "drift.json", clean_text(drift or {"model": {}, "terms": {}, "analogies": []}))
    print(f"exported to {out}: {len(concepts)} concepts, {len(terms)} terms, {len(edges)} edges, "
          f"{len((drift or {}).get('terms', {}))} drift terms")


if __name__ == "__main__":
    main()
