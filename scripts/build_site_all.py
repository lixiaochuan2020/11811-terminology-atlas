"""Assemble the combined website: every seed list, each with its own corpus menu.

    python scripts/build_site_all.py <out dir> [--v3 <folder with abstracts/ fulltext/ rollett/>]

Layout of <out dir>:
    index.html, assets/                      from site/
    data/corpora.json                        {"default_seed_list", "seed_lists": [{id, label, title, base, corpora}]}
    data/<corpus>/*.json                     the 143-concept + LLM run (v3, from main's site/data), at its old paths
    data/s28|s29|s77/<corpus>/*.json         the seeds-29-77 runs (scripts/run_seedfile.sh exports)
"""
import argparse
import json
import shutil
from pathlib import Path

S = Path("/mnt/weka/shrd/ci/xiaochuan.li/11811")
SRC = Path(__file__).resolve().parent.parent / "site"
FILES = ["meta", "concepts", "terms", "edges", "drift"]
SHORT = {"abstracts": "Abstracts", "fulltext": "Full text", "rollett": "Rollett", "zh": "Chinese"}  # menu names
CORPORA = [  # menu order
    ("abstracts", "Team corpus · abstracts", "Team corpus: Elsevier + Springer Nature abstracts; matched in title and abstract", {}),
    ("fulltext", "Team corpus · full text", "Elsevier full text (from the team corpus); matched in title, abstract and full article text", {}),
    ("rollett", "Rollett library", "Rollett BibDesk library (CMU MSE); matched in title and abstract", {}),
    ("zh", "NAPSTIC Chinese abstracts", "Chinese metallurgy journals listed on NAPSTIC, sampled in 2005, 2007, 2010, 2015, 2020 and 2024; "
           "matched in title and abstract", {"h2_reference": "abstracts"}),
]
RUNS = [  # (id in the site, run folder, menu label, title, description)
    ("s28", "seeds", "28 seeds", "28-concept seed list", "The original 28 concepts with English and Chinese names (mlp/seeds.yaml on branch seeds-29-77)."),
    ("s29", "seeds_29", "29 seeds", "29-concept seed list", "The 28 concepts plus anisotropy, with corrected acronyms and relations (mlp/seeds_29.yaml)."),
    ("s77", "seeds_77", "77 seeds", "77-concept seed list", "The 29 concepts plus 48 mined from the corpus, every Chinese name checked in NAPSTIC; 25 events (mlp/seeds_77.yaml)."),
]
DEFAULT = "s77"


def corpus_entry(cid, n, extra=()):
    name, desc, ex = next((nm, d, e) for c, nm, d, e in CORPORA if c == cid)
    return {"id": cid, "label": f"{name} ({n:,})", "short": f"{SHORT[cid]} ({n:,})", "description": desc, "n_docs": n,
            **(ex if extra else {})}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--v3", default="/mnt/weka/home/xiaochuan.li/11811/site/data")
    a = ap.parse_args()
    out = Path(a.out)
    shutil.rmtree(out, ignore_errors=True)
    shutil.copytree(SRC / "assets", out / "assets")
    shutil.copy2(SRC / "index.html", out / "index.html")
    lists = []
    for sid, run, label, title, desc in RUNS:
        corpora = []
        for cid, *_ in CORPORA:
            if not (S / "runs" / "2977" / f"{run}.{cid}.DONE").exists():
                raise SystemExit(f"{run} x {cid} is not finished")
            (out / "data" / sid / cid).mkdir(parents=True)
            for f in FILES:
                shutil.copy2(S / "data" / "site_2977" / run / cid / f"{f}.json", out / "data" / sid / cid / f"{f}.json")
            n = json.load(open(S / "data" / "runs_2977" / run / cid / "docs_stats.json"))["n_docs"]
            corpora.append(corpus_entry(cid, n, extra=True))
        lists.append({"id": sid, "label": label, "title": title, "description": desc, "base": f"data/{sid}",
                      "default": "abstracts", "corpora": corpora})
    v3 = json.load(open(Path(a.v3) / "corpora.json"))
    for c in v3["corpora"]:
        c["short"] = f"{SHORT[c['id']]} ({c['n_docs']:,})"
    for c in v3["corpora"]:
        (out / "data" / c["id"]).mkdir(parents=True)
        for f in FILES:
            shutil.copy2(Path(a.v3) / c["id"] / f"{f}.json", out / "data" / c["id"] / f"{f}.json")
    lists.append({"id": "v3", "label": "143 seeds + LLM", "title": "143-concept list + LLM-added list",
                  "description": "Brian's 143-concept English list plus the LLM-added renamings (main branch, run v3); "
                                 "not run on the Chinese corpus because it has no Chinese names.",
                  "base": "data", "default": v3.get("default", "abstracts"), "corpora": v3["corpora"]})
    json.dump({"default_seed_list": DEFAULT, "seed_lists": lists}, open(out / "data" / "corpora.json", "w"),
              ensure_ascii=False, indent=1)
    print(f"{out}: " + "; ".join(f"{x['id']}: {', '.join(c['id'] for c in x['corpora'])}" for x in lists))


if __name__ == "__main__":
    main()
