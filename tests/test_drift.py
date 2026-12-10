from gensim.models import Word2Vec

from mlp.drift import doc_sentences, load_model, save_model, unphrase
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


def test_checkpoint_is_one_file(tmp_path, monkeypatch):
    # gensim stores arrays above sep_limit in side files named after the file it writes; the 2015-2026
    # full-text model is that large. Here every array counts as large, as for that model.
    orig = Word2Vec.save
    monkeypatch.setattr(Word2Vec, "save", lambda self, f, *a, sep_limit=1, **k: orig(self, f, *a, sep_limit=sep_limit, **k))
    sents = [["grain", "boundary", "alloy", "laser", "powder"]] * 20
    model = Word2Vec(sents, vector_size=8, min_count=1, epochs=1, workers=1, seed=1)
    path = tmp_path / "w2v_p5_x.model"
    save_model(model, path)
    assert [f.name for f in tmp_path.iterdir()] == [path.name]
    assert load_model(path).wv["alloy"].shape == (8,)


def test_unreadable_checkpoint_is_retrained(tmp_path):
    sents = [["grain", "boundary", "alloy"]] * 20
    model = Word2Vec(sents, vector_size=8, min_count=1, epochs=1, workers=1, seed=1)
    path = tmp_path / "w2v_p5_x.model"
    model.save(str(path), sep_limit=1)  # side files, as the old code wrote them
    for f in tmp_path.glob("*.npy"):
        f.unlink()
    assert load_model(path) is None
    assert load_model(tmp_path / "missing.model") is None
