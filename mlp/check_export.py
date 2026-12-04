"""Validate the exported site JSON: every reference resolves and the shapes match docs/SCHEMA.md.
Exits non-zero on any problem.

    python -m mlp.check_export site/data
"""
import sys
from pathlib import Path

from .util import read_json


def check(d: Path) -> list:
    errs = []
    meta = read_json(d / "meta.json")
    concepts = read_json(d / "concepts.json")
    terms = read_json(d / "terms.json")
    edges = read_json(d / "edges.json")
    drift = read_json(d / "drift.json")
    cids = {c["id"] for c in concepts}
    tids = {t["id"] for t in terms}
    for k in ("docs_per_year", "abstracts_per_year", "events", "taxonomy", "relation_types", "periods"):
        if k not in meta:
            errs.append(f"meta missing {k}")
    for c in concepts:
        for t in c["term_ids"]:
            if t not in tids:
                errs.append(f"{c['id']}: unknown term {t}")
        code = c["taxonomy"]["primary"]
        if code and code not in meta["taxonomy"]:
            errs.append(f"{c['id']}: taxonomy code {code} not in taxonomy")
    for t in terms:
        if t["concept_id"] not in cids:
            errs.append(f"{t['id']}: unknown concept {t['concept_id']}")
        for y in t["counts"]:
            if not (y.isdigit() and len(y) == 4):
                errs.append(f"{t['id']}: bad year key {y}")
    ids = cids | tids
    for e in edges:
        if e["source"] not in ids or e["target"] not in ids:
            errs.append(f"{e['id']}: dangling edge {e['source']} -> {e['target']}")
    for tok, v in drift.get("terms", {}).items():
        if v["term_id"] not in tids:
            errs.append(f"drift {tok}: unknown term {v['term_id']}")
        for p, bp in v["by_period"].items():
            if "xy" not in bp:
                errs.append(f"drift {tok}/{p}: no xy")
    n_counted = sum(1 for t in terms if t["n_docs"] > 0)
    print(f"{len(concepts)} concepts, {len(terms)} terms ({n_counted} found in corpus), {len(edges)} edges, "
          f"{len(drift.get('terms', {}))} drift terms, {len(drift.get('analogies', []))} analogies")
    return errs


if __name__ == "__main__":
    errs = check(Path(sys.argv[1]))
    for e in errs:
        print("ERROR", e)
    sys.exit(1 if errs else 0)
