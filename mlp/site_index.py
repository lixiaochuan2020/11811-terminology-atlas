"""Write site/data/corpora.json, the list of corpora the website can switch between.
Each corpus has its own folder site/data/<id>/ with meta, concepts, terms, edges and drift JSON.

    python -m mlp.site_index [--site-data site/data]
"""
import argparse
from pathlib import Path

from .util import SITE_DATA, read_json, write_json

CORPORA = [  # (folder, label shown in the picker), in picker order; the first one present is the default
    ("abstracts", "Team corpus · abstracts"),
    ("fulltext", "Team corpus · full text"),
    ("rollett", "Rollett library"),
]


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--site-data", default=str(SITE_DATA))
    a = ap.parse_args(argv)
    root = Path(a.site_data)
    out = []
    for cid, label in CORPORA:
        f = root / cid / "meta.json"
        if not f.exists():
            continue
        src = (read_json(f).get("sources") or [{}])[0]
        n = src.get("n_docs")
        out.append({"id": cid, "label": f"{label} ({n:,})" if n else label,
                    "description": f"{src.get('name', cid)}; matched in {src.get('text', 'title and abstract')}",
                    "n_docs": n})
    write_json(root / "corpora.json", {"default": out[0]["id"] if out else None, "corpora": out}, indent=1)
    print(f"wrote {root / 'corpora.json'}: {[c['id'] for c in out]}")


if __name__ == "__main__":
    main()
