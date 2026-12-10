# How the 3D terminology atlas is built

The atlas is the start view of the website (`#space`). Every concept and every name is a floating tag. Links between them are lines. Click a tag and its card opens.

## Data flow

```
a corpus (.bib, optional full-text zip) + mlp/seeds.yaml
  → mlp/ pipeline (ingest → match → series → drift → export)
  → site/data/<corpus>/*.json, listed in site/data/corpora.json
  → site/assets/app.js    (router; loads the JSON)
  → site/assets/space.js  (the 3D view, loaded only when #space opens)
```

Each corpus has its own folder (`rollett`, `abstracts`, `fulltext`); the picker in the top bar switches between them and reloads the same views.

| File (in `site/data/<corpus>/`) | What the atlas takes from it |
|---|---|
| `concepts.json` | concepts (expert and LLM-added): label, taxonomy code, definition, paper count, renaming test results |
| `terms.json` | 110 names: papers per year, share, first/peak year, earliest examples |
| `edges.json` | 90 links (renamed to, translation of, same as, …) and papers that mention both names |
| `meta.json` | corpus name and size, and the 6 naming events (year, label, concepts) |

[`docs/SCHEMA.md`](SCHEMA.md) lists every field.

## The scene (`site/assets/space.js`)

There is no build step. three.js 0.170 is imported as an ES module from jsDelivr. d3 7.9 comes from cdnjs and draws the small charts inside the cards.

- **Tags** (`drawTag`, [space.js:139](../site/assets/space.js#L139)): each tag is a sprite with a canvas texture. Height is `3.1 + 1.45 · log10(1 + papers)`; concepts have a fixed size. Style:
  - Filled tags are concepts and outlined tags are names.
  - Blue outlines are English names and orange outlines are Chinese names.
  - A dashed outline means the name has no counts yet.
- **Links** (`linkBase`, `updateLinkGeometry`, [space.js:479](../site/assets/space.js#L479)): a "renamed to" link is a tube with glowing dots moving from the old name to the new one. Other links are curved lines.
- **Cloud layout** (`layoutCloud`, [space.js:212](../site/assets/space.js#L212)): concepts sit on a spherical spiral. Then 360 relaxation steps run: tags push each other apart, springs pull names to their concept, and a radial pull keeps the cloud round.
- **Timeline layout** (`layoutTime`, [space.js:276](../site/assets/space.js#L276)): x is the year a name first appears, and years before 1980 are drawn closer together. Each concept gets its own lane, and Chinese names sit on a layer behind the English ones. Naming events are translucent gates (`buildGates`, [space.js:400](../site/assets/space.js#L400)). Switching layouts morphs every tag from one position to the other.
- **Camera** (`applyCamera`, `flyToNode`, [space.js:805](../site/assets/space.js#L805)):
  - Controls are custom orbit controls: drag to turn, right-drag or shift-drag to pan, wheel or pinch to zoom.
  - `flyToNode` flies in until the tag fits beside the card.
  - `camera.setViewOffset` shifts the picture when the card or the panel covers part of the screen.
- **Picking** (`pickAt`, [space.js:955](../site/assets/space.js#L955)): raycasting on the sprites. A click calls `select` and opens the card.
- **Card** (`cardFor`, [space.js:699](../site/assets/space.js#L699)):
  - Name card: papers, first year and peak year; bars of papers per year with dashed event years (`yearsChart`); and the renaming block (`h1Block`, `shareChart`), which shows the switch year, its gap to the nearest event, and the new name's share curve.
  - Concept card: taxonomy code, definition, the renamings that were tested, and every name with its paper count.
- **Theme** (`readPalette`, [space.js:74](../site/assets/space.js#L74)): colors come from CSS variables, and all tag textures are redrawn when light or dark mode changes.

## Run it locally

`site/index.html` is written for the claude.ai Artifact host, which supplies `<html>`/`<head>`/`<body>`. `wrap_static.py` adds that skeleton:

```bash
python3 site/tools/wrap_static.py /tmp/atlas --link
python3 -m http.server -d /tmp/atlas 8000
# open http://localhost:8000/#space
```

You need an internet connection for three.js, d3 and the web fonts.

## Change what it shows

1. Edit `mlp/seeds.yaml` to add or fix concepts, names, links or events.
2. Rerun the pipeline. See the README; it needs the corpus files from the team Drive.
3. Copy the exported JSON into `site/data/<corpus>/`, run `python -m mlp.site_index`, and reload the page.
