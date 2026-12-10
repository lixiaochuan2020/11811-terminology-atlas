"""LLM-expanded seed list -> mlp/seeds_llm.yaml (method: docs/EXPANSION.md)

Two sources of candidate renamings, one check, one corpus filter:
  propose  for every subtopic of the metallurgy taxonomy (175), ask the LLM K times for concepts whose usual
           English name changed (old name -> new name, and the event behind it)
  drift    the time model's candidate older names for seed terms, from all three corpora (data-driven)
  cluster  merge identical pairs across subtopics and samples; votes = how many answers proposed the pair
  count    find every candidate name in the three corpora; keep example sentences, above all ones that
           mention both names of a pair
  judge    a second LLM pass checks each pair that occurs in the corpora: same concept? which name is older?
           are the events real? It sees example sentences but never their years or any counts over time,
           so it cannot fit the pair to the switch year that H1 later measures.
  write    keep verified pairs -> mlp/seeds_llm.yaml, docs/seeds_llm_review.csv, $EXP/expand_stats.json

Every stage reads the previous stage's file from $EXP and can be rerun; LLM answers are cached.

    python -m mlp.expand propose --llm http://127.0.0.1:8011/v1
    python -m mlp.expand drift
    python -m mlp.expand cluster
    python -m mlp.expand count --workers 96
    python -m mlp.expand judge --llm http://127.0.0.1:8011/v1
    python -m mlp.expand write
"""
import argparse
import bisect
import collections
import csv
import json
import multiprocessing as mp
import os
import random
import re
import statistics
from pathlib import Path

import yaml

from .llm import LLM, parse_json
from .match import Matcher
from .seeds import SEEDS_LLM, load_seeds
from .util import ROOT, norm_dashes, read_json, read_jsonl, slug, write_json

EXP = Path(os.environ.get("MLP_EXPAND", ROOT / "data" / "expand"))
TAXONOMY = ROOT / "drive" / "Metallurgy_Concept_Taxonomy.md"
CORPORA = {"rollett": ROOT / "data", "abstracts": ROOT / "data" / "corpora" / "abstracts",
           "fulltext": ROOT / "data" / "corpora" / "fulltext"}
REVIEW_CSV = ROOT / "docs" / "seeds_llm_review.csv"
SPOTCHECK_CSV = ROOT / "docs" / "seeds_llm_spotcheck.csv"  # fixed random sample of kept pairs for the expert check
SPOTCHECK_N = 50
K_SAMPLES = 3
MIN_DOCS = 3          # a name must occur in at least this many documents of one corpus
MIN_CONFIDENCE = 4    # judge confidence (1-5) needed to keep a pair
ORIGINS = {"native", "standard", "trade_name", "acronym"}
# Effort "high" spent the whole 12k-token budget on one smoke-test prompt, so every call uses "low".
THINK = {"chat_template_kwargs": {"thinking": True, "enable_thinking": True, "reasoning_effort": "low"}}
NOTHINK = {"chat_template_kwargs": {"thinking": False, "enable_thinking": False}}


def ask_many(llm, reqs, workers, ok):
    """Ask with reasoning; answers cut off by the token limit or not passing ok(parsed) are asked again
    without reasoning. -> (answers, number re-asked)"""
    outs = llm.chat_many(reqs, workers=workers)
    redo = [i for i, o in enumerate(outs) if o["finish"] != "stop" or not ok(parse_json(o["content"]))]
    if redo:
        again = llm.chat_many([{**reqs[i], "extra": NOTHINK, "max_tokens": 8000} for i in redo], workers=workers)
        for i, o in zip(redo, again):
            outs[i] = {**o, "retry": "no reasoning"}
    print(f"  {len(redo)} of {len(reqs)} answers re-asked without reasoning", flush=True)
    return outs, len(redo)
SYSTEM = ("You are a materials scientist and metallurgist who knows the research literature since 1950 and "
          "the history of its terminology. Answer with JSON only.")


# ---------------------------------------------------------------- helpers

def key(name: str) -> str:
    """Normalised name used to merge candidates: lowercase, one space for hyphens/spaces, no plural -s."""
    s = re.sub(r"[\s\-]+", " ", norm_dashes(str(name)).lower()).strip(" .,;:")
    if len(s) > 4 and s.endswith("s") and not s.endswith(("ss", "us", "is")):
        s = s[:-1]
    return s


def taxonomy_items(path=TAXONOMY) -> list:
    items, area = [], None
    for line in open(path, encoding="utf-8"):
        if line.startswith("# **Suggested"):
            break
        m = re.match(r"#\s*\*\*([A-R])\.\s*(.+?)\*\*", line)
        if m:
            area = (m.group(1), m.group(2).strip())
            continue
        m = re.match(r">\s*(\d+)\\?\.\s*\*\*(.+?)\*\*:?\s*(.*)", line)
        if m and area:
            items.append({"code": f"{area[0]}.{m.group(1)}", "area": area[1],
                          "name": m.group(2).strip(), "desc": m.group(3).strip()})
    return items


def seed_name_index(seeds) -> dict:
    """key -> seed term id, over English surfaces and variants."""
    idx = {}
    for t in seeds["terms"]:
        if t["lang"] != "en":
            continue
        for s in [t["surface"]] + t["variants"]:
            idx.setdefault(key(s), t["id"])
    return idx


def as_list(x):
    if x is None:
        return []
    return [x] if isinstance(x, str) else [v for v in x if isinstance(v, str) and v.strip()]


def to_int(x):
    try:
        return int(str(x).strip()[:4])
    except (TypeError, ValueError):
        return None


# ---------------------------------------------------------------- stage: propose

PROPOSE = """We study how the names of metallurgy concepts change over time in research papers (titles, abstracts and full text, 1950-2026, in English). We need concepts whose usual English name changed: an older name was replaced by a newer one, for example after a standard, an influential paper or review, a new instrument or software, or when a trade name became generic.

Two examples from our list:
- "selective laser melting" (SLM) -> "laser powder bed fusion" (LPBF), around 2015; event: ISO/ASTM 52900 (2015) defines "powder bed fusion" as a process category.
- "rapid prototyping" -> "additive manufacturing", around 2009; event: ASTM F2792 (2009), the first standard terminology for additive manufacturing.

Topic: {area} > {name}{desc}

List the concepts in this topic whose English name changed between 1950 and 2026. Include only renamings you are confident about, where both names were really used in research papers. Our list already has these names, so do not repeat them (you may add other names for the same concepts): {known}.

Return one JSON object:
{{"concepts": [{{
  "label": "short concept label",
  "type": "process | material | method | phenomenon | property",
  "definition": "one sentence",
  "names": [{{"name": "full name, lowercase unless a proper noun", "acronyms": ["..."], "variants": ["other spellings"], "status": "older | newer | concurrent", "used": "e.g. 1970s-2000s", "origin": "native | standard | trade_name"}}],
  "renamings": [{{"old": "older name", "new": "newer name", "year": year the newer name became the more common one}}],
  "events": [{{"year": 2015, "label": "short label", "type": "standard | publication | instrument | software | organization | other", "detail": "one sentence", "names": ["names it concerns"]}}],
  "context": ["5 to 8 lowercase words that papers on this concept use"],
  "ambiguous": ["names or acronyms that often mean something else in metallurgy papers"],
  "confidence": 1-5
}}]}}
Every "old" and "new" must be one of the "name" values. Return {{"concepts": []}} if the topic has no such renamings."""


def known_names(seeds) -> str:
    out = []
    for t in seeds["terms"]:
        if t["lang"] == "en":
            out.append(t["surface"] + (f" ({', '.join(t['abbrevs'])})" if t["abbrevs"] else ""))
    return "; ".join(out)


def cmd_propose(a):
    EXP.mkdir(parents=True, exist_ok=True)
    seeds = load_seeds()
    known = known_names(seeds)
    items = taxonomy_items()
    llm = LLM(a.llm, cache=str(EXP / "llm_cache.jsonl"))
    reqs, meta = [], []
    for it in items:
        desc = f": {it['desc']}" if it["desc"] else ""
        prompt = PROPOSE.format(area=it["area"], name=it["name"], desc=desc, known=known)
        for k in range(a.k):
            reqs.append({"messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}],
                         "temperature": 0.8, "max_tokens": 16000, "extra": THINK, "tag": f"propose|{it['code']}|{k}"})
            meta.append((it, k))
    print(f"propose: {len(items)} subtopics x {a.k} samples = {len(reqs)} requests to {llm.model}", flush=True)
    outs, retried = ask_many(llm, reqs, a.workers,
                             lambda j: isinstance(j, list) or (isinstance(j, dict) and "concepts" in j))
    rows, bad = [], 0
    for (it, k), o in zip(meta, outs):
        j = parse_json(o["content"])
        concepts = j.get("concepts") if isinstance(j, dict) else (j if isinstance(j, list) else None)
        if concepts is None:
            bad += 1
            concepts = []
        rows.append({"code": it["code"], "area": it["area"], "subtopic": it["name"], "sample": k,
                     "model": llm.model, "finish": o["finish"], "retry": o.get("retry"),
                     "parsed": j is not None, "concepts": concepts})
    write_json(EXP / "proposals.json", {"model": llm.model, "k": a.k, "items": len(items), "retried": retried,
                                        "answers": rows})
    n = sum(len(r["concepts"]) for r in rows)
    print(f"propose: {n} concepts in {len(rows)} answers ({bad} unparsable)")


# ---------------------------------------------------------------- stage: drift (data-driven candidates)

def cmd_drift(a):
    EXP.mkdir(parents=True, exist_ok=True)
    seeds = load_seeds()
    terms = {t["id"]: t for t in seeds["terms"]}
    seed_keys = seed_name_index(seeds)
    best = {}
    for cid, d in CORPORA.items():
        p = d / "drift.json"
        if not p.exists():
            print(f"drift: no {p}")
            continue
        dj = read_json(p)
        for c in dj["candidates"]:
            t = dj["terms"].get(c["query"])
            if not t:
                continue
            old = c["word"].replace("_", " ")
            if key(old) in seed_keys or len(key(old)) < 5:
                continue
            k = (key(old), t["term_id"])
            r = best.setdefault(k, {"old": old, "new": terms[t["term_id"]]["surface"], "new_term_id": t["term_id"],
                                    "concept_id": t["concept_id"], "cos": 0, "corpora": []})
            r["cos"] = max(r["cos"], c["cos"])
            if cid not in r["corpora"]:
                r["corpora"].append(cid)
    rows = sorted(best.values(), key=lambda r: -r["cos"])
    write_json(EXP / "drift_candidates.json", rows)
    print(f"drift: {len(rows)} candidate (older word, seed term) pairs")


# ---------------------------------------------------------------- stage: cluster

def cmd_cluster(a):
    seeds = load_seeds()
    seed_keys = seed_name_index(seeds)
    seed_terms = {t["id"]: t for t in seeds["terms"]}
    prop = read_json(EXP / "proposals.json")
    names = {}   # key -> merged name info
    pairs = {}   # (old_key, new_key) -> merged pair info
    growth, seen_pairs = [], set()

    def name_entry(n, src):
        k = key(n.get("name", ""))
        e = names.setdefault(k, {"key": k, "forms": collections.Counter(), "acronyms": collections.Counter(),
                                 "variants": collections.Counter(), "origin": collections.Counter(),
                                 "status": collections.Counter(), "sources": set()})
        e["forms"][n["name"].strip()] += 1
        for x in as_list(n.get("acronyms")):
            x = x.strip()
            if 1 < len(x) <= 12 and " " not in x:
                e["acronyms"][x] += 1
        for x in as_list(n.get("variants")):
            if key(x) != k:
                e["variants"][x.strip().lower()] += 1
        e["origin"][n.get("origin") if n.get("origin") in ORIGINS else "native"] += 1
        e["status"][str(n.get("status", ""))] += 1
        e["sources"].add(src)
        return k

    for ans in prop["answers"]:
        src = f"{ans['code']}#{ans['sample']}"
        for c in ans["concepts"]:
            if not isinstance(c, dict):
                continue
            nm = {}
            for n in c.get("names") or []:
                if isinstance(n, dict) and isinstance(n.get("name"), str) and len(key(n["name"])) >= 3:
                    nm[key(n["name"])] = name_entry(n, src)
            ctx = [w.lower().strip() for w in as_list(c.get("context"))][:10]
            amb = {key(x) for x in as_list(c.get("ambiguous"))} | {x.strip() for x in as_list(c.get("ambiguous"))}
            for r in c.get("renamings") or []:
                if not isinstance(r, dict):
                    continue
                ok_, nk_ = key(r.get("old", "")), key(r.get("new", ""))
                if ok_ not in nm or nk_ not in nm or ok_ == nk_:
                    continue
                p = pairs.setdefault((ok_, nk_), {"old": ok_, "new": nk_, "source": "llm", "votes": set(),
                                                  "codes": collections.Counter(), "labels": collections.Counter(),
                                                  "definitions": collections.Counter(), "years": [],
                                                  "events": [], "context": collections.Counter(),
                                                  "ambiguous": set(), "confidence": [],
                                                  "samples": set(), "types": collections.Counter()})
                p["votes"].add(src)
                p["samples"].add(ans["sample"])
                p["types"][str(c.get("type", "process")).strip().lower()] += 1
                p["codes"][ans["code"]] += 1
                p["labels"][str(c.get("label", "")).strip()] += 1
                p["definitions"][str(c.get("definition", "")).strip()] += 1
                if to_int(r.get("year")):
                    p["years"].append(to_int(r.get("year")))
                for ev in c.get("events") or []:
                    if isinstance(ev, dict) and to_int(ev.get("year")) and ev.get("label"):
                        p["events"].append({"year": to_int(ev["year"]), "label": str(ev["label"])[:120],
                                            "type": str(ev.get("type", "other")), "detail": str(ev.get("detail", ""))[:300]})
                p["context"].update(ctx)
                p["ambiguous"] |= amb & ({ok_, nk_} | set(names[ok_]["acronyms"]) | set(names[nk_]["acronyms"]))
                if to_int(c.get("confidence")):
                    p["confidence"].append(to_int(c.get("confidence")))
                if (ok_, nk_) not in seen_pairs:
                    seen_pairs.add((ok_, nk_))
        growth.append({"answer": src, "unique_pairs": len(seen_pairs), "unique_names": len(names)})

    # data-driven candidates from the time model
    for d in read_json(EXP / "drift_candidates.json") if (EXP / "drift_candidates.json").exists() else []:
        ok_, nk_ = key(d["old"]), key(d["new"])
        if ok_ not in names:
            names[ok_] = {"key": ok_, "forms": collections.Counter({d["old"]: 1}), "acronyms": collections.Counter(),
                          "variants": collections.Counter(), "origin": collections.Counter({"native": 1}),
                          "status": collections.Counter({"older": 1}), "sources": {"drift"}}
        if nk_ not in names:
            t = seed_terms[d["new_term_id"]]
            names[nk_] = {"key": nk_, "forms": collections.Counter({t["surface"]: 1}),
                          "acronyms": collections.Counter({x: 1 for x in t["abbrevs"]}),
                          "variants": collections.Counter(), "origin": collections.Counter({t["origin"]: 1}),
                          "status": collections.Counter(), "sources": {"seed"}}
        if (ok_, nk_) in pairs:
            pairs[(ok_, nk_)]["source"] = "llm+drift"
            continue
        pairs[(ok_, nk_)] = {"old": ok_, "new": nk_, "source": "drift", "votes": set(), "codes": collections.Counter(),
                             "labels": collections.Counter(), "definitions": collections.Counter(), "years": [],
                             "events": [], "context": collections.Counter(), "ambiguous": set(), "confidence": [],
                             "samples": set(), "types": collections.Counter(),
                             "drift": {"cos": d["cos"], "corpora": d["corpora"], "concept_id": d["concept_id"]}}

    # attach to seed concepts where a name is already a seed term
    for p in pairs.values():
        p["seed_terms"] = [seed_keys[k] for k in (p["old"], p["new"]) if k in seed_keys]

    def jsonable_name(e):
        return {"key": e["key"], "form": e["forms"].most_common(1)[0][0],
                "acronyms": [x for x, _ in e["acronyms"].most_common()],
                "variants": [x for x, _ in e["variants"].most_common(5)],
                "origin": e["origin"].most_common(1)[0][0], "status": dict(e["status"]),
                "n_sources": len(e["sources"])}

    def jsonable_pair(i, p):
        evs = collections.OrderedDict()
        for ev in p["events"]:
            evs.setdefault((ev["year"], key(ev["label"])[:40]), {**ev, "votes": 0})["votes"] += 1
        return {"pair_id": f"p{i}", "old": p["old"], "new": p["new"], "source": p["source"],
                "votes": len(p["votes"]), "codes": dict(p["codes"].most_common(3)),
                "label": p["labels"].most_common(1)[0][0] if p["labels"] else "",
                "definition": p["definitions"].most_common(1)[0][0] if p["definitions"] else "",
                "llm_year": int(statistics.median(p["years"])) if p["years"] else None,
                "events": sorted(evs.values(), key=lambda e: -e["votes"])[:4],
                "context": [w for w, _ in p["context"].most_common(10)],
                "ambiguous": sorted(p["ambiguous"]),
                "samples": sorted(p["samples"]),
                "type": p["types"].most_common(1)[0][0] if p["types"] else None,
                "proposer_confidence": round(statistics.mean(p["confidence"]), 2) if p["confidence"] else None,
                "seed_terms": p["seed_terms"], "drift": p.get("drift")}

    out_pairs = [jsonable_pair(i, p) for i, p in enumerate(sorted(pairs.values(), key=lambda p: (-len(p["votes"]), p["old"])))]
    used = {p["old"] for p in out_pairs} | {p["new"] for p in out_pairs}
    out_names = {k: jsonable_name(e) for k, e in names.items() if k in used}
    write_json(EXP / "candidates.json", {"names": out_names, "pairs": out_pairs, "growth": growth})
    by_src = collections.Counter(p["source"] for p in out_pairs)
    print(f"cluster: {len(out_names)} names, {len(out_pairs)} pairs {dict(by_src)}")


# ---------------------------------------------------------------- stage: count

_CM = None
_PAIRS_OF = None
SENT_RE = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9(])")


def _count_seeds(cand):
    """One pseudo-concept per candidate name: acronyms count only next to their own long form."""
    concepts, terms, weak = [], [], set()
    ctx_of = collections.defaultdict(collections.Counter)
    for p in cand["pairs"]:
        for k in (p["old"], p["new"]):
            ctx_of[k].update(p["context"])
    for k, n in cand["names"].items():
        cid = f"n.{k}"
        acr = [x for x in n["acronyms"] if len(x) >= 2]
        weak |= set(acr)
        terms.append({"id": k, "concept_id": cid, "surface": n["form"], "variants": n["variants"], "abbrevs": acr,
                      "lang": "en", "needs_context": False, "context": []})
        concepts.append({"id": cid, "context": [w for w, _ in ctx_of[k].most_common(8)] or [n["form"].lower()]})
    return {"terms": terms, "concepts": concepts, "weak_abbrevs": weak}


def _init_count(cand):
    global _CM, _PAIRS_OF
    _CM = Matcher(_count_seeds(cand))
    _PAIRS_OF = collections.defaultdict(list)
    for p in cand["pairs"]:
        _PAIRS_OF[p["old"]].append((p["pair_id"], p["old"], p["new"]))


def _starts(text):
    return [0] + [m.end() for m in SENT_RE.finditer(text)]


def _sentence(text, s, e, starts):
    i = bisect.bisect_right(starts, s) - 1
    a, b = starts[i], (starts[i + 1] if i + 1 < len(starts) else len(text))
    if e > b:  # span crosses a sentence end
        b = next((st for st in starts if st >= e), len(text))
    return a, b


def _count_doc(job):
    cid, d = job
    ms = _CM.match_doc(d)
    if not ms:
        return cid, d.get("year"), {}, []
    texts = {f: norm_dashes(d.get(f) or "") for f in ("title", "abstract", "body")}
    st_cache = {}

    def sent(field, s, e):
        if field not in st_cache:
            st_cache[field] = _starts(texts[field])
        return _sentence(texts[field], s, e, st_cache[field])

    first = {}
    for m in ms:
        first.setdefault(m["term_id"], m)
    both = []
    for k in first:
        for pid, ok_, nk_ in _PAIRS_OF.get(k, ()):
            if nk_ in first:
                mo, mn = first[ok_], first[nk_]
                same = [(x, y) for x in ms if x["term_id"] == ok_ for y in ms if y["term_id"] == nk_ and y["field"] == x["field"]]
                best = None
                for x, y in same[:50]:
                    a1, b1 = sent(x["field"], min(x["start"], y["start"]), max(x["end"], y["end"]))
                    if best is None or b1 - a1 < best[2] - best[1]:
                        best = (x["field"], a1, b1)
                if best and best[2] - best[1] <= 600:
                    snip = texts[best[0]][best[1]:best[2]].strip()
                else:
                    sa = sent(mo["field"], mo["start"], mo["end"])
                    sb = sent(mn["field"], mn["start"], mn["end"])
                    snip = texts[mo["field"]][sa[0]:sa[1]].strip()[:300] + " … " + texts[mn["field"]][sb[0]:sb[1]].strip()[:300]
                both.append((pid, snip[:700]))
    single = {}
    for k, m in first.items():
        a1, b1 = sent(m["field"], m["start"], m["end"])
        single[k] = texts[m["field"]][a1:b1].strip()[:400]
    return cid, d.get("year"), single, both


def _all_docs():
    for cid, d in CORPORA.items():
        p = d / "docs.jsonl"
        if p.exists():
            for doc in read_jsonl(p):
                if doc.get("lang", "en") == "en":
                    yield cid, doc


def cmd_count(a):
    cand = read_json(EXP / "candidates.json")
    rng = random.Random(0)
    counts = collections.defaultdict(lambda: collections.defaultdict(collections.Counter))  # key -> corpus -> decade
    ex_single = collections.defaultdict(list)   # key -> reservoir of (corpus, year, sentence)
    seen_single = collections.Counter()
    ex_both = collections.defaultdict(list)     # pair_id -> list of (corpus, year, snippet)
    both_docs = collections.defaultdict(collections.Counter)
    pool = mp.Pool(a.workers, initializer=_init_count, initargs=(cand,))
    n = 0
    for cid, year, single, both in pool.imap(_count_doc, _all_docs(), chunksize=16):
        n += 1
        dec = f"{(year // 10) * 10}s" if year else "n.d."
        for k, sent in single.items():
            counts[k][cid][dec] += 1
            seen_single[k] += 1
            if len(ex_single[k]) < 4:
                ex_single[k].append([cid, year, sent])
            elif rng.random() < 4 / seen_single[k]:
                ex_single[k][rng.randrange(4)] = [cid, year, sent]
        for pid, snip in both:
            both_docs[pid][cid] += 1
            if len(ex_both[pid]) < 8:
                ex_both[pid].append([cid, year, snip])
        if n % 20000 == 0:
            print(f"  count: {n} docs", flush=True)
    pool.close()
    pool.join()
    out = {"n_docs": n,
           "names": {k: {c: {"n_docs": sum(v.values()), "by_decade": dict(sorted(v.items()))} for c, v in cs.items()}
                     for k, cs in counts.items()},
           "single_examples": ex_single, "both_examples": ex_both,
           "both_docs": {k: dict(v) for k, v in both_docs.items()}}
    write_json(EXP / "counts.json", out)
    found = sum(1 for k in cand["names"] if max((c["n_docs"] for c in out["names"].get(k, {}).values()), default=0) >= MIN_DOCS)
    print(f"count: {n} docs; {found} of {len(cand['names'])} names occur in >= {MIN_DOCS} docs of some corpus")


def max_docs(counts, k):
    return max((c["n_docs"] for c in counts["names"].get(k, {}).values()), default=0)


# ---------------------------------------------------------------- stage: judge

JUDGE = """Two names that appear in metallurgy research papers:
A: "{a}"{a_acr}
B: "{b}"{b_acr}
{claim}

Sentences from papers (publication years hidden):
{sents}

Questions:
1. relation: "renamed_to" if A and B name the same concept and B replaced A as the usual name over time; "same_as" if they name the same concept but neither replaced the other (synonyms used side by side); "broader" if A is a broader concept than B; "narrower" if A is narrower than B; "related" if they are different but related concepts; "unrelated" otherwise. If they are the same concept but A is the newer name, answer "renamed_to" and set "reversed": true.
2. generic: names among A and B that are too generic or too ambiguous to count as a name of this concept when found in a paper.
3. ambiguous_acronyms: acronyms of A or B that often mean something else in metallurgy papers.
4. events: for each event listed below, is it real and did it happen in that year?
{events}
Return one JSON object:
{{"relation": "...", "reversed": false, "generic": [], "ambiguous_acronyms": [], "events": [{{"index": 1, "real": true, "year": 2015}}], "confidence": 1-5, "reason": "one sentence"}}"""


def judge_prompt(p, cand, counts):
    na, nb = cand["names"][p["old"]], cand["names"][p["new"]]
    acr = lambda n: f" (acronyms: {', '.join(n['acronyms'][:4])})" if n["acronyms"] else ""
    if p["source"] == "drift":
        claim = ("A time model trained on papers found that A, in older papers, is used in contexts similar to B "
                 "in recent papers. Is A an older name for the same concept as B?")
    else:
        claim = f"Claim: A is an older name and B the newer name of the same concept: {p['label']} ({p['definition']})"
    sents = [s for _, _, s in counts["both_examples"].get(p["pair_id"], [])][:4]
    if len(sents) < 2:
        sents += [f"[A only] {s}" for _, _, s in counts["single_examples"].get(p["old"], [])][:2]
        sents += [f"[B only] {s}" for _, _, s in counts["single_examples"].get(p["new"], [])][:2]
    evs = p["events"][:3]
    ev_txt = "\n".join(f"  {i + 1}. {e['year']}: {e['label']}. {e['detail']}" for i, e in enumerate(evs)) or "  (none)"
    return JUDGE.format(a=na["form"], a_acr=acr(na), b=nb["form"], b_acr=acr(nb), claim=claim,
                        sents="\n".join(f"- {s}" for s in sents) or "- (none found)", events=ev_txt)


def judgeable(p, counts):
    return max_docs(counts, p["old"]) >= MIN_DOCS and max_docs(counts, p["new"]) >= MIN_DOCS


def cmd_judge(a):
    """LLM-proposed pairs get the full judge (with reasoning). The time model's candidate pairs are mostly
    unrelated neighbours, so they are screened first without reasoning; only those the screen calls
    renamed_to / same_as get the full judge."""
    cand, counts = read_json(EXP / "candidates.json"), read_json(EXP / "counts.json")
    todo = [p for p in cand["pairs"] if judgeable(p, counts)]
    llm = LLM(a.llm, cache=str(EXP / "llm_cache.jsonl"))
    ok = lambda j: isinstance(j, dict) and "relation" in j

    def req(p, extra, max_tokens):
        return {"messages": [{"role": "system", "content": SYSTEM},
                             {"role": "user", "content": judge_prompt(p, cand, counts)}],
                "temperature": 0.0, "max_tokens": max_tokens, "extra": extra}

    def verdict(o):
        j = parse_json(o["content"])
        return j if ok(j) else {"relation": "unparsable", "raw": o["content"][:500]}

    drift = [p for p in todo if p["source"] == "drift"]
    full = [p for p in todo if p["source"] != "drift"]
    print(f"judge: {len(todo)} of {len(cand['pairs'])} pairs occur in the corpora "
          f"({len(full)} LLM-proposed, {len(drift)} from the time model); asking {llm.model}", flush=True)
    verdicts = {}
    outs = llm.chat_many([req(p, NOTHINK, 2000) for p in drift], workers=a.workers)
    for p, o in zip(drift, outs):
        v = verdict(o)
        if v.get("relation") in ("renamed_to", "same_as"):
            full.append(p)
        else:
            verdicts[p["pair_id"]] = {**v, "stage": "screen"}
    print(f"  screen: {len(drift) - len(verdicts)} of {len(drift)} time-model pairs passed to the full judge",
          flush=True)
    # 8000 tokens: the judge answer is short, and reasoning that runs longer is usually looping
    outs, retried = ask_many(llm, [req(p, THINK, 8000) for p in full], a.workers, ok)
    for p, o in zip(full, outs):
        verdicts[p["pair_id"]] = {**verdict(o), "stage": "full"}
    write_json(EXP / "verdicts.json", {"model": llm.model, "retried": retried, "screened": len(drift),
                                       "verdicts": verdicts})
    print("judge:", dict(collections.Counter(v.get("relation") for v in verdicts.values())))


# ---------------------------------------------------------------- stage: write

# An event that only restates the renaming ("MIC terminology adoption", "HiPIMS term popularized") coincides
# with the switch by construction, so it cannot test H1. Such labels are dropped unless they name a specific
# source: a document number (ASTM G15, AWS A3.0, ISO/ASTM 52900), "et al.", a conference, handbook, patent, book.
RESTATES = re.compile(r"\b(terminolog\w*|terms?|adopt\w*|shift\w*|preferred|populari[sz]\w*|becomes|gains? use|"
                      r"standardi[sz]\w*|generic|style|hyphenation|shortening|expansion|studies|research|usage)\b", re.I)
SPECIFIC = re.compile(r"[A-Z]{1,6}[ /-]?[A-Z]?\d|et al|Conference|Congress|Convention|Symposium|"
                      r"Handbook|[Pp]atent|Prize|[Bb]ook\b|Code Case")


def specific_event(label: str) -> bool:
    return not RESTATES.search(label) or bool(SPECIFIC.search(label))


def keep_pair(p, v, counts):
    """-> (keep, old_key, new_key, edge_type, why)"""
    if not v:
        return False, p["old"], p["new"], None, "not in corpora"
    rel = v.get("relation")
    old, new = (p["new"], p["old"]) if v.get("reversed") else (p["old"], p["new"])
    conf = to_int(v.get("confidence")) or 0
    generic = {key(x) for x in as_list(v.get("generic"))}
    if rel not in ("renamed_to", "same_as"):
        return False, old, new, None, f"judge: {rel}"
    if conf < MIN_CONFIDENCE:
        return False, old, new, None, f"judge confidence {conf}"
    if generic & {p["old"], p["new"]}:
        return False, old, new, None, "judge: name too generic"
    return True, old, new, rel, "kept"


def cmd_write(a):
    seeds = load_seeds()
    seed_concepts = {c["id"]: c for c in seeds["concepts"]}
    seed_terms = {t["id"]: t for t in seeds["terms"]}
    seed_keys = seed_name_index(seeds)
    seed_abbrevs = {x for t in seeds["terms"] for x in t["abbrevs"]}
    seed_links = {frozenset((e["source"], e["target"])) for e in seeds["edges"]}
    cand, counts = read_json(EXP / "candidates.json"), read_json(EXP / "counts.json")
    verdicts = read_json(EXP / "verdicts.json")["verdicts"]
    names = cand["names"]

    kept, review = [], []
    for p in cand["pairs"]:
        v = verdicts.get(p["pair_id"])
        ok, old, new, rel, why = keep_pair(p, v, counts)
        if ok:
            kept.append((p, v, old, new, rel))
        ex = (counts["both_examples"].get(p["pair_id"]) or [[None, None, ""]])[0]
        review.append({"pair_id": p["pair_id"], "source": p["source"], "old": names[p["old"]]["form"],
                       "new": names[p["new"]]["form"], "kept": int(ok), "why": why,
                       "relation": (v or {}).get("relation", ""), "reversed": int(bool((v or {}).get("reversed"))),
                       "judge_confidence": (v or {}).get("confidence", ""), "judge_reason": (v or {}).get("reason", ""),
                       "votes": p["votes"], "label": p["label"], "llm_year": p["llm_year"] or "",
                       "events": " | ".join(f"{e['year']} {e['label']}" for e in p["events"][:3]),
                       **{f"docs_{c}_old": counts["names"].get(p["old"], {}).get(c, {}).get("n_docs", 0) for c in CORPORA},
                       **{f"docs_{c}_new": counts["names"].get(p["new"], {}).get(c, {}).get("n_docs", 0) for c in CORPORA},
                       "both_docs": sum(counts["both_docs"].get(p["pair_id"], {}).values()),
                       "example": ex[2], "example_year": ex[1] or "", "example_corpus": ex[0] or ""})

    # group kept pairs into concepts (connected components over names)
    parent = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for p, v, old, new, rel in kept:
        parent[find(old)] = find(new)
    groups = collections.defaultdict(list)
    for item in kept:
        groups[find(item[2])].append(item)

    out_concepts, out_events, weak = [], [], set()
    used_ids = set()
    surface_of = {k: seed_terms[tid]["surface"] for k, tid in seed_keys.items()}
    for root, items in sorted(groups.items(), key=lambda kv: -len(kv[1])):
        gkeys = {k for it in items for k in (it[2], it[3])}
        # sorted, so a tie between two expert concepts is broken the same way on every run
        attach = collections.Counter(seed_terms[seed_keys[k]]["concept_id"] for k in sorted(gkeys) if k in seed_keys)
        labels = collections.Counter(it[0]["label"] for it in items if it[0]["label"])
        if attach:
            cid = attach.most_common(1)[0][0]
            entry = {"extends": cid, "provenance": "llm"}
        else:
            label = labels.most_common(1)[0][0] if labels else names[root]["form"]
            cid = base = f"c.x.{slug(label)[:40]}"
            i = 2
            while cid in used_ids or cid in seed_concepts:
                cid, i = f"{base}_{i}", i + 1
            defs = collections.Counter(it[0]["definition"] for it in items if it[0]["definition"])
            codes = collections.Counter()
            for it in items:
                codes.update(it[0]["codes"])
            ctx = collections.Counter()
            for it in items:
                ctx.update(it[0]["context"])
            entry = {"id": cid, "label": label[:1].upper() + label[1:], "provenance": "llm",
                     "definition": defs.most_common(1)[0][0] if defs else "",
                     "taxonomy": {"primary": codes.most_common(1)[0][0] if codes else None},
                     "context": [w for w, _ in ctx.most_common(8)]}
        used_ids.add(cid)
        terms = []
        generic_flags = set()
        amb_acr = set()
        for p, v, *_ in items:
            amb_acr |= set(as_list(v.get("ambiguous_acronyms")))
            generic_flags |= {key(x) for x in as_list(v.get("generic"))}
        types = collections.Counter(it[0]["type"] for it in items if it[0].get("type"))
        ttype = types.most_common(1)[0][0] if types else "process"
        for k in sorted(gkeys, key=lambda k: names[k]["form"]):
            if k in surface_of:
                continue
            n = names[k]
            surface_of[k] = n["form"]
            acr = [x for x in n["acronyms"] if x not in seed_abbrevs and x not in amb_acr]
            weak |= set(acr)
            t = {"surface": n["form"], "lang": "en", "origin": n["origin"], "term_type": ttype,
                 "provenance": "llm", "docs": {c: counts["names"].get(k, {}).get(c, {}).get("n_docs", 0) for c in CORPORA}}
            if acr:
                t["abbrevs"] = acr
            if n["variants"]:
                t["variants"] = [x for x in n["variants"] if key(x) not in surface_of and key(x) not in gkeys][:4]
                surface_of.update({key(x): n["form"] for x in t["variants"]})
                if not t["variants"]:
                    del t["variants"]
            terms.append(t)

        rels, events = [], []
        for p, v, old, new, rel in items:
            if surface_of[old] == surface_of[new]:
                continue
            if old in seed_keys and new in seed_keys and frozenset((seed_keys[old], seed_keys[new])) in seed_links:
                continue  # the expert list already links these two names
            r = {"source": surface_of[old], "target": surface_of[new], "type": rel, "provenance": "llm",
                 "votes": p["votes"], "judge_confidence": to_int(v.get("confidence")), "pair_id": p["pair_id"],
                 "origin": p["source"], "note": str(v.get("reason", ""))[:200]}
            if rel == "renamed_to" and p["llm_year"]:
                r["year"] = p["llm_year"]
            rels.append(r)
            checks = {to_int(e.get("index")): e for e in (v.get("events") or []) if isinstance(e, dict)}
            for i, ev in enumerate(p["events"][:3]):
                c = checks.get(i + 1, {})
                if c.get("real") is True and specific_event(ev["label"]):
                    events.append({"year": to_int(c.get("year")) or ev["year"], "label": ev["label"],
                                   "detail": ev["detail"], "type": ev["type"], "votes": ev["votes"]})
        if not terms and not rels:
            continue  # nothing new: the expert list already has these names and links
        entry["terms"] = terms
        entry["relations"] = rels
        out_concepts.append(entry)
        seen_ev = set()
        for ev in sorted(events, key=lambda e: -e["votes"]):
            k = (ev["year"], key(ev["label"])[:30])
            if k in seen_ev or len(seen_ev) >= 3:
                continue
            seen_ev.add(k)
            out_events.append({"year": ev["year"], "label": ev["label"], "detail": ev["detail"],
                               "type": ev["type"], "concepts": [cid], "provenance": "llm"})

    header = ("# LLM-expanded seed list. Generated by `python -m mlp.expand write`; do not edit by hand\n"
              "# (fix entries in seeds.yaml or rerun the expansion). Method: docs/EXPANSION.md.\n"
              f"# Model: {read_json(EXP / 'proposals.json')['model']}. Every entry is unreviewed until Pawan and Brian check\n"
              "# docs/seeds_llm_review.csv. Loaded only when MLP_SEEDSETS includes 'llm'.\n")
    body = {"weak_abbrevs": sorted(weak), "events": out_events, "concepts": out_concepts}
    SEEDS_LLM.write_text(header + yaml.safe_dump(body, allow_unicode=True, sort_keys=False, width=140), encoding="utf-8")
    REVIEW_CSV.parent.mkdir(parents=True, exist_ok=True)
    with open(REVIEW_CSV, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(review[0]))
        w.writeheader()
        w.writerows(sorted(review, key=lambda r: (-r["kept"], r["source"], -r["votes"])))
    kept_rows = sorted((r for r in review if r["kept"]), key=lambda r: r["pair_id"])
    sample = random.Random(0).sample(kept_rows, min(SPOTCHECK_N, len(kept_rows)))
    cols = ["pair_id", "older_name", "newer_name", "relation", "judge_reason", "events", "example", "example_year"]
    with open(SPOTCHECK_CSV, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols + ["reviewer", "same_concept_ok", "direction_ok", "events_ok", "note"])
        w.writeheader()
        for r in sample:  # the judge's direction: "reversed" swaps the proposed old/new
            o, n = (r["new"], r["old"]) if r["reversed"] else (r["old"], r["new"])
            w.writerow({**{c: r[c] for c in cols if c in r}, "older_name": o, "newer_name": n})

    prop = read_json(EXP / "proposals.json")
    kept_ids = {p["pair_id"] for p, *_ in kept}
    funnel = collections.OrderedDict()
    for src in ("llm", "drift"):
        ps = [p for p in cand["pairs"] if (p["source"] == src or (src == "llm" and p["source"] == "llm+drift"))]
        funnel[src] = {"candidate_pairs": len(ps),
                       "in_corpora": sum(1 for p in ps if judgeable(p, counts)),
                       "fully_judged": sum(1 for p in ps if (verdicts.get(p["pair_id"]) or {}).get("stage") == "full"),
                       "judged_same_concept": sum(1 for p in ps if (verdicts.get(p["pair_id"]) or {}).get("relation") in ("renamed_to", "same_as")),
                       "kept": sum(1 for p in ps if p["pair_id"] in kept_ids)}
    stats = {"model": prop["model"], "subtopics": prop["items"], "samples_per_subtopic": prop["k"],
             "answers": len(prop["answers"]), "unparsable_answers": sum(1 for r in prop["answers"] if not r["parsed"]),
             "proposed_concepts": sum(len(r["concepts"]) for r in prop["answers"]),
             "funnel": funnel,
             "kept_pairs": len(kept), "kept_renamed_to": sum(1 for *_, rel in kept if rel == "renamed_to"),
             "new_concepts": sum(1 for c in out_concepts if "id" in c),
             "extended_seed_concepts": sum(1 for c in out_concepts if "extends" in c),
             "new_terms": sum(len(c["terms"]) for c in out_concepts), "events": len(out_events),
             "pairs_by_samples": {str(s + 1): sum(1 for p in cand["pairs"] if p["source"] != "drift" and p["samples"] and min(p["samples"]) <= s)
                                  for s in range(prop["k"])},
             "kept_by_samples": {str(s + 1): sum(1 for p, *_ in kept if p["source"] != "drift" and p["samples"] and min(p["samples"]) <= s)
                                 for s in range(prop["k"])},
             "growth": cand["growth"]}
    write_json(EXP / "expand_stats.json", stats)
    print(json.dumps({k: v for k, v in stats.items() if k != "growth"}, indent=1))


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("stage", choices=["propose", "drift", "cluster", "count", "judge", "write"])
    ap.add_argument("--llm", default="http://127.0.0.1:8011/v1")
    ap.add_argument("--k", type=int, default=K_SAMPLES)
    ap.add_argument("--workers", type=int, default=64)
    a = ap.parse_args(argv)
    {"propose": cmd_propose, "drift": cmd_drift, "cluster": cmd_cluster, "count": cmd_count,
     "judge": cmd_judge, "write": cmd_write}[a.stage](a)


if __name__ == "__main__":
    main()
