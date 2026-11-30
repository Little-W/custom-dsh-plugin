"""Bundle the user's MOSS manga compiler and its skill references."""
from pathlib import Path
import os
import shutil

plugin = Path(__file__).resolve().parent.parent
source = Path(os.environ.get("MOSS_MANGA_SOURCE", str(plugin.parent / "ComfyUI-MOSS-MangaLayout")))
compiler = plugin / "lib" / "moss-manga"
references = plugin / "data" / "moss-manga-skill"
compiler.mkdir(parents=True, exist_ok=True)
references.mkdir(parents=True, exist_ok=True)
for name in ("instructions.py", "layout.py", "layout_schema.py", "geometry.py"):
    shutil.copyfile(source / name, compiler / name)
skill = source / "skills" / "moss-comic-reference-layout"
for name in ("SKILL.md", "references/layout-rules.md", "references/node-contract.md"):
    target = references / name
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(skill / name, target)
