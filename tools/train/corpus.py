"""Generate board-aligned training data from licensed and procedural renders."""
import argparse
from functools import lru_cache
import io
import json
import os
from pathlib import Path
import random
import subprocess
import sys
import urllib.request

import chess
import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "bench/generator"))
from paths import DATA, ROOT
from render import ARROWS, THEMES, draw_arrow, font, frame_squares, jpeg, sprite
from timeline import load_games

OUT = Path(os.environ.get("CBV_TRAIN_OUT", ROOT / "tools/train/out")).resolve()
LABELS = "1KQRBNPkqrbnp"
EXTRA_SETS = ("papercut", "totoy")
LUMA = np.array([.299, .587, .114], dtype=np.float32)


def training_sets(extras):
    config = json.loads((DATA / "piece-sets.json").read_text())
    train = [item["name"] for item in config["sets"] if item["split"] == "train"]
    held_out = {item["name"] for item in config["sets"] if item["split"] == "test"}
    if set(extras) - set(EXTRA_SETS) or held_out.intersection(extras):
        raise ValueError(f"Unapproved training pieces: {extras}")
    return train + list(extras)


def fetch_assets(extras):
    training_sets(extras)
    revision = json.loads((DATA / "piece-sets.json").read_text())["revision"]
    for name in extras:
        for code in LABELS[1:]:
            filename = ("w" if code.isupper() else "b") + code.upper() + ".svg"
            dest = OUT / "pieces" / name / filename
            if not dest.exists():
                dest.parent.mkdir(parents=True, exist_ok=True)
                url = f"https://raw.githubusercontent.com/lichess-org/lila/{revision}/public/piece/{name}/{filename}"
                with urllib.request.urlopen(url, timeout=30) as response:
                    dest.write_bytes(response.read())


def to_tiles(image, rect, channels=1):
    """Match fenshot-tiles.ts pixel-center sampling and bottom-first row order."""
    x0, y0, x1, y1 = rect
    x = x0 + (np.arange(256) + .5) * (x1 - x0) / 256 - .5
    y = y0 + (np.arange(256) + .5) * (y1 - y0) / 256 - .5
    fx, fy = np.floor(x).astype(int), np.floor(y).astype(int)
    # Convert only the pixels that bilinear sampling actually uses.
    rgb = np.asarray(image.convert("RGB"))
    xs = np.stack((fx, fx + 1)).clip(0, image.width - 1)
    ys = np.stack((fy, fy + 1)).clip(0, image.height - 1)
    wx, wy = x - fx, y - fy
    if channels == 3:
        top = rgb[ys[0, :, None], xs[0]] * (1 - wx[None, :, None]) + rgb[ys[0, :, None], xs[1]] * wx[None, :, None]
        bottom = rgb[ys[1, :, None], xs[0]] * (1 - wx[None, :, None]) + rgb[ys[1, :, None], xs[1]] * wx[None, :, None]
        color = top * (1 - wy[:, None, None]) + bottom * wy[:, None, None]
        return (color.reshape(8, 32, 8, 32, 3)[::-1].transpose(0, 2, 4, 1, 3).reshape(64, 3072) / 255).astype(np.float32)
    top = (rgb[ys[0, :, None], xs[0]] @ LUMA) * (1 - wx) + (rgb[ys[0, :, None], xs[1]] @ LUMA) * wx
    bottom = (rgb[ys[1, :, None], xs[0]] @ LUMA) * (1 - wx) + (rgb[ys[1, :, None], xs[1]] @ LUMA) * wx
    gray = top * (1 - wy[:, None]) + bottom * wy[:, None]
    return (gray.reshape(8, 32, 8, 32)[::-1].transpose(0, 2, 1, 3).reshape(64, 1024) / 255).astype(np.float32)


def board_labels(board, flipped):
    screen = [board.piece_at(square) for square in frame_squares(flipped)]
    values = np.array([LABELS.index(p.symbol() if p else "1") for p in screen], dtype=np.uint8)
    return values.reshape(8, 8)[::-1].flatten()


def training_games():
    scenarios = json.loads((DATA / "scenarios.json").read_text())
    reserved = {segment["game"] for suite in scenarios.values() for video in suite
                for segment in video["segments"] if "game" in segment}
    return [game for index, game in enumerate(load_games(DATA / "games.pgn")) if index not in reserved]


@lru_cache(maxsize=900)
def artwork(name, piece, size):
    if name not in EXTRA_SETS:
        return sprite(name, piece, 96).resize((size, size), Image.Resampling.LANCZOS)
    import cairosvg
    file = ("w" if piece.isupper() else "b") + piece.upper() + ".svg"
    data = cairosvg.svg2png(url=str(OUT / "pieces" / name / file), output_width=96, output_height=96)
    with Image.open(io.BytesIO(data)) as png:
        return png.convert("RGBA").resize((size, size), Image.Resampling.LANCZOS)


def piece_variant(art, piece, material, bright_silver, metal_gold=None):
    if material == "original":
        return art
    gray = np.asarray(art.convert("L"), dtype=np.float32) / 255
    alpha = np.asarray(art.getchannel("A"))
    if material == "flat":
        low, high = (30, 240) if piece.isupper() else (8, 80)
    elif material == "metal":
        if metal_gold is not None:
            low, high = (118, 250) if piece.isupper() else (43, 210)
        elif piece.isupper():
            low, high = 82, 241
        else:
            low, high = (100, 245) if bright_silver else (42, 171)
    else:
        low, high = (70, 228) if piece.isupper() else (16, 117)
    if material == "metal":
        yy, xx = np.mgrid[:art.height, :art.width] / art.width
        bevel = np.sin((xx * .8 + yy) * 13) * .19 + .51
        gray = .53 * gray + bevel
    gray = np.clip(low + gray * (high - low), 0, 255)
    if metal_gold is not None:
        warm = piece.isupper() == metal_gold
        red, green, blue = (1.13, 1.04, .47) if warm else (.99, 1, 1.03)
    else:
        red, green, blue = (1.1, .95, .62) if material == "metal" and piece.isupper() else (.96, 1, 1.04)
    return Image.fromarray(np.stack((gray * red, gray * green, gray * blue, alpha), -1).clip(0, 255).astype(np.uint8))


def decorate(image, rng, step, *, overlays=True):
    size = image.width
    draw = ImageDraw.Draw(image, "RGBA")
    if overlays and rng.random() < .38:
        for _ in range(rng.choice((1, 1, 1, 2))):
            a, b = [((rng.randrange(8) + .5) * step, (rng.randrange(8) + .5) * step) for _ in range(2)]
            draw_arrow(draw, a, b, size * rng.uniform(.72, 1.3), rng.choice(list(ARROWS.values())))
    if overlays and rng.random() < .35:
        x, y = [rng.uniform(0, size) for _ in range(2)]
        scale = rng.uniform(.35, .63) * step
        vertices = [(0, 0), (0, 1), (.24, .76), (.48, 1.11), (.63, 1.0), (.39, .66), (.79, .66)]
        points = [(x + a * scale, y + b * scale) for a, b in vertices]
        fg, bg = ("white", "black") if rng.random() < .8 else ("black", "white")
        draw.polygon(points, fill=fg, outline=bg, width=max(1, round(scale / 12)))
    if overlays and rng.random() < .16:
        y = int(rng.uniform(.63, 1) * size)
        text = rng.choice(("and now the knight can move", "that's an interesting position", "so what happens after that?"))
        face = font(max(9, round(step * .29)))
        width = draw.textlength(text, font=face)
        x = (size - width) / 2
        draw.rectangle((x - 3, y - 2, x + width + 3, y + int(step * .37)), fill=(0, 0, 0, 190))
        draw.text((x, y), text, font=face, fill="white", anchor="lt")
    if rng.random() < .65:
        side = rng.choice((0, 7))
        for i in range(8):
            color = (255, 255, 255, 185) if (i + side) % 2 else (0, 0, 0, 140)
            label = font(max(7, round(step * .22)))
            draw.text((2 + step * side, 1 + step * i), str(8 - i), font=label, fill=color, anchor="lt")
            draw.text((step * (i + 1) - 2, step * 8 - 1), chr(97 + i), font=label, fill=color, anchor="rb")


def render_synthetic(name, positions, rng, low_res, bright_silver=False, mixed_metals=False):
    step = rng.randint(20, 50) if low_res else rng.choice((40, 48, 56, 64, 72))
    size = step * 8
    if rng.random() < .45:
        colors = rng.choice(list(THEMES.values()))
    else:
        levels = rng.choice(((65, 20), (155, 75), (220, 125), (240, 185), (245, 220)))
        colors = [tuple(max(0, min(255, level + rng.randint(-42, 42))) for _ in range(3)) for level in levels]
    image = Image.new("RGB", (size, size))
    draw = ImageDraw.Draw(image, "RGBA")
    for row in range(8):
        for col in range(8):
            draw.rectangle((col * step, row * step, (col + 1) * step - 1, (row + 1) * step - 1),
                           fill=colors[(row + col) % 2])
    if rng.random() < .1:
        for k in range(0, 2 * size, max(3, step // 6)):
            draw.line((k, 0, k - size, size), fill=(20, 14, 8, 44), width=1)
    if rng.random() < .7:
        highlight = rng.choice(((230, 219, 44, 115), (125, 176, 26, 115), (47, 125, 249, 114)))
        for square in rng.sample(range(64), 2):
            row, col = divmod(square, 8)
            draw.rectangle((col * step, row * step, (col + 1) * step - 1, (row + 1) * step - 1), fill=highlight)
    material = rng.choice(("metal", "flat", "tinted")) if rng.random() < .34 else "original"
    metal_gold = None
    if mixed_metals and rng.random() < .52:
        material = "metal"
        metal_gold = rng.random() < .5
    for index, piece in enumerate(positions):
        if piece == "1":
            continue
        row, col = divmod(index, 8)
        width = round(step * rng.uniform(.85, 1))
        art = piece_variant(artwork(name, piece, width), piece, material, bright_silver, metal_gold)
        x = round((col + .5) * step - width / 2)
        y = round((row + .5) * step - width / 2)
        image.paste(art, (x, y), art)
    decorate(image, rng, step)
    return image


def degrade(image, rng):
    if rng.random() < .65:
        image = ImageEnhance.Brightness(image).enhance(rng.uniform(.68, 1.17))
        image = ImageEnhance.Contrast(image).enhance(rng.uniform(.73, 1.23))
        image = ImageEnhance.Color(image).enhance(rng.uniform(.55, 1.3))
    if rng.random() < .25:
        image = image.filter(ImageFilter.GaussianBlur(radius=rng.uniform(.35, 1.45)))
    if rng.random() < .45:
        image = jpeg(image, rng.randint(35, 93))
    # A real resolution round trip, before extracting the 32-pixel tiles.
    if image.width <= 400:
        image = image.resize((512, 512), Image.Resampling.BILINEAR)
    return image


def h264(images, crf):
    """Compress RGB board crops as a short all-intra 4:2:0 video."""
    size = f"{images[0].width}x{images[0].height}"
    quiet = ["ffmpeg", "-nostdin", "-loglevel", "error", "-filter_threads", "1"]
    encoded = subprocess.run(
        quiet + ["-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", size,
                 "-i", "pipe:0", "-c:v", "libx264", "-threads", "1", "-preset", "veryfast",
                 "-g", "1", "-crf", str(crf), "-pix_fmt", "yuv420p", "-f", "h264", "pipe:1"],
        input=b"".join(im.tobytes() for im in images), capture_output=True, check=True, timeout=90)
    decoded = subprocess.run(
        quiet + ["-threads", "1", "-i", "pipe:0", "-pix_fmt", "rgb24", "-f", "rawvideo", "-threads", "1", "pipe:1"],
        input=encoded.stdout, capture_output=True, check=True, timeout=90).stdout
    stride = images[0].width * images[0].height * 3
    if len(decoded) != stride * len(images):
        raise RuntimeError("H.264 round trip changed frame count")
    return [Image.frombytes("RGB", images[0].size, decoded[i:i + stride]) for i in range(0, len(decoded), stride)]


def generate(count, bench, extras, seed, channels, target, mixed_metals):
    names = training_sets(extras)
    rng = random.Random(seed)
    train_examples = []
    if bench:
        for line in (bench / "labels.jsonl").read_text().splitlines():
            record = json.loads(line)
            if record["split"] != "train" or record["pieces"] not in training_sets([]):
                raise ValueError(f"Training export contains held-out data: {record['board']}")
            train_examples.append(record)
    positions = [list(game.mainline()) for game in training_games()]
    tiles = np.empty((count + len(train_examples), 64, channels * 1024), dtype=np.uint8)
    labels = np.empty((len(tiles), 64), dtype=np.uint8)
    styles = []

    for offset in range(0, len(tiles), 24):
        images = []
        compressed = rng.random() < .24
        for index in range(offset, min(offset + 24, len(tiles))):
            if index < len(train_examples):
                record = train_examples[index]
                name = record["pieces"]
                with Image.open(bench / record["board"]) as png:
                    image = png.convert("RGB")
                decorate(image, rng, image.width / 8)
                labels[index] = board_labels(chess.Board(record["fen"]), record["flipped"])
            else:
                name = rng.choice(names)
                if rng.random() < .55:
                    board = rng.choice(rng.choice(positions)).board()
                    flipped = rng.random() < .5
                    labels[index] = board_labels(board, flipped)
                    screen = [LABELS[i] for i in labels[index].reshape(8, 8)[::-1].flatten()]
                else:
                    density = rng.uniform(.21, .67)
                    screen = [rng.choice(LABELS[1:]) if rng.random() < density else "1" for _ in range(64)]
                    labels[index] = np.array([LABELS.index(v) for v in screen]).reshape(8, 8)[::-1].flatten()
                image = render_synthetic(name, screen, rng, rng.random() < .33,
                                         channels == 3 and index % 2 == 0, mixed_metals)
            styles.append(name)
            image = degrade(image, rng)
            images.append(image.resize((512, 512), Image.Resampling.BILINEAR) if compressed else image)
        if compressed:
            images = h264(images, rng.randint(28, 36))
        for index, image in enumerate(images, offset):
            size = image.width
            jitter = [rng.uniform(-.03, .03) * size / 8 for _ in range(4)]
            rect = jitter[0], jitter[1], size + jitter[2], size + jitter[3]
            tiles[index] = np.rint(to_tiles(image, rect, channels) * 255).astype(np.uint8)
        if offset % 480 == 0:
            print(f"Rendered {min(offset + 24, len(tiles))}/{len(tiles)}", flush=True)

    OUT.mkdir(parents=True, exist_ok=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".tmp.npz")
    np.savez(temporary, tiles=tiles, labels=labels, styles=styles)
    temporary.replace(target)
    print(f"{len(tiles)} boards and {labels.size} tiles")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--boards", type=int, default=3600)
    parser.add_argument("--bench", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--mix-metal-colors", action="store_true")
    parser.add_argument("--channels", type=int, choices=(1, 3), default=1)
    parser.add_argument("--seed", type=int, default=9183)
    parser.add_argument("--extras", nargs="*", default=EXTRA_SETS)
    parser.add_argument("--fetch-only", action="store_true")
    args = parser.parse_args()
    if args.mix_metal_colors and args.channels != 3:
        parser.error("--mix-metal-colors requires RGB")
    fetch_assets(args.extras)
    if not args.fetch_only:
        target = args.output or OUT / ("train-rgb.npz" if args.channels == 3 else "train.npz")
        generate(args.boards, args.bench, args.extras, args.seed, args.channels, target, args.mix_metal_colors)
