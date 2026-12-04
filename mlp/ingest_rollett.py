"""Parse Prof. Rollett's BibDesk library into data/docs.jsonl (one JSON document per entry).

    python -m mlp.ingest_rollett [--bib drive/bibdesk-library-rollett.bib] [--limit N]
"""
import argparse
import collections
import re

from pylatexenc.latex2text import LatexNodes2Text

from .util import DATA, DRIVE, write_json, write_jsonl

ENTRY_RE = re.compile(r"^@(\w+)\s*\{\s*([^,\s]*)\s*,", re.M)
FIELD_RE = re.compile(r"\s*([A-Za-z][\w\-]*)\s*=\s*")
SKIP_TYPES = {"comment", "preamble", "string"}

_l2t = LatexNodes2Text(math_mode="text", strict_latex_spaces=False)

DE_WORDS = {"der", "die", "das", "und", "von", "mit", "für", "über", "bei", "eines", "einer", "zur", "zum", "im", "des", "den", "auf"}
FR_WORDS = {"les", "des", "du", "sur", "et", "dans", "une", "pour", "la", "le", "aux", "par", "en", "d'un", "d'une", "de"}
EN_WORDS = {"the", "of", "and", "in", "on", "for", "with", "by", "a", "an", "to", "from"}


def _read_braced(text: str, j: int):
    """text[j] == '{'; return (content, index after the matching '}')."""
    depth, k, n = 0, j, len(text)
    while k < n:
        c = text[k]
        if c == "\\":
            k += 2
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return text[j + 1 : k], k + 1
        k += 1
    return text[j + 1 :], n


def parse_entries(text: str):
    """Yield (entry_type, key, {field: raw_value}) for every entry in a .bib string."""
    pos, n = 0, len(text)
    while True:
        m = ENTRY_RE.search(text, pos)
        if not m:
            return
        etype, key = m.group(1).lower(), m.group(2)
        j = m.end()
        fields = {}
        while j < n:
            while j < n and text[j] in " \t\r\n,":
                j += 1
            if j >= n or text[j] == "}":
                j += 1
                break
            fm = FIELD_RE.match(text, j)
            if not fm:  # malformed line: skip it
                nl = text.find("\n", j)
                j = n if nl < 0 else nl + 1
                if j < n and text[j] == "@":
                    break
                continue
            name, j = fm.group(1).lower(), fm.end()
            if j < n and text[j] == "{":
                val, j = _read_braced(text, j)
            elif j < n and text[j] == '"':
                k, depth = j + 1, 0
                while k < n and not (text[k] == '"' and depth == 0):
                    depth += (text[k] == "{") - (text[k] == "}")
                    k += 1
                val, j = text[j + 1 : k], k + 1
            else:
                k = j
                while k < n and text[k] not in ",}\n":
                    k += 1
                val, j = text[j:k].strip(), k
            fields[name] = val
        pos = j
        if etype not in SKIP_TYPES:
            yield etype, key, fields


def clean(s: str) -> str:
    """LaTeX -> plain Unicode text."""
    if not s:
        return ""
    if "\\" in s or "$" in s:
        try:
            s = _l2t.latex_to_text(s)
        except Exception:
            pass
    s = s.replace("{", "").replace("}", "")
    s = s.replace("``", '"').replace("''", '"')
    s = re.sub(r"\s+", " ", s).strip()
    s = re.sub(r"^(abstract|summary)\s*[:.\-]?\s+", "", s, flags=re.I)
    return s


def guess_lang(text: str) -> str:
    if re.search(r"[぀-ヿ]", text):
        return "ja"
    if re.search(r"[一-鿿]", text):
        return "zh"
    if re.search(r"[Ѐ-ӿ]", text):
        return "ru"
    toks = re.findall(r"[a-zäöüßéèêàçâîôû']+", text.lower())
    if len(toks) < 3:
        return "en"
    en = sum(t in EN_WORDS for t in toks)
    de = sum(t in DE_WORDS for t in toks)
    fr = sum(t in FR_WORDS for t in toks) - sum(t in {"de", "en", "la"} for t in toks) * 0.5
    if de >= 2 and de > en:
        return "de"
    if fr >= 2 and fr > en:
        return "fr"
    return "en"


def to_doc(etype: str, key: str, f: dict) -> dict:
    year = None
    for fld in ("year", "date"):
        m = re.search(r"(1[5-9]\d\d|20\d\d)", f.get(fld, ""))
        if m:
            year = int(m.group(1))
            break
    title = clean(f.get("title", ""))
    abstract = clean(f.get("abstract", ""))
    doi = f.get("doi", "").strip()
    doi = re.sub(r"^https?://(dx\.)?doi\.org/", "", doi, flags=re.I).strip()
    url = f.get("url") or f.get("bdsk-url-1") or (f"https://doi.org/{doi}" if doi else "")
    return {
        "doc_id": f"rollett:{key}",
        "source": "rollett",
        "entry_type": etype,
        "lang": guess_lang(title + " " + abstract[:300]),
        "year": year,
        "venue": clean(f.get("journal") or f.get("booktitle") or f.get("publisher") or ""),
        "doi": doi,
        "url": url.strip(),
        "title": title,
        "abstract": abstract,
        "keywords": clean(f.get("keywords", "")),
        "has_abstract": len(abstract) >= 100,
    }


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--bib", default=str(DRIVE / "bibdesk-library-rollett.bib"))
    ap.add_argument("--out", default=str(DATA / "docs.jsonl"))
    ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args(argv)

    text = open(a.bib, encoding="utf-8", errors="replace").read()
    docs, seen = [], collections.Counter()
    for etype, key, fields in parse_entries(text):
        seen[key] += 1
        if seen[key] > 1:
            key = f"{key}__{seen[key]}"
        d = to_doc(etype, key, fields)
        if d["title"]:
            docs.append(d)
        if a.limit and len(docs) >= a.limit:
            break
    n = write_jsonl(a.out, docs)

    by_year = collections.defaultdict(collections.Counter)
    abs_year = collections.defaultdict(collections.Counter)
    langs = collections.Counter(d["lang"] for d in docs)
    for d in docs:
        if d["year"]:
            by_year[d["lang"]][d["year"]] += 1
            if d["has_abstract"]:
                abs_year[d["lang"]][d["year"]] += 1
    stats = {
        "n_docs": n,
        "n_abstracts": sum(d["has_abstract"] for d in docs),
        "n_with_year": sum(1 for d in docs if d["year"]),
        "langs": dict(langs),
        "docs_per_year": {l: {str(y): c for y, c in sorted(v.items())} for l, v in by_year.items()},
        "abstracts_per_year": {l: {str(y): c for y, c in sorted(v.items())} for l, v in abs_year.items()},
    }
    write_json(DATA / "docs_stats.json", stats, indent=1)
    print(f"wrote {n} docs -> {a.out}; abstracts={stats['n_abstracts']} langs={dict(langs)}")


if __name__ == "__main__":
    main()
