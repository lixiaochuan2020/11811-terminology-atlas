from mlp.drift import doc_sentences, unphrase
from mlp.match import Matcher
from mlp.seeds import load_seeds

SEEDS = load_seeds()
M = Matcher(SEEDS)
TERMS = {t["id"]: t for t in SEEDS["terms"]}


def test_seed_mentions_become_one_token():
    doc = {"title": "Fatigue of Ti-6Al-4V parts made by selective laser melting (SLM) with powder layers", "abstract": ""}
    toks = doc_sentences(doc, M, TERMS)[0]
    assert toks.count("selective-laser-melting") == 2  # long form + acronym, merged later by unphrase
    assert "slm" not in toks


def test_unphrase_splits_and_dedupes():
    seed = {"selective-laser-melting"}
    got = unphrase(["selective-laser-melting_process", "selective-laser-melting", "selective-laser-melting", "melt_pool"], seed)
    assert got == ["selective_laser_melting", "process", "selective_laser_melting", "melt_pool"]
