"""Dictionary matcher: find seed terms in document titles, abstracts and (if present) full-text bodies.

Rules (see seeds.yaml header):
  * long forms and variants: case-insensitive, hyphen/space-insensitive, optional plural -s/-es
  * acronyms: case-sensitive, and the document must contain a context word of the concept
  * weak acronyms: additionally need a long-form term of the same concept in the same document
  * needs_context terms (e.g. 'texture'): need a context word
  * Chinese: exact substring

    python -m mlp.match            -> data/mentions.jsonl
"""
import argparse
import collections
import multiprocessing as mp
import re

from .seeds import load_seeds
from .util import DATA, norm_dashes, read_jsonl, write_jsonl

FIELDS = ("title", "abstract", "body")


def _norm_key(s: str) -> str:
    return re.sub(r"[\s\-]+", " ", norm_dashes(s).lower()).strip()


def _long_pattern(key: str) -> str:
    return r"[\s\-]+".join(re.escape(w) for w in key.split(" "))


class Matcher:
    def __init__(self, seeds: dict):
        self.terms = {t["id"]: t for t in seeds["terms"]}
        self.concepts = {c["id"]: c for c in seeds["concepts"]}
        self.weak = set(seeds["weak_abbrevs"])
        self.long_map, self.abbr_map, self.zh_map = {}, {}, {}
        for t in seeds["terms"]:
            forms = [t["surface"]] + t["variants"]
            if t["lang"] == "zh":
                for s in forms:
                    self.zh_map[norm_dashes(s).lower()] = t["id"]
            else:
                for s in forms:
                    self.long_map[_norm_key(s)] = t["id"]
                for a in t["abbrevs"]:
                    self.abbr_map[a] = t["id"]
        longs = sorted(self.long_map, key=len, reverse=True)
        self.long_re = re.compile(r"(?<!\w)(" + "|".join(_long_pattern(k) for k in longs) + r")(?:e?s)?(?!\w)")
        abbrs = sorted(self.abbr_map, key=len, reverse=True)
        self.abbr_re = re.compile(r"(?<![A-Za-z0-9\-])(" + "|".join(re.escape(a) for a in abbrs) + r")s?(?![A-Za-z0-9])")
        zhs = sorted(self.zh_map, key=len, reverse=True)
        self.zh_re = re.compile("|".join(re.escape(z) for z in zhs)) if zhs else None

    def _has_context(self, concept_id: str, lower_text: str) -> bool:
        ctx = self.concepts[concept_id]["context"]
        return any(w in lower_text for w in ctx)

    def match_doc(self, doc: dict) -> list:
        """Return mentions [{term_id, matched, field, start, end, kind}] for one document."""
        texts = {f: norm_dashes(doc.get(f) or "") for f in FIELDS}
        lower_all = " ".join(texts.values()).lower()
        cands = []
        for field, text in texts.items():
            if not text:
                continue
            low = text.lower()
            for m in self.long_re.finditer(low):
                tid = self.long_map.get(_norm_key(m.group(1)))
                if tid:
                    cands.append((tid, field, m.start(), m.end(), "long"))
            for m in self.abbr_re.finditer(text):
                tid = self.abbr_map.get(m.group(1))
                if tid:
                    cands.append((tid, field, m.start(), m.end(), "abbrev"))
            if self.zh_re is not None:
                for m in self.zh_re.finditer(low):
                    tid = self.zh_map.get(m.group(0))
                    if tid:
                        cands.append((tid, field, m.start(), m.end(), "zh"))
        long_concepts = {self.terms[tid]["concept_id"] for tid, _, _, _, k in cands if k == "long"}
        out = []
        for tid, field, s, e, kind in cands:
            t = self.terms[tid]
            cid = t["concept_id"]
            if kind == "abbrev":
                if not self._has_context(cid, lower_all):
                    continue
                if texts[field][s:e].rstrip("s") in self.weak or texts[field][s:e] in self.weak:
                    if cid not in long_concepts:
                        continue
            if kind == "long" and t["needs_context"]:
                ctx = t.get("context") or self.concepts[cid]["context"]
                if not any(w in lower_all for w in ctx):
                    continue
            out.append({"term_id": tid, "matched": texts[field][s:e], "field": field, "start": s, "end": e, "kind": kind})
        return out


_M = None


def _init_worker():
    global _M
    _M = Matcher(load_seeds())


def _match_one(d):
    return d["doc_id"], d["year"], d["lang"], _M.match_doc(d)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--docs", default=str(DATA / "docs.jsonl"))
    ap.add_argument("--out", default=str(DATA / "mentions.jsonl"))
    ap.add_argument("--workers", type=int, default=1)
    a = ap.parse_args(argv)
    per_term = collections.Counter()

    def rows():
        if a.workers > 1:
            pool = mp.Pool(a.workers, initializer=_init_worker)
            results = pool.imap(_match_one, read_jsonl(a.docs), chunksize=32)
        else:
            _init_worker()
            pool, results = None, map(_match_one, read_jsonl(a.docs))
        for doc_id, year, lang, ms in results:
            for m in ms:
                per_term[m["term_id"]] += 1
                yield {"doc_id": doc_id, "year": year, "lang": lang, **m, "method": "dictionary", "confidence": 1.0}
        if pool:
            pool.close()
            pool.join()

    n = write_jsonl(a.out, rows())
    print(f"wrote {n} mentions -> {a.out}")
    for tid, c in per_term.most_common():
        print(f"  {c:7d}  {tid}")


if __name__ == "__main__":
    main()
