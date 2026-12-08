"""Paths and small I/O helpers. Every write is atomic (temp file + rename) so a preempted job
never leaves a half-written file behind."""
import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent  # ~/11811
# one data directory per corpus run; MLP_DATA picks it (default: data/, the Rollett library)
DATA = Path(os.environ["MLP_DATA"]) if os.environ.get("MLP_DATA") else ROOT / "data"
DRIVE = ROOT / "drive"
SITE_DATA = ROOT / "site" / "data"


def _tmp(path: Path) -> Path:
    return path.with_name(f"{path.name}.tmp{os.getpid()}")


def atomic_write_text(path, text: str) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = _tmp(path)
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def write_json(path, obj, indent=None) -> None:
    atomic_write_text(path, json.dumps(obj, ensure_ascii=False, indent=indent))


def read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_jsonl(path, rows) -> int:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = _tmp(path)
    n = 0
    with open(tmp, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
            n += 1
    os.replace(tmp, path)
    return n


def read_jsonl(path):
    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.strip():
                yield json.loads(line)


def slug(s: str) -> str:
    """'Selective laser-melting' -> 'selective_laser_melting'; keeps CJK characters."""
    return re.sub(r"\W+", "_", s.lower()).strip("_")


DASHES = re.compile(r"[‐‑‒–—―−]")


def norm_dashes(s: str) -> str:
    """Map every Unicode dash to '-' (same length, so character offsets stay valid)."""
    return DASHES.sub("-", s)
