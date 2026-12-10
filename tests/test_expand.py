import textwrap

import mlp.seeds as seeds_mod
from mlp.expand import _count_doc, _init_count, keep_pair, key, taxonomy_items
from mlp.llm import parse_json


def test_key():
    assert key("Selective Laser-Melting") == "selective laser melting"
    assert key("stainless steels") == "stainless steel"
    assert key("analysis") == "analysis"
    assert key("high–entropy alloys") == "high entropy alloy"


def test_taxonomy_items():
    items = taxonomy_items()
    assert len(items) == 175
    assert items[0]["code"] == "A.1" and items[0]["name"].startswith("Mineral processing")
    assert any(i["code"] == "K.84" for i in items)


def test_parse_json():
    assert parse_json('Sure:\n```json\n{"concepts": [{"label": "a}b"}]}\n```') == {"concepts": [{"label": "a}b"}]}
    assert parse_json("no json here") is None


def test_load_llm_seeds(tmp_path, monkeypatch):
    f = tmp_path / "seeds_llm.yaml"
    f.write_text(textwrap.dedent("""
        weak_abbrevs: [EBSP]
        events:
          - {year: 1999, label: "Test event", concepts: [c.x.test], provenance: llm}
        concepts:
          - extends: c.ebsd
            provenance: llm
            terms:
              - {surface: electron backscatter patterns, lang: en, abbrevs: [EBSP], provenance: llm}
              - {surface: Electron backscatter diffraction, lang: en, provenance: llm}
            relations:
              - {source: electron backscatter patterns, target: Electron backscatter diffraction, type: renamed_to, year: 1995, provenance: llm, judge_confidence: 5}
          - id: c.x.test
            label: Test concept
            provenance: llm
            terms:
              - {surface: old test name, lang: en, provenance: llm}
              - {surface: new test name, lang: en, provenance: llm}
            relations:
              - {source: old test name, target: new test name, type: renamed_to, provenance: llm, judge_confidence: 4}
    """))
    monkeypatch.setattr(seeds_mod, "SEEDS_LLM", f)
    expert = seeds_mod.load_seeds(sets=["expert"])
    both = seeds_mod.load_seeds(sets=["expert", "llm"])
    assert len(both["concepts"]) == len(expert["concepts"]) + 1
    assert len(both["terms"]) == len(expert["terms"]) + 3
    ebsd = next(c for c in both["concepts"] if c["id"] == "c.ebsd")
    assert "t.en.electron_backscatter_patterns" in ebsd["term_ids"]
    llm_edges = [e for e in both["edges"] if e["provenance"] == "llm"]
    assert llm_edges[0]["target"] == "t.en.electron_backscatter_diffraction"
    assert len(llm_edges) == 2 and llm_edges[0]["confidence"] == 1.0 and llm_edges[1]["confidence"] == 0.8
    assert both["events"][-1]["provenance"] == "llm" and "EBSP" in both["weak_abbrevs"]


def test_count_doc():
    cand = {"names": {"selective laser melting": {"form": "selective laser melting", "acronyms": ["SLM"], "variants": []},
                      "laser powder bed fusion": {"form": "laser powder bed fusion", "acronyms": ["LPBF"], "variants": []}},
            "pairs": [{"pair_id": "p0", "old": "selective laser melting", "new": "laser powder bed fusion",
                       "context": ["laser", "powder"]}]}
    _init_count(cand)
    doc = {"title": "SLM of Ti-6Al-4V", "abstract": "We study selective laser melting. Laser powder bed fusion (LPBF), "
           "formerly selective laser melting, builds parts. LPBF is fast.", "year": 2018}
    cid, year, single, both = _count_doc(("abstracts", doc))
    assert set(single) == {"selective laser melting", "laser powder bed fusion"}
    assert both and both[0][0] == "p0" and both[0][1].startswith("Laser powder bed fusion (LPBF), formerly")
    # acronym alone, without its long form in the document, does not count
    _, _, single, _ = _count_doc(("abstracts", {"title": "SLM parts", "abstract": "laser powder", "year": 2018}))
    assert single == {}


def test_keep_pair():
    p = {"old": "a", "new": "b"}
    assert keep_pair(p, None, None)[0] is False
    assert keep_pair(p, {"relation": "related", "confidence": 5}, None)[0] is False
    assert keep_pair(p, {"relation": "renamed_to", "confidence": 3}, None)[0] is False
    ok, old, new, rel, _ = keep_pair(p, {"relation": "renamed_to", "reversed": True, "confidence": 4}, None)
    assert ok and (old, new, rel) == ("b", "a", "renamed_to")
    assert keep_pair(p, {"relation": "same_as", "confidence": 5, "generic": ["A"]}, None)[0] is False


def test_cluster_and_write(tmp_path, monkeypatch):
    import json
    import mlp.expand as ex
    monkeypatch.setattr(ex, "EXP", tmp_path)
    monkeypatch.setattr(ex, "SEEDS_LLM", tmp_path / "seeds_llm.yaml")
    monkeypatch.setattr(seeds_mod, "SEEDS_LLM", tmp_path / "seeds_llm.yaml")
    monkeypatch.setattr(ex, "REVIEW_CSV", tmp_path / "review.csv")
    monkeypatch.setattr(ex, "SPOTCHECK_CSV", tmp_path / "spotcheck.csv")
    concept = {"label": "vortex stir bonding", "type": "process", "definition": "Made-up solid-state joining.",
               "names": [{"name": "Vortex Stir Bonding", "acronyms": ["VSB"], "status": "older"},
                         {"name": "vortex stir joining", "acronyms": [], "status": "newer"}],
               "renamings": [{"old": "vortex stir bonding", "new": "Vortex stir joining", "year": 2010}],
               "events": [{"year": 1991, "label": "TWI patent", "type": "other", "detail": "Invented at TWI."}],
               "context": ["weld", "tool"], "ambiguous": [], "confidence": 4}
    ebsd = {"label": "EBSD", "names": [{"name": "electron backscatter patterns", "acronyms": ["EBSP"]},
                                       {"name": "electron backscatter diffraction", "acronyms": ["EBSD"]}],
            "renamings": [{"old": "electron backscatter patterns", "new": "electron backscatter diffraction", "year": 1998}],
            "events": [], "context": ["diffraction"]}
    answers = [{"code": "L.90", "sample": k, "parsed": True, "concepts": [concept, ebsd]} for k in range(2)]
    (tmp_path / "proposals.json").write_text(json.dumps({"model": "test", "k": 2, "items": 1, "answers": answers}))

    class A:
        pass
    ex.cmd_cluster(A())
    cand = json.loads((tmp_path / "candidates.json").read_text())
    assert len(cand["pairs"]) == 2 and cand["pairs"][0]["votes"] == 2
    p_fsw = next(p for p in cand["pairs"] if p["old"] == "vortex stir bonding")
    p_ebsd = next(p for p in cand["pairs"] if p["old"] == "electron backscatter pattern")
    assert p_ebsd["seed_terms"] == ["t.en.electron_backscatter_pattern", "t.en.electron_backscatter_diffraction"]
    many = {c: {"n_docs": 20, "by_decade": {}} for c in ("abstracts",)}
    counts = {"names": {k: many for k in cand["names"]}, "single_examples": {}, "both_docs": {},
              "both_examples": {p_fsw["pair_id"]: [["abstracts", 2001, "vortex stir bonding, or vortex stir joining"]]}}
    (tmp_path / "counts.json").write_text(json.dumps(counts))
    verdicts = {p_fsw["pair_id"]: {"relation": "renamed_to", "confidence": 5, "events": [{"index": 1, "real": True, "year": 1991}]},
                p_ebsd["pair_id"]: {"relation": "renamed_to", "confidence": 4}}
    (tmp_path / "verdicts.json").write_text(json.dumps({"model": "test", "verdicts": verdicts}))
    ex.cmd_write(A())
    both = seeds_mod.load_seeds(sets=["expert", "llm"])
    new = [c for c in both["concepts"] if c["status"] == "llm"]
    assert [c["label"] for c in new] == ["Vortex stir bonding"]
    llm_edges = [e for e in both["edges"] if e["provenance"] == "llm"]
    # the EBSD pair repeats an expert link, so only the new concept's link is added
    assert {(e["source"], e["target"]) for e in llm_edges} == {("t.en.vortex_stir_bonding", "t.en.vortex_stir_joining")}
    ev = [e for e in both["events"] if e["provenance"] == "llm"]
    assert ev and ev[0]["year"] == 1991 and ev[0]["concepts"] == [new[0]["id"]]
    assert "VSB" in both["weak_abbrevs"]


def test_specific_event():
    from mlp.expand import specific_event
    assert not specific_event("MIC terminology adoption")
    assert not specific_event("HiPIMS term popularized")
    assert not specific_event("TKD terminology adopted")
    assert specific_event("ASTM G15 terminology")
    assert specific_event("MIL-A-8625 anodic coating specification")
    assert specific_event("Soyama et al. studies")
    assert specific_event("Peled SEI model")


def test_sign_test():
    from mlp.compare import sign_test
    assert sign_test(5, 10) == 1.0
    assert abs(sign_test(0, 10) - 2 / 1024) < 1e-12
    assert sign_test(0, 0) == 1.0
