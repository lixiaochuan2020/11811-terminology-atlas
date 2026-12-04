"""Load mlp/seeds.yaml into concept nodes, term nodes and edges (see docs/SCHEMA.md)."""
import yaml

from .util import ROOT, slug

SEEDS = ROOT / "mlp" / "seeds.yaml"
EDGE_TYPES = {"renamed_to", "translation_of", "same_as", "broader", "related", "depends_on"}
ORIGINS = {"native", "native_craft", "transliteration", "calque", "acronym", "trade_name", "standard"}


def term_id(lang: str, surface: str) -> str:
    return f"t.{lang}.{slug(surface)}"


def load_seeds(path=SEEDS) -> dict:
    y = yaml.safe_load(open(path, encoding="utf-8"))
    concepts, terms, edges = [], [], []
    by_surface = {}
    for c in y["concepts"]:
        tids = []
        for t in c.get("terms", []):
            tid = term_id(t["lang"], t["surface"])
            if any(x["id"] == tid for x in terms):
                raise ValueError(f"duplicate term {tid}")
            origin = t.get("origin", "native")
            if origin not in ORIGINS:
                raise ValueError(f"{tid}: unknown origin {origin}")
            terms.append({
                "id": tid,
                "concept_id": c["id"],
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
                "provenance": "seed",
            })
            tids.append(tid)
            by_surface[t["surface"]] = tid
        concepts.append({
            "id": c["id"],
            "label": c["label"],
            "definition": c.get("definition", ""),
            "taxonomy": {"primary": c.get("taxonomy", {}).get("primary"),
                         "secondary": list(c.get("taxonomy", {}).get("secondary", []))},
            "facets": c.get("facets", {}),
            "context": [w.lower() for w in c.get("context", [])],
            "term_ids": tids,
            "status": "seed",
        })
    concept_ids = {c["id"] for c in concepts}

    def resolve(ref: str) -> str:
        if ref in concept_ids:
            return ref
        if ref in by_surface:
            return by_surface[ref]
        raise ValueError(f"relation refers to unknown term/concept: {ref!r}")

    for c in y["concepts"]:
        for r in c.get("relations", []):
            if r["type"] not in EDGE_TYPES:
                raise ValueError(f"unknown edge type {r['type']}")
            edges.append({
                "id": f"e.{len(edges) + 1}",
                "source": resolve(r["source"]),
                "target": resolve(r["target"]),
                "type": r["type"],
                "year": r.get("year"),
                "confidence": 1.0,
                "provenance": "seed",
                "evidence": [],
                "review": "unreviewed",
                "note": r.get("note"),
            })
    return {
        "concepts": concepts,
        "terms": terms,
        "edges": edges,
        "events": y.get("events", []),
        "weak_abbrevs": set(y.get("weak_abbrevs", [])),
    }


if __name__ == "__main__":
    s = load_seeds()
    print(f"{len(s['concepts'])} concepts, {len(s['terms'])} terms, {len(s['edges'])} edges, {len(s['events'])} events")
