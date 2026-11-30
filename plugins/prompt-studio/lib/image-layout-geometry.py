import json
import sys
import warnings
from PIL import Image, ImageDraw, ImageFont, ImageOps

Image.MAX_IMAGE_PIXELS = 16777216
warnings.simplefilter('error', Image.DecompressionBombWarning)

with Image.open(sys.argv[1]) as source:
    if source.format not in ('PNG', 'JPEG', 'WEBP') or source.width * source.height > 16777216:
        raise ValueError('Unsupported image')
    orientation = source.getexif().get(274, 1)
    source.load()
    image = ImageOps.exif_transpose(source).convert('RGBA')
    width, height = image.size

if len(sys.argv) == 2:
    print(json.dumps({'width': width, 'height': height, 'orientation': orientation, 'aspectRatio': width / height,
                      'grid': {'columns': 4, 'rows': 4}}))
else:
    with open(sys.argv[2], encoding='utf-8') as f:
        regions = json.load(f)
    draw = ImageDraw.Draw(image)
    colors = {'character': '#ff4664', 'object': '#00e1ff', 'text': '#ffe234'}
    try:
        font = ImageFont.truetype('DejaVuSans-Bold.ttf', max(12, round(width / 32)))
    except OSError:
        font = ImageFont.load_default()
    for index, region in enumerate(regions):
        x1, y1, x2, y2 = region['imageBbox']
        color = colors[region['label']]
        draw.rectangle((round(x1), round(y1), round(x2), round(y2)), outline=color, width=max(2, round(width / 300)))
        x, y = round(x1) + 2, round(y1) + 2
        text = str(index + 1)
        bounds = draw.textbbox((x, y), text, font=font, stroke_width=1)
        draw.rectangle((bounds[0] - 2, bounds[1] - 2, bounds[2] + 2, bounds[3] + 2), fill='black')
        draw.text((x, y), text, font=font, fill=color, stroke_width=1, stroke_fill='black')
    image.save(sys.argv[3], 'PNG')
