"""Render board layers for both videos and labelled crops."""
from functools import lru_cache
import io
import json
import math
import random

import cairosvg
import chess
import numpy as np
from PIL import Image, ImageColor, ImageDraw, ImageFont

from paths import DATA
from timeline import rect_at

THEMES = json.loads((DATA / "themes.json").read_text())
HIGHLIGHTS = {"yellow": "#d9d845", "lime": "#a9cf46", "amber": "#f0ac43", "pink": "#db9a7a"}
ARROWS = {"green": "#198b43", "orange": "#ed8d19", "red": "#d02f45", "blue": "#2976db"}


@lru_cache(maxsize=32)
def font(size):
    return ImageFont.load_default(size)


@lru_cache(maxsize=700)
def sprite(piece_set, symbol, size):
    color = "" if piece_set == "mono" else ("w" if symbol.isupper() else "b")
    name = color + symbol.upper()
    svg = DATA / "pieces" / piece_set / f"{name}.svg"
    if piece_set == "mono":
        # Upstream shares one grey silhouette between colours.
        tint = b"#f3ece0" if symbol.isupper() else b"#302b34"
        raster = cairosvg.svg2png(bytestring=svg.read_bytes().replace(b"#888", tint),
                                  output_width=size, output_height=size)
    else:
        raster = cairosvg.svg2png(url=str(svg), output_width=size, output_height=size)
    with Image.open(io.BytesIO(raster)) as image:
        result = image.convert("RGBA")
    if result.getbbox() is None:
        raise ValueError(f"Empty raster for {svg}")
    return result


def frame_squares(flipped):
    for rank in (range(8) if flipped else reversed(range(8))):
        for file in (reversed(range(8)) if flipped else range(8)):
            yield chess.square(file, rank)


def pixel_bounds(size):
    return tuple(round(i * size / 8) for i in range(9))


def square_rect(size, square, flipped):
    bounds = pixel_bounds(size)
    file, rank = chess.square_file(square), chess.square_rank(square)
    col, row = (7 - file, rank) if flipped else (file, 7 - rank)
    return bounds[col], bounds[row], bounds[col + 1], bounds[row + 1]


def center(size, square, flipped):
    x, y, right, bottom = square_rect(size, square, flipped)
    return (x + right) / 2, (y + bottom) / 2


def draw_piece(image, piece_set, symbol, x, y, size):
    art = sprite(piece_set, symbol, size)
    image.paste(art, (round(x - size / 2), round(y - size / 2)), art)


@lru_cache(maxsize=64)
def board_background(theme, size, flipped, coordinates):
    colors = THEMES[theme]
    image = Image.new("RGB", (size, size))
    draw = ImageDraw.Draw(image)
    label = font(max(9, round(size / 48)))
    for i, square in enumerate(frame_squares(flipped)):
        row, col = divmod(i, 8)
        shade = (row + col) % 2
        x, y, right, bottom = square_rect(size, square, flipped)
        draw.rectangle((x, y, right - 1, bottom - 1), fill=colors[shade])
        if coordinates and col == 0:
            draw.text((x+2, y+1), chess.square_name(square)[1], font=label, fill=colors[1-shade])
        if coordinates and row == 7:
            draw.text((right-2, bottom-1), chess.square_name(square)[0], font=label,
                      fill=colors[1-shade], anchor="rb")
    return image


def draw_arrow(draw, start, end, size, color):
    x, y = start
    ex, ey = end
    distance = math.hypot(ex - x, ey - y)
    if not distance:
        return
    ux, uy = (ex - x) / distance, (ey - y) / distance
    half = size / 92
    tips = [(x, y, half), (ex-ux*half*2.7, ey-uy*half*2.7, half),
            (ex-ux*half*2.7, ey-uy*half*2.7, half*2.1), (ex, ey, 0)]
    left = [(px - uy * w, py + ux * w) for px, py, w in tips]
    right = [(px + uy * w, py - ux * w) for px, py, w in reversed(tips)]
    draw.polygon(left + right, fill=(*ImageColor.getrgb(color), 166))


def jpeg(image, quality):
    data = io.BytesIO()
    image.save(data, format="JPEG", quality=quality, subsampling=2)
    data.seek(0)
    with Image.open(data) as decoded:
        return decoded.convert("RGB")


def render_board(scenario, board, size, flipped, last, premove, arrow, *, omit=None, quality=None):
    image = board_background(scenario["theme"], size, flipped, scenario["coordinates"]).copy()
    draw = ImageDraw.Draw(image, "RGBA")
    for marked, tint in ((last, HIGHLIGHTS[scenario["highlight"]]), (premove, "#a451dc")):
        if marked:
            for square in (marked.from_square, marked.to_square):
                x, y, right, bottom = square_rect(size, square, flipped)
                draw.rectangle((x, y, right - 1, bottom - 1), fill=(*ImageColor.getrgb(tint), 115))
    for square, piece in board.piece_map().items():
        if square != omit:
            draw_piece(image, scenario["pieces"], piece.symbol(), *center(size, square, flipped), round(size / 8))
    if arrow:
        draw_arrow(draw, center(size, arrow.from_square, flipped), center(size, arrow.to_square, flipped),
                   size, ARROWS[scenario["arrows"]])
    return jpeg(image, quality) if quality else image


@lru_cache(maxsize=128)
def webcam(seed, tick, width, height):
    """A low-resolution moving subject and camera grain, scaled to the viewport."""
    time = tick / 12
    x = 56 + 6 * math.sin(time * 2.2)
    y = 33 + 3 * math.cos(time * 2.6)
    yy, xx = np.mgrid[:70, :112]
    glow = np.maximum(0, 1 - np.hypot((xx - 82) / 90, (yy - 18) / 80))
    noise = np.random.default_rng(seed + tick).normal(0, 3.2, (70, 112, 1))
    pixels = np.array([21, 22, 38]) + glow[:, :, None] * np.array([61, 43, 62]) + noise
    image = Image.fromarray(pixels.clip(0, 255).astype(np.uint8))
    draw = ImageDraw.Draw(image)
    draw.ellipse((x-28, y+16, x+28, y+61), fill="#263951")
    draw.ellipse((x-15, y-19, x+15, y+18), fill="#89675d")
    draw.ellipse((x-16, y-21, x+14, y-8), fill="#302630")
    draw.line((x-6, y+7, x+5, y+7+1.6*math.sin(time*8)), fill="#583e40", width=1)
    return image.resize((width, height), Image.Resampling.BILINEAR)


def draw_panel(image, scenario, section, settled, rect):
    width, height = image.size
    draw = ImageDraw.Draw(image)
    if rect is None:
        draw.text((width//2, height-78), "Back to the board shortly", anchor="mm", font=font(27), fill="#e1e8f4")
        return
    x, y, size = rect
    left, right = x, width - x - size
    margin = 26
    panel_on_right = right >= left
    panel_x = x + size + margin if panel_on_right else margin
    panel_width = min(360, max(left, right) - 2*margin)
    if not scenario["panels"] or panel_width < 90:
        return
    panel_y = max(y, 30)
    draw.rounded_rectangle((panel_x, panel_y, panel_x+panel_width, min(height-20, panel_y+385)),
                           radius=12, fill="#202c40")
    draw.rounded_rectangle((panel_x+14, panel_y+14, panel_x+42, panel_y+42), radius=7, fill="#575fd2")
    draw.polygon([(panel_x+24, panel_y+21), (panel_x+24, panel_y+35), (panel_x+35, panel_y+28)], fill="#fbfcff")
    draw.text((panel_x+51, panel_y+17), "Game replay", font=font(19), fill="#edf1f8")
    recent = section.events[max(0, settled-12):settled]
    for i, event in enumerate(recent):
        row, column = divmod(i, 2)
        draw.text((panel_x+16+column*(panel_width//2), panel_y+60+row*24), event.truth["san"],
                  font=font(16), fill="#ccd6e8")
    for i, text in enumerate(("chat", "rookfan  nice move", "tempo  what comes next?", "endgame  great game")):
        if draw.textlength(text, font=font(15)) < panel_width-22:
            draw.text((panel_x+14, panel_y+226+i*26), text, font=font(15), fill="#a2b4ce")
    bar_x = x - 14 if left >= 14 else x + size + 4
    if bar_x + 10 <= width:
        white = round(size*(.53 + .16 * math.sin(settled/3)))
        draw.rectangle((bar_x, y, bar_x+8, y+size-1), fill="#1d2330")
        draw.rectangle((bar_x, y+size-white, bar_x+8, y+size-1), fill="#e5e9f1")


class VideoRenderer:
    def __init__(self, scenario):
        self.scenario = scenario
        self.background = self.board = None
        self.background_key = self.board_key = None

    def frame(self, section, index, settled):
        scenario = self.scenario
        fps = scenario["fps"]
        width, height = scenario["canvas"]
        time = index / fps
        rect = rect_at(scenario, index) if section.game else None
        key = (section.start, settled, tuple(rect or ()))
        if self.background_key != key:
            self.background = Image.new("RGB", (width, height), "#131c2c")
            draw_panel(self.background, scenario, section, settled, rect)
            self.background_key = key
        frame = self.background.copy()
        cursor = None
        if rect:
            x, y, size = rect
            flipped = section.game["flipped"]
            latest = section.events[settled - 1] if settled else None
            upcoming = section.events[settled] if settled < len(section.events) else None
            moving = upcoming if upcoming and index >= upcoming.begin else None
            premove = upcoming.move if (scenario["premove"] and upcoming and not moving and settled % 4 == 2
                                       and index >= upcoming.begin - round(.42 * fps)) else None
            arrow = latest.move if latest and settled % 3 == 1 and not moving else None
            board_key = (key, bool(moving), bool(premove))
            if self.board_key != board_key:
                board = latest.after if latest else chess.Board(section.game["startFen"])
                self.board = render_board(scenario, board, size, flipped, latest.move if latest else None, premove, arrow,
                                          omit=moving.move.from_square if moving else None,
                                          quality=90 if scenario["seed"] % 4 == 0 else None)
                self.board_key = board_key
            frame.paste(self.board, (x, y))
            if moving:
                start = center(size, moving.move.from_square, flipped)
                end = center(size, moving.move.to_square, flipped)
                progress = (index - moving.begin) / (moving.end - moving.begin)
                if moving.drag:
                    progress = min(1, max(0, (progress - .15) / .77))
                px, py = (a + (b-a)*progress for a, b in zip(start, end))
                if moving.drag:
                    py += math.sin(progress * math.pi) * size / 12
                    cursor = (x + px + 4, y + py + 4)
                piece = moving.before.piece_at(moving.move.from_square)
                draw_piece(frame, scenario["pieces"], piece.symbol(), x+px, y+py, round(size/8))
            if scenario["cursor"] and cursor is None:
                cursor = (x + size*(.51 + .40*math.sin(time*1.1)), y + size*(.53 + .38*math.cos(time*1.4)))
        if rect is None or scenario["facecam"]:
            if rect is None:
                cam = (width//2-320, height//2-200, 640, 400)
            else:
                x, y, size = rect
                available = max(x, width-x-size)
                cw = min(265, available - 34)
                if cw < 110:
                    raise ValueError("No room for the facecam without covering the board")
                cam = (width-cw-16 if width-x-size >= x else 16, height-round(cw*.625)-18, cw, round(cw*.625))
            cx, cy, cw, ch = cam
            cam_image = webcam(scenario["seed"], int(time*12) % 96, cw, ch)
            frame.paste(cam_image, (cx, cy))
            ImageDraw.Draw(frame).rectangle((cx-1, cy-1, cx+cw, cy+ch), outline="#6c7690", width=2)
        if cursor:
            x, y = cursor
            ImageDraw.Draw(frame).polygon([(x,y), (x,y+19), (x+5,y+14), (x+9,y+21), (x+12,y+19),
                                           (x+8,y+12), (x+15,y+12)], fill="white", outline="#111827")
        return frame


def sample_board(rng: random.Random, games, pieces):
    game = rng.choice(games)
    board = game.board()
    moves = list(game.mainline_moves())
    ply = rng.randrange(len(moves) + 1)
    for move in moves[:ply]:
        board.push(move)
    scenario = dict(pieces=rng.choice(pieces), theme=rng.choice(list(THEMES)), coordinates=rng.random() < .72,
                    highlight=rng.choice(list(HIGHLIGHTS)), arrows=rng.choice(list(ARROWS)))
    last = moves[ply-1] if ply else None
    upcoming = moves[ply] if ply < len(moves) else None
    flipped = rng.random() < .5
    size = rng.randint(280, 900)
    image = render_board(scenario, board, size, flipped, last if rng.random() < .85 else None,
                         upcoming if rng.random() < .25 else None, upcoming if rng.random() < .45 else None,
                         quality=rng.randint(35, 95))
    return scenario, board, image, flipped
