const typographyPattern = /(?:^|\s)Typography: (left|center|right)-aligned text(?:; (vertical|horizontal) writing)?(?:; font (?:style|family): ("(?:[^"\\]|\\.)*"))?(?:; original font: ("(?:[^"\\]|\\.)*"))?\./g;

export const TEXT_STYLE_PRESETS = [
  { label: "黑体", value: "Chinese Heiti-style lettering, sans-serif Chinese characters with clean, even strokes" },
  { label: "宋体", value: "Chinese Songti-style lettering, thin horizontal strokes, thick vertical strokes, triangular serifs" },
  { label: "楷体", value: "Chinese Kaiti-style lettering, regular script with graceful brush-inspired strokes" },
  { label: "仿宋体", value: "Chinese Fangsong-style lettering, slender strokes with subtle contrast and restrained serifs" },
  { label: "隶书", value: "Chinese Lishu-style lettering, clerical script with broad flat characters and flared horizontal strokes" },
  { label: "圆体", value: "rounded Chinese sans-serif lettering, soft rounded stroke ends and uniform stroke weight" },
  { label: "简洁无衬线", value: "clean sans-serif lettering, uniform strokes" },
  { label: "典雅衬线", value: "elegant serif lettering, refined contrast in strokes" },
  { label: "粗体海报字", value: "bold display lettering, thick strokes, strong visual impact" },
  { label: "手写字体", value: "handwritten lettering, natural irregular strokes" },
  { label: "毛笔书法", value: "brush calligraphy, expressive ink strokes" },
  { label: "霓虹灯字", value: "neon lettering, glowing tubes, luminous edges" },
  { label: "像素字体", value: "pixel-art lettering, crisp square pixels" },
];

export function textTypography(panel) {
  return {
    textAlign: ["left", "center", "right"].includes(panel?.textAlign) ? panel.textAlign : "center",
    writingMode: panel?.writingMode === "vertical" ? "vertical" : "horizontal",
    fontFamily: typeof panel?.fontFamily === "string" ? panel.fontFamily : "",
  };
}

export function typographyDescription(panel, fontStyle) {
  const { textAlign, writingMode, fontFamily } = textTypography(panel);
  const direction = writingMode === "vertical" ? "; vertical writing" : "";
  const font = fontStyle !== undefined ? fontStyle : fontFamily;
  return `Typography: ${textAlign}-aligned text${direction}${font ? `; font style: ${JSON.stringify(font)}` : ""}.`;
}

export function extractTypography(caption) {
  let found;
  const desc = caption.replace(typographyPattern, (match, textAlign, writingMode, font, original) => {
    try {
      found = { textAlign, writingMode: writingMode || "horizontal", fontFamily: original ? JSON.parse(original) : font ? JSON.parse(font) : "" };
      return "";
    } catch { return match; }
  }).trim();
  return { desc: desc || caption, ...(found || { textAlign: "center", writingMode: "horizontal", fontFamily: "" }) };
}
