from mlp.ingest_corpus import norm_doi, xml_body

STRUCTURED = """<full-text-retrieval-response><coredata><prism:doi>10.1016/J.X.2020.1</prism:doi></coredata>
<originalText><xocs:doc><head><ce:abstract><ce:simple-para>Abstract text.</ce:simple-para></ce:abstract></head>
<body><ce:sections><ce:section><ce:label>1</ce:label><ce:section-title>Introduction</ce:section-title>
<ce:para>Selective laser melting (SLM) <ce:cross-ref refid="b1">[1]</ce:cross-ref> uses
<mml:math><mml:mi>x</mml:mi></mml:math> powder &amp; a laser.</ce:para></ce:section></ce:sections></body>
<tail><ce:bibliography>Ref list</ce:bibliography></tail></xocs:doc></originalText></full-text-retrieval-response>"""

OCR = """<full-text-retrieval-response><originalText><xocs:doc><xocs:rawtext>ON THE PROPAGATION OF
stress-  corrosion cracks. Electro-  chemically   driven.</xocs:rawtext></xocs:doc></originalText>
</full-text-retrieval-response>"""


def test_structured_body():
    kind, text = xml_body(STRUCTURED)
    assert kind == "xml"
    assert text.startswith("Introduction. Selective laser melting (SLM)")
    assert "[1]" not in text and "Ref list" not in text and "Abstract text" not in text
    assert "powder & a laser" in text


def test_ocr_body():
    kind, text = xml_body(OCR)
    assert kind == "ocr"
    assert "stress-corrosion cracks" in text and "Electro-chemically driven" in text


def test_norm_doi():
    assert norm_doi("https://doi.org/10.1016/J.X.2020.1 ") == "10.1016/j.x.2020.1"
