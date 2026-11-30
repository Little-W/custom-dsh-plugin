#!/usr/bin/env python3
"""Build the compact data files bundled with the prompt-studio plugin."""

import json
import os
import shutil
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
SOURCE = Path(os.environ.get("PROMPT_STUDIO_SOURCE", str(ROOT.parent.parent)))
DATA = ROOT / "data"


def load(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def dump(name, value):
    (DATA / name).write_text(
        json.dumps(value, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )


def build_tags():
    source = load(SOURCE / "prompt-workbench/tags_cn.json")
    rows = []
    for tag in source["tags"]:
        row = [
            tag.get("zh") or "",
            tag.get("en") or "",
            tag.get("cat") or "",
            tag.get("sub") or "",
            1 if tag.get("nsfw") else 0,
        ]
        if tag.get("app"):
            row.append(tag["app"])
        rows.append(row)
    dump("tags.json", {"version": 3, "rows": rows})


def build_styles():
    dump("styles.json", load(SOURCE / "prompt-workbench/styles.json"))


def build_chars():
    base = load(SOURCE / "prompt-workbench/chars_app.json")
    extra = load(SOURCE / "prompt-workbench/chars_extra.json")
    merged = dict(base)
    for item in extra:
        key = item.get("en")
        if not key:
            continue
        value = {k: v for k, v in item.items() if k != "en"}
        merged.setdefault(key, value)
    dump("chars.json", merged)


def frame_to_bbox(frame, width, height):
    """Convert one abs_centralized yxyx frame into top-left xyxy."""
    y1, x1, y2, x2 = frame
    return [x1 + width // 2, y1 + height // 2, x2 + width // 2, y2 + height // 2]


def convert_manga_initial():
    layouts = load(SOURCE / "ComfyUI-MOSS-MangaLayout/initial_layouts.json")
    converted = []
    for layout in layouts:
        width = layout["canvas"]["width"]
        height = layout["canvas"]["height"]
        panels = []
        for index, panel in enumerate(layout.get("panels") or [], 1):
            slots = panel.get("slots") or {}
            notes = panel.get("slotNotes") or {}
            frame = slots.get("F")
            if not frame:
                continue
            panels.append({
                "id": "panel-%d" % index,
                "role": "panel",
                "bbox": frame_to_bbox(frame, width, height),
                "desc": notes.get("F") or panel.get("position") or "",
            })
            if slots.get("S"):
                panels.append({
                    "id": "character-%d" % index,
                    "role": "character",
                    "bbox": frame_to_bbox(slots["S"], width, height),
                    "desc": notes.get("S") or "",
                })
            for key in ("TL", "T", "TR", "BR", "B", "BL", "ML", "MR"):
                if slots.get(key):
                    panels.append({
                        "id": "text-%s-%d" % (key.lower(), index),
                        "role": "text",
                        "bbox": frame_to_bbox(slots[key], width, height),
                        "desc": notes.get(key) or "",
                        "text": "",
                    })
        converted.append({
            "id": "manga-%s" % layout["id"],
            "name": layout.get("label") or layout["id"],
            "zh": layout.get("label") or layout["id"],
            "mode": "manga",
            "width": width,
            "height": height,
            "canvas": "multi_panel",
            "readingOrder": layout.get("readingOrder") or "",
            "usage": layout.get("usage") or "",
            "panels": panels,
        })
    return converted


def panel(pid, role, bbox, desc, text=None):
    item = {"id": pid, "role": role, "bbox": bbox, "desc": desc}
    if text is not None:
        item["text"] = text
    return item


def grid(width, height, cols, rows, gap=0):
    cells = []
    cell_w = (width - gap * (cols - 1)) // cols
    cell_h = (height - gap * (rows - 1)) // rows
    for row in range(rows):
        for col in range(cols):
            x1 = col * (cell_w + gap)
            y1 = row * (cell_h + gap)
            cells.append([x1, y1, x1 + cell_w, y1 + cell_h])
    return cells


def build_layouts():
    layouts = []

    cells = grid(1024, 1536, 2, 2)
    layouts.append({
        "id": "manga-4koma",
        "name": "四格漫画",
        "zh": "四格漫画",
        "mode": "manga",
        "width": 1024,
        "height": 1536,
        "canvas": "multi_panel",
        "readingOrder": "左上 → 右上 → 左下 → 右下",
        "usage": "经典四格，起承转合，每格一个动作节点。",
        "panels": [
            panel("p1", "panel", cells[0], "第一格：建立场景与人物关系。"),
            panel("p2", "panel", cells[1], "第二格：事件发生，人物作出反应。"),
            panel("p3", "panel", cells[2], "第三格：情绪或冲突升级。"),
            panel("p4", "panel", cells[3], "第四格：收束，给出可见结果。"),
        ],
    })

    cells = grid(1024, 1536, 2, 3)
    layouts.append({
        "id": "manga-6panel",
        "name": "六格分镜",
        "zh": "六格分镜",
        "mode": "manga",
        "width": 1024,
        "height": 1536,
        "canvas": "multi_panel",
        "readingOrder": "从左到右，从上到下",
        "usage": "两列三行，适合短篇叙事与连续动作。",
        "panels": [
            panel("p%d" % (index + 1), "panel", box, "第 %d 格：推进一个动作节点。" % (index + 1))
            for index, box in enumerate(cells)
        ],
    })

    cells = grid(1024, 1536, 1, 3)
    layouts.append({
        "id": "manga-webtoon",
        "name": "竖条三格",
        "zh": "竖条三格",
        "mode": "manga",
        "width": 1024,
        "height": 1536,
        "canvas": "multi_panel",
        "readingOrder": "从上到下",
        "usage": "竖向滚动阅读，适合手机端条漫。",
        "panels": [
            panel("p1", "panel", cells[0], "上格：交代环境与人物站位。"),
            panel("p2", "panel", cells[1], "中格：动作或情绪的核心瞬间。"),
            panel("p3", "panel", cells[2], "下格：结果与留白。"),
        ],
    })

    layouts.append({
        "id": "manga-splash",
        "name": "大格开场",
        "zh": "大格开场",
        "mode": "manga",
        "width": 1024,
        "height": 1536,
        "canvas": "multi_panel",
        "readingOrder": "上格 → 左下 → 右下",
        "usage": "上方整幅建立镜头，下方两格承接细节。",
        "panels": [
            panel("p1", "panel", [0, 0, 1024, 960], "上格：整幅建立镜头，人物占画面七成以上。"),
            panel("p2", "panel", [0, 960, 512, 1536], "左下：手部或道具特写。"),
            panel("p3", "panel", [512, 960, 1024, 1536], "右下：表情反应。"),
        ],
    })

    layouts.append({
        "id": "manga-dialogue",
        "name": "对白双格",
        "zh": "对白双格",
        "mode": "manga",
        "width": 1024,
        "height": 1536,
        "canvas": "multi_panel",
        "readingOrder": "上格 → 下格",
        "usage": "上下两格，各带一个对白气泡，适合双人对话。",
        "panels": [
            panel("p1", "panel", [0, 0, 1024, 820], "上格：人物 A 说话，中景。"),
            panel("b1", "bubble", [96, 96, 560, 260], "人物 A 的对白气泡。", ""),
            panel("p2", "panel", [0, 820, 1024, 1536], "下格：人物 B 回应，近景。"),
            panel("b2", "bubble", [464, 940, 928, 1104], "人物 B 的对白气泡。", ""),
        ],
    })

    layouts.extend(convert_manga_initial())

    layouts.append({
        "id": "poster-portrait",
        "name": "竖版人物海报",
        "zh": "竖版人物海报",
        "mode": "poster",
        "width": 1024,
        "height": 1536,
        "canvas": "single",
        "readingOrder": "标题 → 人物 → 副标题",
        "usage": "上方主标题，中部人物，下方副标题与署名。",
        "panels": [
            panel("title", "text", [96, 64, 928, 224], "主标题文字区。", ""),
            panel("character", "character", [128, 224, 896, 1320], "主体人物，半身或全身。"),
            panel("subtitle", "text", [160, 1360, 864, 1472], "副标题或标语。", ""),
        ],
    })

    layouts.append({
        "id": "poster-landscape",
        "name": "横版人物海报",
        "zh": "横版人物海报",
        "mode": "poster",
        "width": 1536,
        "height": 1024,
        "canvas": "single",
        "readingOrder": "标题 → 人物 → 副标题",
        "usage": "左侧标题与文案，右侧人物，适合横幅与封面。",
        "panels": [
            panel("title", "text", [80, 160, 620, 360], "主标题文字区。", ""),
            panel("subtitle", "text", [80, 420, 560, 560], "副标题或说明文字。", ""),
            panel("character", "character", [640, 96, 1488, 1000], "主体人物，视线朝向标题。"),
        ],
    })

    layouts.append({
        "id": "illustration-single",
        "name": "单人物插画",
        "zh": "单人物插画",
        "mode": "illustration",
        "width": 1024,
        "height": 1536,
        "canvas": "single",
        "readingOrder": "单幅",
        "usage": "单人物立绘或半身插画，画面重心在中线略偏。",
        "panels": [
            panel("character", "character", [144, 128, 880, 1440], "单人物主体，避免中线死区。"),
        ],
    })

    layouts.append({
        "id": "illustration-duo",
        "name": "双人物插画",
        "zh": "双人物插画",
        "mode": "illustration",
        "width": 1536,
        "height": 1024,
        "canvas": "single",
        "readingOrder": "左 → 右",
        "usage": "左右双人，明确互动与前后层次。",
        "panels": [
            panel("character-a", "character", [64, 128, 736, 992], "左侧人物。"),
            panel("character-b", "character", [800, 128, 1472, 992], "右侧人物。"),
        ],
    })

    layouts.append({
        "id": "illustration-scene",
        "name": "人物场景插画",
        "zh": "人物场景插画",
        "mode": "illustration",
        "width": 1536,
        "height": 1024,
        "canvas": "single",
        "readingOrder": "人物 → 环境",
        "usage": "人物与场景分框描述，环境参与叙事。",
        "panels": [
            panel("character", "character", [160, 160, 880, 1000], "主体人物。"),
            panel("environment", "object", [880, 0, 1536, 1024], "环境与道具，承接人物动作。"),
        ],
    })

    layouts.append({
        "id": "cover-magazine",
        "name": "杂志封面",
        "zh": "杂志封面",
        "mode": "poster",
        "width": 1024,
        "height": 1536,
        "canvas": "single",
        "readingOrder": "刊头 → 人物 → 封面条目",
        "usage": "刊头、人物、若干封面条目，文字区各自独立。",
        "panels": [
            panel("masthead", "text", [64, 48, 960, 208], "刊名文字区。", ""),
            panel("character", "character", [160, 208, 864, 1200], "封面人物。"),
            panel("line-1", "text", [64, 1220, 520, 1320], "封面条目一。", ""),
            panel("line-2", "text", [64, 1340, 520, 1440], "封面条目二。", ""),
        ],
    })

    dump("layouts.json", layouts)


GUIDE = {
    "title": "提示词工坊",
    "dimensions": [
        {"key": "moment", "zh": "瞬间", "en": "Moment", "hint": "先确定最有张力的一瞬，不写连续剧情。"},
        {"key": "value", "zh": "明度", "en": "Value", "hint": "先分明暗层次，再谈色彩。"},
        {"key": "light", "zh": "光", "en": "Light", "hint": "方向、质感、色温三件事写清楚。"},
        {"key": "space", "zh": "空间", "en": "Space", "hint": "机位、景别、前后景与遮挡关系。"},
        {"key": "color", "zh": "色彩", "en": "Color", "hint": "主色、辅色、点缀色与色彩分级。"},
        {"key": "material", "zh": "材质", "en": "Material", "hint": "皮肤、布料、金属、水面的受光差异。"},
        {"key": "finish", "zh": "收尾", "en": "Finish", "hint": "颗粒、锐度、景深与整体质感。"},
    ],
    "checks": [
        "画布宽高是否均为 16 的倍数",
        "草稿是否使用 abs 与 xyxy",
        "每个 bbox 是否在画布内且面积为正",
        "summary.canvas 是否为 single、multi_panel 或 collage",
        "items 是否为非空平铺数组",
        "每个 label 是否在 character、object、text 之内",
        "文字项是否携带真实文字",
        "人物是否避开中线死区",
        "是否在提示词外标明画幅尺寸",
        "同一人物是否只在一处描述",
        "手部是否写明左右手、掌心朝向、拇指位置与腕部来向",
        "多人同格是否明确动作归属",
        "负向提示词是否与正向冲突",
    ],
    "targets": [
        {"key": "MOSS", "zh": "MOSS", "note": "布局与文字排版优先，支持分格与 bbox。"},
        {"key": "WAI", "zh": "WAI / Illustrious", "note": "标签串，质量词前置，负向完整。"},
        {"key": "Pony", "zh": "Pony", "note": "score 系列质量词，负向精简。"},
        {"key": "Anima", "zh": "Anima", "note": "very_aesthetic 质量词，适合动画风格。"},
        {"key": "Krea", "zh": "Krea 2", "note": "自然语言描述，负向基本无效。"},
    ],
}


def main():
    DATA.mkdir(parents=True, exist_ok=True)
    build_tags()
    build_styles()
    build_chars()
    build_layouts()
    dump("guide.json", GUIDE)
    for path in sorted(DATA.iterdir()):
        print("%-16s %10d bytes" % (path.name, path.stat().st_size))


if __name__ == "__main__":
    main()
