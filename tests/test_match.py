import textwrap

from mlp.match import Matcher
from mlp.seeds import load_seeds

M = Matcher(load_seeds())


def found(title="", abstract=""):
    return {m["term_id"] for m in M.match_doc({"title": title, "abstract": abstract})}


def test_long_form_and_acronym():
    got = found("Fatigue of Ti-6Al-4V made by selective laser melting (SLM)")
    assert "t.en.selective_laser_melting" in got


def test_acronym_needs_context():
    assert "t.en.selective_laser_melting" not in found("An SLM device for holographic optics")
    assert "t.en.selective_laser_melting" in found("Porosity in SLM parts", "Powder layers were melted by a laser.")


def test_hyphen_and_dash_insensitive():
    assert "t.en.laser_powder_bed_fusion" in found("Defects in laser powder-bed fusion")
    assert "t.en.laser_powder_bed_fusion" in found("Defects in laser powder–bed fusion")


def test_plural():
    assert "t.en.metallic_glass" in found("Shear bands in metallic glasses")
    assert "t.en.high_entropy_alloy" in found("Creep of high entropy alloys")


def test_weak_acronym_needs_long_form():
    # 'APT' alone is ambiguous even with a context word
    assert "t.en.atom_probe_tomography" not in found("APT study of clusters in an Al alloy")
    assert "t.en.atom_probe_tomography" in found("Clusters in Al", "Atom probe tomography (APT) shows clusters.")


def test_needs_context_term():
    assert "t.en.texture" not in found("Surface texture of a polymer coating")
    assert "t.en.texture" in found("Rolling texture and recrystallization in copper")


def test_chinese_substring(tmp_path):
    # the expert list is English-only since 2026-12, so the Chinese matcher is tested on its own list
    f = tmp_path / "zh.yaml"
    f.write_text(textwrap.dedent("""
        concepts:
          - {id: c.lpbf, label: LPBF, terms: [{surface: 选区激光熔化, lang: zh}]}
          - {id: c.mart, label: Martensite, terms: [{surface: 马氏体, lang: zh}]}
          - {id: c.temper, label: Tempering, terms: [{surface: 回火, lang: zh}]}
    """))
    m = Matcher(load_seeds(path=f, sets=["expert"]))
    zh = lambda title: {x["term_id"] for x in m.match_doc({"title": title, "abstract": ""})}
    assert "t.zh.选区激光熔化" in zh("采用选区激光熔化技术制备钛合金")
    assert {"t.zh.马氏体", "t.zh.回火"} <= zh("板条马氏体的回火行为")


def test_longest_match_wins():
    got = found("Electron beam selective melting of TiAl powder layers")
    assert "t.en.electron_beam_selective_melting" in got


def test_term_level_context():
    assert "t.en.laser_beam_melting" not in found("Surface hardening of steel by laser beam melting")
    assert "t.en.laser_beam_melting" in found("Laser beam melting of Ti powder layers")
