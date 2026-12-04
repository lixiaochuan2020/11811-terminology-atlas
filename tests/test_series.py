from mlp.series import h1_pair, snippet

EVENTS = [{"year": 2015, "label": "std", "concepts": ["c.x"]}]


def test_h1_detects_switch():
    old = {y: 20 for y in range(2000, 2016)}
    new = {y: 20 for y in range(2016, 2026)}
    r = h1_pair(old, new, EVENTS, "c.x")
    assert 2015 <= r["crossover_year"] <= 2017
    assert 2014 <= r["change_year"] <= 2017
    assert r["nearest_event"]["year"] == 2015
    assert r["testable"]


def test_h1_no_event_for_other_concept():
    old = {y: 20 for y in range(2000, 2016)}
    new = {y: 20 for y in range(2016, 2026)}
    assert h1_pair(old, new, EVENTS, "c.other")["nearest_event"] is None


def test_snippet_escapes_html():
    s = snippet("a <b> selective laser melting c", 6, 29)
    assert "<mark>selective laser melting</mark>" in s and "&lt;b&gt;" in s
