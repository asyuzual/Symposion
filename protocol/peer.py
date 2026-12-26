#!/usr/bin/env python3
"""Offline recording. Never read a path supplied in a request."""
import json
from pathlib import Path
import re
import sys

SAMPLE = json.loads(Path(__file__).with_name("example.json").read_text(encoding="utf-8"))
KEYS = {"v", "id", "goal", "task", "checks", "to", "files", "sources", "inputs"}


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def text(value):
    return isinstance(value, str) and value.strip()


def valid_id(value):
    return (text(value) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}", value)
            and not value.endswith("."))


def valid_check(pair):
    return (isinstance(pair, list) and len(pair) == 2 and type(pair[0]) is int
            and 1 <= pair[0] <= 24 and text(pair[1])
            and "\0" not in pair[1] and len(pair[1]) <= 320)


def replay(f):
    if not isinstance(f, dict) or type(f.get("v")) is not int:
        return {"error": "invalid"}
    if f["v"] != 1:
        return {"error": "unsupported"}
    checks = f.get("checks")
    if (f.keys() - KEYS or not valid_id(f.get("id")) or not text(f.get("goal"))
            or not text(f.get("task")) or "files" in f and "sources" in f
            or "to" in f and (not valid_id(f["to"]) or f["to"] == f["id"])
            or not isinstance(checks, list) or not 1 <= len(checks) <= 24
            or not all(map(valid_check, checks))):
        return {"error": "invalid"}
    if (any(f[key] != SAMPLE[key] for key in ("goal", "task", "checks"))
            or {"files", "sources", "inputs"} & f.keys()):
        return {"error": "unsupported"}

    result = {
        "s": "小舟的资料样例",
        "b": encode({"status": 200, "data": {"name": "小舟"}}),
        "g": "固定样例，未查询真实服务。",
    }
    if "to" in f:
        result["q"] = "请核对状态码和姓名。"
    return result


reply = {"error": "invalid"}
try:
    line = re.sub(r"\r?\n\Z", "", sys.stdin.buffer.read().decode("utf-8"))
    if "\r" not in line and "\n" not in line:
        reply = replay(json.loads(line))
except (ValueError, RecursionError):
    pass
sys.stdout.buffer.write((encode(reply) + "\n").encode("utf-8"))
