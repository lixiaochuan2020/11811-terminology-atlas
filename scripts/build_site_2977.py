"""Assemble one website folder per seed list from the run_seedfile.sh exports.

    python scripts/build_site_2977.py seeds_77      -> $S/data/site_2977/seeds_77/site/

The folder holds index.html, assets/, data/corpora.json and data/<corpus>/*.json for every corpus
whose run is finished (its .DONE file exists). Corpora that are not finished are left out.
"""
import json
import shutil
import sys
from pathlib import Path

S = Path("/mnt/weka/shrd/ci/xiaochuan.li/11811")
SRC = Path(__file__).resolve().parent.parent / "site"
SEED_LABELS = {"seeds": "28-concept seed list", "seeds_29": "29-concept seed list", "seeds_77": "77-concept seed list"}
CORPORA = [  # order in the menu; the first finished one is the default
    ("abstracts", "Team corpus · abstracts", "Team corpus: Elsevier + Springer Nature abstracts; matched in title and abstract", {}),
    ("fulltext", "Team corpus · full text", "Elsevier full text (from the team corpus); matched in title, abstract and full article text", {}),
    ("rollett", "Rollett library", "Rollett BibDesk library (CMU MSE); matched in title and abstract", {}),
    ("zh", "NAPSTIC Chinese abstracts", "Chinese metallurgy journals listed on NAPSTIC, sampled in 2005, 2007, 2010, 2015, 2020 and 2024; "
           "matched in title and abstract", {"h2_reference": "abstracts"}),
]
FILES = ["meta", "concepts", "terms", "edges", "drift"]


def main(seed: str):
    out = S / "data" / "site_2977" / seed / "site"
    tmp = out.with_name("site.tmp")
    shutil.rmtree(tmp, ignore_errors=True)
    shutil.copytree(SRC / "assets", tmp / "assets")
    label = SEED_LABELS[seed]
    html = (SRC / "index.html").read_text(encoding="utf-8")
    html = html.replace("<title>Metallurgy Terminology Atlas</title>", f"<title>Terminology Atlas ({label.split('-')[0]} seeds)</title>")
    html = html.replace('<span class="brand-text">Terminology Atlas</span>',
                        f'<span class="brand-text">Terminology Atlas<span class="brand-sub">{label}</span></span>')
    (tmp / "index.html").write_text(html, encoding="utf-8")
    index = []
    for cid, name, desc, extra in CORPORA:
        if not (S / "runs" / "2977" / f"{seed}.{cid}.DONE").exists():
            continue
        src = S / "data" / "site_2977" / seed / cid
        (tmp / "data" / cid).mkdir(parents=True)
        for f in FILES:
            shutil.copy2(src / f"{f}.json", tmp / "data" / cid / f"{f}.json")
        n = json.load(open(S / "data" / "runs_2977" / seed / cid / "docs_stats.json"))["n_docs"]
        index.append({"id": cid, "label": f"{name} ({n:,})", "description": desc, "n_docs": n, **extra})
    if not index:
        sys.exit(f"no finished corpus for {seed}")
    ids = {c["id"] for c in index}
    for c in index:  # drop a reference corpus that is not in this site
        if c.get("h2_reference") not in ids:
            c.pop("h2_reference", None)
    json.dump({"default": index[0]["id"], "seed_list": label, "corpora": index},
              open(tmp / "data" / "corpora.json", "w"), ensure_ascii=False, indent=1)
    shutil.rmtree(out, ignore_errors=True)
    tmp.rename(out)
    print(f"{out}: {', '.join(c['id'] for c in index)}")


if __name__ == "__main__":
    main(sys.argv[1])
