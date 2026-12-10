"""Parse the team's new corpus (corpus.bib from Scopus + Springer Nature APIs) into $MLP_DATA/docs.jsonl.

Two modes:
  abstracts  every entry of corpus.bib; matching runs on title + abstract
  fulltext   only the Elsevier entries that have a full-text file in elsevier.zip; matching also runs
             on the article body (structured XML body, or OCR raw text for scanned back-file articles)

    MLP_DATA=.../data/corpora/abstracts python -m mlp.ingest_corpus --bib corpus.bib
    MLP_DATA=.../data/corpora/fulltext  python -m mlp.ingest_corpus --bib corpus.bib --fulltext elsevier.zip --workers 32

The zip is read in place (it is stored, not compressed); every member is a gzipped Elsevier
full-text-retrieval XML file.
"""
import argparse
import collections
import gzip
import html
import multiprocessing as mp
import re
import zipfile

from .ingest_rollett import parse_entries, to_doc
from .util import DATA, write_json, write_jsonl

DOI_RE = re.compile(r"<prism:doi>([^<]+)</prism:doi>")
BODY_RE = re.compile(r"<body[\s>].*?</body>", re.S)
RAW_RE = re.compile(r"<xocs:rawtext[^>]*>(.*?)</xocs:rawtext>", re.S)
DROP_RE = re.compile(r"<(mml:math|ce:float-anchor|ce:cross-refs?|ce:label)\b[^>]*?(?:/>|>.*?</\1>)", re.S)
BLOCK_RE = re.compile(r"</?(ce:para|ce:section-title|ce:simple-para|ce:section|ce:list-item)\b[^>]*>")
TAG_RE = re.compile(r"<[^>]+>")


def norm_doi(doi: str) -> str:
    doi = re.sub(r"^https?://(dx\.)?doi\.org/", "", (doi or "").strip(), flags=re.I)
    return doi.strip().lower()


def xml_body(x: str):
    """Elsevier XML -> (kind, plain text). kind is 'xml' (structured body) or 'ocr' (raw text)."""
    m = BODY_RE.search(x)
    if m:
        t = DROP_RE.sub(" ", m.group(0))
        t = BLOCK_RE.sub(". ", t)  # paragraph and heading ends become sentence ends
        t = html.unescape(TAG_RE.sub(" ", t))
        t = re.sub(r"\s*\.(\s*\.)+", ".", t)
        return "xml", re.sub(r"\s+", " ", t).strip(" .")
    m = RAW_RE.search(x)
    if m:
        t = html.unescape(m.group(1))
        t = re.sub(r"-\s{2,}(?=\w)", "-", t)  # word broken at an OCR line end: keep the hyphen, drop the break
        return "ocr", re.sub(r"\s+", " ", t).strip()
    return None, ""


_Z = None


def _read_member(args):
    global _Z
    zpath, name = args
    if _Z is None:
        _Z = zipfile.ZipFile(zpath)
    x = gzip.decompress(_Z.read(name)).decode("utf-8", "replace")
    m = DOI_RE.search(x)
    kind, body = xml_body(x)
    return name, norm_doi(html.unescape(m.group(1))) if m else "", kind, body


def iter_fulltext(zpath: str, workers: int):
    names = [n for n in zipfile.ZipFile(zpath).namelist() if n.endswith(".xml.gz")]
    jobs = [(zpath, n) for n in names]
    if workers > 1:
        with mp.Pool(workers) as pool:
            yield from pool.imap_unordered(_read_member, jobs, chunksize=16)
    else:
        yield from map(_read_member, jobs)


def per_year_stats(docs):
    by_year = collections.defaultdict(collections.Counter)
    abs_year = collections.defaultdict(collections.Counter)
    for d in docs:
        if d["year"]:
            by_year[d["lang"]][d["year"]] += 1
            if d["has_abstract"]:
                abs_year[d["lang"]][d["year"]] += 1
    return ({l: {str(y): c for y, c in sorted(v.items())} for l, v in by_year.items()},
            {l: {str(y): c for y, c in sorted(v.items())} for l, v in abs_year.items()})


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--bib", required=True)
    ap.add_argument("--fulltext", help="elsevier.zip; if given, keep only entries with full text")
    ap.add_argument("--workers", type=int, default=1)
    ap.add_argument("--out", default=str(DATA / "docs.jsonl"))
    ap.add_argument("--id", help="corpus id and name for another .bib in the same format, e.g. --id zh")
    ap.add_argument("--name")
    a = ap.parse_args(argv)
    mode = "fulltext" if a.fulltext else "abstracts"

    text = open(a.bib, encoding="utf-8", errors="replace").read()
    docs, seen = [], collections.Counter()
    for etype, key, fields in parse_entries(text):
        seen[key] += 1
        if seen[key] > 1:
            key = f"{key}__{seen[key]}"
        d = to_doc(etype, key, fields)
        d["doc_id"] = f"corpus:{key}"
        d["source"] = "corpus"
        d["publisher"] = fields.get("publisher", "").strip()
        d["topic"] = fields.get("corpus_topic", "").strip()
        if d["title"]:
            docs.append(d)
    print(f"{len(docs)} entries in {a.bib}", flush=True)

    ft_stats = {}
    if a.fulltext:
        by_doi = {norm_doi(d["doi"]): d for d in docs if d["doi"]}
        kinds, unmatched, empty = collections.Counter(), 0, 0
        for i, (name, doi, kind, body) in enumerate(iter_fulltext(a.fulltext, a.workers)):
            d = by_doi.get(doi)
            if d is None:
                unmatched += 1
            elif not body:
                empty += 1
            else:
                d["body"], d["body_kind"] = body, kind
                kinds[kind] += 1
            if (i + 1) % 5000 == 0:
                print(f"  read {i + 1} full-text files", flush=True)
        docs = [d for d in docs if d.get("body")]
        words = sorted(len(d["body"].split()) for d in docs)
        ft_stats = {"n_fulltext": len(docs), "fulltext_kinds": dict(kinds), "unmatched_files": unmatched,
                    "empty_files": empty, "median_body_words": words[len(words) // 2] if words else 0}
        print(f"full text: {ft_stats}", flush=True)

    n = write_jsonl(a.out, docs)
    docs_per_year, abstracts_per_year = per_year_stats(docs)
    if mode == "fulltext":
        source = {"id": "fulltext", "name": "Elsevier full text (from the team corpus)", "lang": "en",
                  "text": "title, abstract and full article text", "n_docs": n,
                  "n_abstracts": sum(d["has_abstract"] for d in docs), **ft_stats}
    else:
        source = {"id": "abstracts", "name": "Team corpus: Elsevier + Springer Nature abstracts", "lang": "en",
                  "text": "title and abstract", "n_docs": n,
                  "n_abstracts": sum(d["has_abstract"] for d in docs),
                  "publishers": dict(collections.Counter(d["publisher"] for d in docs).most_common())}
    if a.id:
        source.update(id=a.id, name=a.name or a.id,
                      lang=collections.Counter(d["lang"] for d in docs).most_common(1)[0][0])
    stats = {
        "source": source,
        "n_docs": n,
        "n_abstracts": source["n_abstracts"],
        "n_with_year": sum(1 for d in docs if d["year"]),
        "langs": dict(collections.Counter(d["lang"] for d in docs)),
        "docs_per_year": docs_per_year,
        "abstracts_per_year": abstracts_per_year,
    }
    write_json(DATA / "docs_stats.json", stats, indent=1)
    print(f"wrote {n} docs -> {a.out}; langs={stats['langs']}")


if __name__ == "__main__":
    main()
