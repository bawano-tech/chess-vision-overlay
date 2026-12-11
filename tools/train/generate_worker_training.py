"""Render licensed training positions for the Chromium worker-crop sampler."""
import argparse
import json
import random

import numpy as np
from PIL import Image, ImageDraw

from corpus import (
    EXTRA_SETS, LABELS, OUT, THEMES, artwork, board_labels, decorate, degrade,
    fetch_assets, h264, render_synthetic, training_games, training_sets,
)


# Approximate hue offsets. Vary both palette roles and their actual luminance.
FINISHES = ((0, 0, 0), (22, 7, -44), (37, -4, -26), (-10, 4, 15), (10, 2, -13))


def metal_piece(art, level, hue, relief):
    rgb = np.asarray(art)
    yy, xx = np.mgrid[:art.height, :art.width].astype(np.float32) / art.width
    source = np.asarray(art.convert("L"), dtype=np.float32) / 255
    bevel = .35 * np.cos((.8 * xx + yy) * 13) + .55 * (0.5 - yy) + .25 * (source - .5)
    luminance = level + relief * bevel
    colors = np.clip(luminance[:, :, None] + hue, 0, 255).astype(np.uint8)
    return Image.fromarray(np.dstack((colors, rgb[:, :, 3])))


def metallic_board(style, screen, step, rng):
    size = step * 8
    if rng.random() < .72:
        theme = rng.choice((*THEMES, "club-green", "lichess-green", "club-green"))
        colors = THEMES[theme]
    else:
        theme = "procedural"
        dark = rng.randint(55, 180)
        light = min(247, dark + rng.randint(29, 100))
        colors = [tuple(max(0, min(255, tone + rng.randint(-30, 30))) for _ in range(3))
                  for tone in (light, dark)]
    board = Image.new("RGB", (size, size))
    draw = ImageDraw.Draw(board, "RGBA")
    if rng.random() < .60:
        highlights = set(rng.sample(range(64), 2))
    else:
        highlights = set()
    tint = rng.choice(((224, 214, 70, 95), (99, 169, 40, 100), (53, 121, 205, 90)))
    black = rng.uniform(76, 182)
    white = min(247, black + rng.uniform(21, 107))
    hues = [np.array(rng.choice(FINISHES), dtype=np.float32) * rng.uniform(.72, 1.24) for _ in range(2)]
    relief = rng.uniform(17, 100)
    for i, piece in enumerate(screen):
        row, col = divmod(i, 8)
        x, y = col * step, row * step
        square = (x, y, x + step - 1, y + step - 1)
        draw.rectangle(square, fill=colors[(row + col) % 2])
        if i in highlights:
            draw.rectangle(square, fill=tint)
        if piece != "1":
            size = round(step * rng.uniform(.86, 1.01))
            side = int(piece.isupper())
            art = metal_piece(artwork(style, piece, size), (black, white)[side], hues[side], relief)
            pad = (step - size) // 2
            board.paste(art, (x + pad, y + pad), art)
    decorate(board, rng, step)
    return board, theme


def render(args):
    styles = training_sets(args.extras)
    fetch_assets(args.extras)
    rng = random.Random(args.seed)
    positions = [list(game.mainline()) for game in training_games()]
    root = OUT / "worker-train-frames"
    root.mkdir(exist_ok=True, parents=True)
    records = []
    for start in range(0, args.boards, 16):
        step = rng.choice((27, 38, 53, 63, 72, 84, 100, 112))
        size, margin = step * 8, max(6, step // 2 * 2)
        rgb = []
        batch = []
        for i in range(start, min(start + 16, args.boards)):
            board = rng.choice(rng.choice(positions)).board()
            flipped = rng.random() < .5
            labels = board_labels(board, flipped)
            screen = [LABELS[i] for i in labels.reshape(8, 8)[::-1].flatten()]
            style = rng.choice(styles)
            if rng.random() < .72:
                image, theme = metallic_board(style, screen, step, rng)
            else:
                image = render_synthetic(style, screen, rng, rng.random() < .2)
                image = image.resize((size, size), Image.Resampling.BILINEAR)
                theme = "original/rendered"
            # The normal 4% capture pad can contain different surroundings.
            canvas = Image.new("RGB", (size + margin * 2, size + margin * 2),
                               rng.choice(("#1e2732", "#2f3031", "#b9b8ae", "#161713")))
            canvas.paste(degrade(image, rng).resize((size, size), Image.Resampling.BILINEAR),
                         (margin, margin))
            rgb.append(canvas)
            edge = [rng.uniform(-1.35, 1.35) * size / 512 for _ in range(4)]
            rect = dict(x=margin + edge[0], y=margin + edge[1],
                        width=size + edge[2] - edge[0], height=size + edge[3] - edge[1])
            batch.append(dict(file=f"{i:05d}.png", labels=labels.tolist(), style=style, theme=theme,
                              rect=rect, native=rng.random() < .17, contrast=rng.random() < .18))
        if rng.random() < .48:
            rgb = h264(rgb, rng.randint(24, 35))
        for record, image in zip(batch, rgb):
            image.save(root / record["file"], compress_level=2)
        records.extend(batch)
        if start % 160 == 0:
            print(f"Rendered {len(records)}/{args.boards}", flush=True)
    (root / "manifest.json").write_text(json.dumps(records))
    print(f"{len(records)} rendered boards")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--boards", type=int, default=1280)
    parser.add_argument("--seed", type=int, default=24619)
    parser.add_argument("--extras", nargs="*", default=EXTRA_SETS)
    render(parser.parse_args())
