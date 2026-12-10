"""Load the seed list into concept nodes, term nodes and edges (see docs/SCHEMA.md).

Seed sets, chosen with MLP_SEEDSETS (comma-separated, default "expert"):
  expert  mlp/seeds.yaml, written by hand (provenance "seed"); MLP_SEEDS_FILE picks another expert list,
          e.g. mlp/seeds_77.yaml
  llm     mlp/seeds_llm.yaml, written by `python -m mlp.expand write` (provenance "llm"); its concepts either
          are new or `extends:` an expert concept, adding names and relations to it
"""
import os
from pathlib import Path

import yaml

from .util import ROOT, slug

SEEDS = Path(os.environ.get("MLP_SEEDS_FILE") or ROOT / "mlp" / "seeds.yaml")
SEEDS_LLM = ROOT / "mlp" / "seeds_llm.yaml"
EDGE_TYPES = {"renamed_to", "translation_of", "same_as", "broader", "related", "depends_on"}
ORIGINS = {"native", "native_craft", "transliteration", "calque", "acronym", "trade_name", "standard"}


def term_id(lang: str, surface: str) -> str:
    return f"t.{lang}.{slug(surface)}"


def seed_sets() -> list:
    return [s.strip() for s in os.environ.get("MLP_SEEDSETS", "expert").split(",") if s.strip()]


def load_seeds(path=SEEDS, sets=None) -> dict:
    sets = sets or seed_sets()
    files = []
    if "expert" in sets:
        files.append(("seed", yaml.safe_load(open(path, encoding="utf-8"))))
    if "llm" in sets and SEEDS_LLM.exists():
        files.append(("llm", yaml.safe_load(open(SEEDS_LLM, encoding="utf-8"))))
    concepts, terms, edges, events, weak = [], [], [], [], set()
    by_surface, term_ids, concept_by_id = {}, set(), {}

    for prov, y in files:
        weak |= set(y.get("weak_abbrevs") or [])
        events += [{**e, "provenance": e.get("provenance", prov)} for e in y.get("events") or []]
        for c in y.get("concepts") or []:
            if "extends" in c:
                if c["extends"] not in concept_by_id:
                    raise ValueError(f"{c['extends']}: extended concept not found")
                node = concept_by_id[c["extends"]]
            else:
                node = {
                    "id": c["id"],
                    "label": c["label"],
                    "definition": c.get("definition", ""),
                    "taxonomy": {"primary": (c.get("taxonomy") or {}).get("primary"),
                                 "secondary": list((c.get("taxonomy") or {}).get("secondary", []))},
                    "facets": c.get("facets", {}),
                    "context": [w.lower() for w in c.get("context", [])],
                    "term_ids": [],
                    "status": c.get("provenance", prov),
                }
                if node["id"] in concept_by_id:
                    raise ValueError(f"duplicate concept {node['id']}")
                concepts.append(node)
                concept_by_id[node["id"]] = node
            for t in c.get("terms") or []:
                tid = term_id(t["lang"], t["surface"])
                if tid in term_ids:
                    if prov == "seed":
                        raise ValueError(f"duplicate term {tid}")
                    by_surface.setdefault(t["surface"], tid)  # relations may use the LLM's spelling
                    continue  # the LLM list repeats a name the expert list has
                origin = t.get("origin", "native")
                if origin not in ORIGINS:
                    raise ValueError(f"{tid}: unknown origin {origin}")
                terms.append({
                    "id": tid,
                    "concept_id": node["id"],
                    "surface": t["surface"],
                    "variants": list(t.get("variants", [])),
                    "abbrevs": list(t.get("abbrevs", [])),
                    "lang": t["lang"],
                    "romanization": t.get("romanization"),
                    "gloss_en": t.get("gloss_en"),
                    "term_type": t.get("term_type", "process"),
                    "origin": origin,
                    "needs_context": bool(t.get("needs_context", False)),
                    "context": [w.lower() for w in t.get("context", [])],
                    "provenance": t.get("provenance", prov),
                })
                term_ids.add(tid)
                node["term_ids"].append(tid)
                by_surface.setdefault(t["surface"], tid)

    def resolve(ref: str) -> str:
        if ref in concept_by_id:
            return ref
        if ref in by_surface:
            return by_surface[ref]
        raise ValueError(f"relation refers to unknown term/concept: {ref!r}")

    for prov, y in files:
        for c in y.get("concepts") or []:
            for r in c.get("relations") or []:
                if r["type"] not in EDGE_TYPES:
                    raise ValueError(f"unknown edge type {r['type']}")
                p = r.get("provenance", prov)
                jc = r.get("judge_confidence")
                edges.append({
                    "id": f"e.{len(edges) + 1}",
                    "source": resolve(r["source"]),
                    "target": resolve(r["target"]),
                    "type": r["type"],
                    "year": r.get("year"),
                    "confidence": round(jc / 5, 2) if (p == "llm" and jc) else 1.0,
                    "provenance": p,
                    "evidence": [],
                    "review": "unreviewed",
                    "note": r.get("note"),
                })
    return {
        "concepts": concepts,
        "terms": terms,
        "edges": edges,
        "events": events,
        "weak_abbrevs": weak,
        "sets": sets,
    }


if __name__ == "__main__":
    s = load_seeds()
    print(f"sets {s['sets']}: {len(s['concepts'])} concepts, {len(s['terms'])} terms, {len(s['edges'])} edges, "
          f"{len(s['events'])} events")
