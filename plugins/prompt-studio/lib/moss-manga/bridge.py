"""Expose the bundled MOSS manga node's instruction and compiler functions."""
import json
import sys

from instructions import format_instructions
from layout import compile_layout

payload = json.load(sys.stdin)
if payload["action"] == "instructions":
    result = format_instructions(payload["layout"])
elif payload["action"] == "compile":
    result = compile_layout(json.dumps(payload["content"], ensure_ascii=False), payload["layout"])
else:
    raise ValueError("Unknown action")
json.dump({"result": result}, sys.stdout, ensure_ascii=False)
