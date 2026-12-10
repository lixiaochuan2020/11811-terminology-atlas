"""Small client for an OpenAI-compatible vLLM server, with an on-disk answer cache.

Every answer is appended to a JSONL cache keyed by a hash of the request, so a preempted job that
reruns the same requests only sends the ones that are not cached yet.

    llm = LLM("http://127.0.0.1:8011/v1", cache="…/llm_cache.jsonl")
    out = llm.chat_many([{"messages": [...], "temperature": 0.6}, ...], workers=64)
    out[i]["content"], out[i]["reasoning"]

Standard library only, so it runs in the project venv while vLLM runs in its own.
"""
import hashlib
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor


def _key(req: dict) -> str:
    return hashlib.sha256(json.dumps(req, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:24]


class LLM:
    def __init__(self, base_url: str, model: str = None, cache: str = None, timeout: int = 1800):
        self.base = base_url.rstrip("/")
        self.timeout = timeout
        self.model = model or self._first_model()
        self.cache_path = cache
        self.cache, self._lock = {}, threading.Lock()
        if cache and os.path.exists(cache):
            with open(cache, encoding="utf-8") as f:
                for line in f:
                    try:
                        r = json.loads(line)
                    except json.JSONDecodeError:  # half-written last line after a preemption
                        continue
                    self.cache[r["key"]] = r["out"]

    def _post(self, path: str, body: dict) -> dict:
        req = urllib.request.Request(self.base + path, data=json.dumps(body).encode(),
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=self.timeout) as r:
            return json.loads(r.read())

    def _first_model(self) -> str:
        with urllib.request.urlopen(self.base + "/models", timeout=30) as r:
            return json.loads(r.read())["data"][0]["id"]

    def chat(self, messages, temperature=0.6, top_p=0.95, max_tokens=8192, extra=None, tag=None) -> dict:
        body = {"model": self.model, "messages": messages, "temperature": temperature, "top_p": top_p,
                "max_tokens": max_tokens, **(extra or {})}
        if tag is not None:  # lets identical prompts be sampled several times and cached separately
            body["seed"] = int(_key({"tag": tag}), 16) % (2 ** 31)
        k = _key(body)
        if k in self.cache:
            return self.cache[k]
        last = None
        for attempt in range(4):
            try:
                t0 = time.time()
                r = self._post("/chat/completions", body)
                msg = r["choices"][0]["message"]
                out = {"content": msg.get("content") or "",
                       "reasoning": (msg.get("reasoning_content") or msg.get("reasoning") or "")[:3000],
                       "finish": r["choices"][0].get("finish_reason"),
                       "usage": r.get("usage", {}), "seconds": round(time.time() - t0, 1)}
                break
            except (urllib.error.URLError, TimeoutError, ConnectionError, KeyError) as e:
                last = e
                time.sleep(5 * (attempt + 1))
        else:
            raise RuntimeError(f"LLM request failed 4 times: {last}")
        with self._lock:
            self.cache[k] = out
            if self.cache_path:
                with open(self.cache_path, "a", encoding="utf-8") as f:
                    f.write(json.dumps({"key": k, "out": out}, ensure_ascii=False) + "\n")
        return out

    def chat_many(self, reqs: list, workers: int = 32) -> list:
        with ThreadPoolExecutor(workers) as ex:
            return list(ex.map(lambda r: self.chat(**r), reqs))


def parse_json(text: str):
    """Pull the first JSON object or array out of a model answer (tolerates ```json fences and prose)."""
    t = text.strip()
    m = re.search(r"```(?:json)?\s*(.*?)```", t, re.S)
    if m:
        t = m.group(1).strip()
    for opener, closer in (("{", "}"), ("[", "]")):
        i = t.find(opener)
        if i < 0:
            continue
        depth, in_str, esc = 0, False, False
        for j in range(i, len(t)):
            ch = t[j]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
            elif ch == '"':
                in_str = True
            elif ch == opener:
                depth += 1
            elif ch == closer:
                depth -= 1
                if depth == 0:
                    try:
                        return json.loads(t[i:j + 1])
                    except json.JSONDecodeError:
                        break
    return None
