"""Make a standalone copy of the site for static hosting (e.g. Cloudflare).

index.html is written in the claude.ai Artifact format (no <!doctype>/<html>/<head>/<body>;
the Artifact host adds them). Plain static hosts need that skeleton, so this script wraps it.

Usage: python3 site/tools/wrap_static.py <out_dir> [--link]
  --link  symlink assets/ and data/ instead of copying (for local preview)
"""
import os, shutil, sys

SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKELETON_HEAD = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<style>:root{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0;font:14px/1.4 system-ui,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style>
"""

def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    out = os.path.abspath(sys.argv[1])
    link = "--link" in sys.argv
    os.makedirs(out, exist_ok=True)
    src = open(os.path.join(SITE, "index.html"), encoding="utf-8").read()
    # head-ish part = everything before the first <header>; body = the rest
    i = src.find("<header")
    head, body = (src[:i], src[i:]) if i >= 0 else ("", src)
    html = SKELETON_HEAD + head + "</head>\n<body>\n" + body + "\n</body>\n</html>\n"
    with open(os.path.join(out, "index.html"), "w", encoding="utf-8") as f:
        f.write(html)
    for d in ("assets", "data"):
        dst = os.path.join(out, d)
        if os.path.islink(dst) or os.path.isfile(dst):
            os.remove(dst)
        elif os.path.isdir(dst):
            shutil.rmtree(dst)
        if link:
            os.symlink(os.path.join(SITE, d), dst)
        else:
            shutil.copytree(os.path.join(SITE, d), dst)
    print("wrote", out)

if __name__ == "__main__":
    main()
