"""מדבקת Brother QL-800/820: גליל רציף 62 מ״מ, תווית 120×62 מ״מ לרוחב (כמו WH_LABEL_TEMPLATE_1.lbx), 300dpi.

התווית מצוירת לרוחב (1417×720) ומסובבת לכיוון הגליל. משמאל QR קצר של המיכל (קוד, פקע, מק״ט, כמות)
(המטריצה מגיעה מוכנה מהשרת, box-qr.ts, כך שאין צורך בספריית QR בפייתון), ומימין השורות של התבנית.
"""
import json
import os
import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

DPI_MM = 300 / 25.4
TAPE = 720  # 90 בתים בשורת רסטר = 720 נקודות, רוחב גליל 62 מ״מ
LENGTH = round(120 * DPI_MM)  # אורך התווית: 120 מ״מ

FONT_CANDIDATES = [
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
    ("C:/Windows/Fonts/arial.ttf", "C:/Windows/Fonts/arialbd.ttf"),
    ("/Library/Fonts/Arial.ttf", "/Library/Fonts/Arial Bold.ttf"),
]


def fonts():
    for regular, bold in FONT_CANDIDATES:
        if os.path.exists(regular) and os.path.exists(bold):
            return regular, bold
    raise FileNotFoundError("לא נמצא גופן עם עברית (DejaVu או Arial)")


FONT, FONT_B = fonts()


def mm(value: float) -> int:
    return round(value * DPI_MM)


def rtl(text: str) -> str:
    """Pillow בלי libraqm מצייר משמאל לימין: הופכים קטעים בעברית ומשאירים מספרים ולטינית כמו שהם."""
    parts = re.findall(r"[\u0590-\u05FF\s״׳\"'.,:·\-]*[\u0590-\u05FF][\u0590-\u05FF\s״׳\"'.,:·\-]*|[^\u0590-\u05FF]+", text)
    out = []
    for part in reversed(parts):
        out.append(part[::-1] if re.search(r"[\u0590-\u05FF]", part) else part)
    return "".join(out)


def code39(draw: ImageDraw.ImageDraw, value: str, box: tuple[int, int, int, int]) -> None:
    patterns = {
        "0": "nnnwwnwnn", "1": "wnnwnnnnw", "2": "nnwwnnnnw", "3": "wnwwnnnnn", "4": "nnnwwnnnw",
        "5": "wnnwwnnnn", "6": "nnwwwnnnn", "7": "nnnwnnwnw", "8": "wnnwnnwnn", "9": "nnwwnnwnn",
        "A": "wnnnnwnnw", "B": "nnwnnwnnw", "C": "wnwnnwnnn", "D": "nnnnwwnnw", "E": "wnnnwwnnn",
        "F": "nnwnwwnnn", "G": "nnnnnwwnw", "H": "wnnnnwwnn", "I": "nnwnnwwnn", "J": "nnnnwwwnn",
        "K": "wnnnnnnww", "L": "nnwnnnnww", "M": "wnwnnnnwn", "N": "nnnnwnnww", "O": "wnnnwnnwn",
        "P": "nnwnwnnwn", "Q": "nnnnnnwww", "R": "wnnnnnwwn", "S": "nnwnnnwwn", "T": "nnnnwnwwn",
        "U": "wwnnnnnnw", "V": "nwwnnnnnw", "W": "wwwnnnnnn", "X": "nwnnwnnnw", "Y": "wwnnwnnnn",
        "Z": "nwwnwnnnn", "-": "nwnnnnwnw", ".": "wwnnnnwnn", " ": "nwwnnnwnn", "*": "nwnnwnwnn",
    }
    left, top, right, bottom = box
    modules = []
    text = f"*{value.upper()}*"
    for i, ch in enumerate(text):
        pat = patterns.get(ch)
        if not pat:
            continue
        for b, flag in enumerate(pat):
            modules.append((b % 2 == 0, flag == "w"))
        if i < len(text) - 1:
            modules.append((False, False))
    units = sum(3 if wide else 1 for _, wide in modules)
    narrow = max(2, (right - left) // units)
    x = left + ((right - left) - units * narrow) // 2
    for black, wide in modules:
        w = narrow * (3 if wide else 1)
        if black:
            draw.rectangle((x, top, x + w - 1, bottom), fill=0)
        x += w


def qr(draw: ImageDraw.ImageDraw, rows: list[str], left: int, top: int, size: int) -> None:
    if not rows:
        return
    n = len(rows)
    cell = max(1, size // (n + 4))
    x0 = left + (size - cell * n) // 2
    y0 = top + (size - cell * n) // 2
    for y, row in enumerate(rows):
        for x, bit in enumerate(row):
            if bit == "1":
                draw.rectangle((x0 + x * cell, y0 + y * cell, x0 + (x + 1) * cell - 1, y0 + (y + 1) * cell - 1), fill=0)


def fit(draw: ImageDraw.ImageDraw, text: str, width: int, size: int, bold: bool = True) -> tuple[str, ImageFont.FreeTypeFont]:
    """מקטין את הגופן עד שהטקסט נכנס, ובקצה מקצר."""
    while size > 14:
        font = ImageFont.truetype(FONT_B if bold else FONT, size)
        if draw.textlength(text, font=font) <= width:
            return text, font
        size -= 2
    font = ImageFont.truetype(FONT_B if bold else FONT, size)
    while text and draw.textlength(text + "…", font=font) > width:
        text = text[:-1]
    return text + "…", font


def render(box: dict) -> Image.Image:
    image = Image.new("1", (LENGTH, TAPE), 1)
    draw = ImageDraw.Draw(image)
    label = ImageFont.truetype(FONT, 26)
    small = ImageFont.truetype(FONT, 24)
    mono = ImageFont.truetype(FONT_B, 26)

    pad = mm(3)
    qr_size = mm(43)
    qr(draw, box.get("qrRows") or [], pad, mm(2.5), qr_size)
    draw.text((pad + qr_size // 2, mm(2.5) + qr_size + mm(1)), box["code"], font=mono, fill=0, anchor="mt")

    left = pad + qr_size + mm(2.5)
    right = LENGTH - pad
    code39(draw, box["code"], (left, mm(2.5), right, mm(11.5)))

    head = mm(11)  # רוחב עמודת הכותרת, מימין
    rows = [
        [("פקע", box["woNo"], 46), ("כמות", str(box["qty"]), 46)],
        [("מק״ט", box["itemCode"], 46)],
        [("תיאור", box["description"], 30)],
        [("הזמנה", box["orderNo"], 30), ("לקוח", box["customer"], 30)],
    ]
    y = mm(12.7)
    for cells in rows:
        h = mm(9.6) if cells[0][0] == "תיאור" else mm(8.4)
        draw.rectangle((left, y, right, y + h), outline=0, width=3)
        width = (right - left) // len(cells)
        # התא הראשון בימין, כמו בתבנית
        for i, (name, value, size) in enumerate(cells):
            cr = right - i * width
            cl = cr - width
            if i:
                draw.line((cr, y, cr, y + h), fill=0, width=3)
            draw.line((cr - head, y, cr - head, y + h), fill=0, width=2)
            draw.text((cr - head // 2, y + h // 2), rtl(name), font=label, fill=0, anchor="mm")
            shown = rtl(value) if re.search(r"[\u0590-\u05FF]", value) else value
            text, font = fit(draw, shown, cr - head - cl - mm(3), size)
            draw.text((cr - head - mm(1.5), y + h // 2), text, font=font, fill=0, anchor="rm")
        y += h + mm(1.2)

    bottom = TAPE - mm(2.5)
    count_font = ImageFont.truetype(FONT_B, 30)
    draw.text((right, bottom), rtl(f"מיכל {box['boxNo']} מתוך {box['boxCount']}"), font=count_font, fill=0, anchor="rb")
    who = " · ".join(filter(None, [box.get("center", ""), box.get("operator", "")]))
    draw.text(((left + right) // 2, bottom), rtl(who), font=small, fill=0, anchor="mb")
    draw.text((left, bottom), box.get("printedAt") or box["date"], font=mono, fill=0, anchor="lb")

    # לכיוון הגליל: רוחב 720 (62 מ״מ), אורך 120 מ״מ
    return image.rotate(90, expand=True)


def raster(image: Image.Image) -> bytes:
    """פקודות רסטר של Brother QL לגליל רציף 62 מ״מ (DK-22205)."""
    height = image.height
    data = bytearray(b"\x00" * 200)
    data += b"\x1b@"  # אתחול
    data += b"\x1bia\x01"  # מצב רסטר
    data += b"\x1biz"  # מידע על המדיה
    data += bytes([
        0x8E,  # שדות תקפים: סוג, רוחב, אורך, איכות
        0x0A,  # גליל רציף
        62,  # רוחב מ״מ
        0,  # אורך: 0 בגליל רציף
        height & 0xFF,
        (height >> 8) & 0xFF,
        (height >> 16) & 0xFF,
        (height >> 24) & 0xFF,
        0,
        0,
    ])
    data += b"\x1biM@"  # חיתוך אוטומטי
    data += b"\x1biA\x01"  # חיתוך אחרי כל תווית
    data += b"\x1biK\x08"  # חיתוך בסוף
    data += b"\x1bid\x23\x00"  # שוליים 35 נקודות, הנדרשים בגליל רציף
    for y in range(height):
        row = bytearray(90)
        for x in range(min(TAPE, image.width)):
            if image.getpixel((x, y)) == 0:
                row[x // 8] |= 0x80 >> (x % 8)
        data += b"g\x00" + bytes([90]) + row
    data += b"\x1a"  # הדפסה
    return bytes(data)


def main() -> None:
    payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    out = Path(payload["out"])
    pages = b""
    for index, box in enumerate(payload["boxes"]):
        image = render(box)
        image.save(out.with_name(f"{out.stem}-{index}.png"))
        pages += raster(image)
    out.write_bytes(pages)


if __name__ == "__main__":
    main()
