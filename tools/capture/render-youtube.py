"""Render one PGN as a branded YouTube replay with bench truth and upload copy."""
import argparse
from io import BytesIO
from pathlib import Path
import re
import sys

import cairosvg
import chess
from PIL import Image, ImageDraw

from export import MIDNIGHT, NAVY, font

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "bench/generator"))

from make_suite import encode_sections
from paths import OUT
from render import center, draw_piece, render_board
from timeline import Event, Section, load_games, rect_json

CANVAS = (1920, 1080)
BOARD = (160, 92, 896)
FPS = 30
TITLE_SECONDS = 2
FINAL_SECONDS = 4
END_SECONDS = 3
ANIMATION_FRAMES = 9
WHITE = "#F3F6FB"
MUTED = "#AEBBCD"
ACCENT = "#22D3EE"
CHESSNUT_SOURCE = (
    "https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/"
    "public/piece/chessnut"
)


def make_replay(game, slug, theme, interval):
    board = game.board()
    moves = list(game.mainline_moves())
    start = TITLE_SECONDS * FPS
    events = []
    for ply, move in enumerate(moves, 1):
        finish = start + ply * interval
        before = board.copy(stack=False)
        san = board.san(move)
        board.push(move)
        truth = dict(uci=move.uci(), san=san, fenAfter=board.fen(), time=finish / FPS)
        events.append(Event(finish - ANIMATION_FRAMES, finish, move, False, before,
                            board.copy(stack=False), truth))
    end = events[-1].end + FINAL_SECONDS * FPS
    total = end + END_SECONDS * FPS
    scenario = dict(name=slug, canvas=CANVAS, board=BOARD, duration=total / FPS, fps=FPS, crf=16,
                    theme=theme, pieces="chessnut", coordinates=True, highlight="yellow")
    game_truth = dict(startFen=game.board().fen(), startTime=start / FPS, endTime=end / FPS,
                      flipped=False, boardRect=rect_json(BOARD), source=game.headers["Site"],
                      moves=[event.truth for event in events])
    return scenario, [Section(0, start), Section(start, end, game_truth, events), Section(end, total)]


def wrap(text, face, width):
    lines = []
    line = ""
    for word in text.split():
        candidate = f"{line} {word}" if line else word
        if line and face.getlength(candidate) > width:
            lines.append(line)
            candidate = word
        line = candidate
    return "\n".join([*lines, line])


class YouTubeRenderer:
    def __init__(self, scenario, headers, assets):
        self.scenario = scenario
        self.faces = {size: font(assets, weight, size) for size, weight in (
            (22, 700), (30, 600), (32, 600), (38, 700), (44, 700), (64, 700), (76, 700)
        )}
        self.title = Image.new("RGB", CANVAS, MIDNIGHT)
        logo = cairosvg.svg2png(url=str(assets / "brand/smj-dynamics-horizontal-on-dark.svg"), output_width=348)
        with Image.open(BytesIO(logo)) as logo_image:
            self.place(self.title, logo_image, 332)
        self.center_text(self.title, 521, f"{headers['Event']} · {headers['Site']} {headers['Date'][:4]}", 76)
        self.center_text(self.title, 619, "Chess Board Vision demo", 32, MUTED)

        self.end = Image.new("RGB", CANVAS, MIDNIGHT)
        with Image.open(assets / "icon/icon512.png") as original:
            icon = original.convert("RGBA").resize((192, 192), Image.Resampling.LANCZOS)
            self.place(self.end, icon, 320)
        self.center_text(self.end, 583, "Chess Board Vision", 64)
        self.center_text(self.end, 671, "Free · open source · Chrome", 32, MUTED)

        self.card = Image.new("RGB", CANVAS, MIDNIGHT)
        draw = ImageDraw.Draw(self.card)
        draw.rounded_rectangle((1140, 260, 1759, 819), radius=12, fill=NAVY)
        draw.text((1192, 307), headers["Event"], font=self.faces[44], fill=WHITE)
        draw.text((1192, 374), f"{headers['Site']} · {headers['Date'][:4]}", font=self.faces[30], fill=MUTED)
        draw.line((1192, 437, 1707, 437), fill="#26354D")
        for color, y in (("White", 476), ("Black", 586)):
            draw.text((1192, y), color, font=self.faces[22], fill=MUTED)
            face = self.faces[38]
            draw.multiline_text((1192, y + 32), wrap(headers[color], face, 516),
                                font=face, fill=WHITE, spacing=0)
        self.cached_key = None
        self.cached_frame = None
        self.pieces_in_motion = []

    @staticmethod
    def place(frame, asset, y):
        art = asset.convert("RGBA")
        frame.paste(art, ((frame.width - art.width) // 2, y), art)

    def center_text(self, frame, y, text, size, color=WHITE):
        ImageDraw.Draw(frame).text((frame.width // 2, y), text, anchor="mm",
                                   font=self.faces[size], fill=color)

    def static_frame(self, section, latest, moving):
        frame = self.card.copy()
        number = latest.before.fullmove_number if latest else 0
        label = f"Move {number}" if latest else "Starting position"
        ImageDraw.Draw(frame).text((1192, 747), label, font=self.faces[30], fill=ACCENT)
        board = latest.after if latest else chess.Board(section.game["startFen"])
        self.pieces_in_motion = []
        if moving:
            board = board.copy(stack=False)
            move = moving.move
            paths = [(move.from_square, move.to_square)]
            if board.is_castling(move):
                rank = chess.square_rank(move.from_square)
                rook_from, rook_to = (0, 3) if board.is_queenside_castling(move) else (7, 5)
                paths.append((chess.square(rook_from, rank), chess.square(rook_to, rank)))
            for origin, target in paths:
                piece = board.remove_piece_at(origin)
                self.pieces_in_motion.append((piece.symbol(), center(BOARD[2], origin, False),
                                              center(BOARD[2], target, False)))
        x, y, size = BOARD
        last_move = latest.move if latest else None
        frame.paste(render_board(self.scenario, board, size, False, last_move, None, None), (x, y))
        return frame

    def frame(self, section, index, settled):
        if section.game is None:
            return self.title if section.start == 0 else self.end
        latest = section.events[settled - 1] if settled else None
        upcoming = section.events[settled] if settled < len(section.events) else None
        moving = upcoming if upcoming and index >= upcoming.begin else None
        key = (settled, moving is not None)
        if key != self.cached_key:
            self.cached_frame = self.static_frame(section, latest, moving)
            self.cached_key = key
        if moving is None:
            return self.cached_frame

        frame = self.cached_frame.copy()
        progress = (index - moving.begin) / (moving.end - moving.begin)
        eased = progress * progress * (3 - 2 * progress)
        x, y, size = BOARD
        for symbol, start, end in self.pieces_in_motion:
            px, py = (a + (b - a) * eased for a, b in zip(start, end))
            draw_piece(frame, self.scenario["pieces"], symbol, x + px, y + py, size // 8)
        return frame


def upload_copy(headers, hook):
    event, site, year = headers["Event"], headers["Site"], headers["Date"][:4]
    credit = f"Replay of {headers['White']} vs {headers['Black']}, {site} {year}."
    if headers.get("License") == "Public domain":
        credit += " The historical game score is in the public domain."
    paragraphs = [f"{event} · {site} {year} | Chess Board Vision demo", credit]
    if hook:
        paragraphs.append(hook)
    paragraphs.extend([
        "Chess Board Vision is a free, open-source Chrome extension that reads chess boards "
        "in recorded YouTube videos.",
        "Chessnut pieces by Alexis Luengas are licensed under Apache License 2.0.\n"
        f"{CHESSNUT_SOURCE}\nhttps://www.apache.org/licenses/LICENSE-2.0",
        "Made by SMJ Dynamics · smj.dev",
    ])
    return "\n\n".join(paragraphs) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pgn", type=Path, help="Single-game PGN with Event, Site, Date, White and Black tags")
    parser.add_argument("--assets", type=Path, required=True, help="Brand kit directory")
    parser.add_argument("--out", type=Path, default=OUT / "youtube", help="Output root with videos/ and out/")
    parser.add_argument("--slug", help="Output name, defaults to the PGN filename stem")
    parser.add_argument("--theme", choices=("lichess-brown", "lichess-blue"), default="lichess-brown")
    parser.add_argument("--move-seconds", type=float, default=3, help="Seconds between settled moves")
    parser.add_argument("--description-hook", help="Optional extra paragraph in the upload description")
    args = parser.parse_args()
    slug = args.slug or args.pgn.stem
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", slug):
        parser.error("Use a lowercase slug with hyphen separators")
    minimum = (ANIMATION_FRAMES + 1) / FPS
    if not minimum <= args.move_seconds < float("inf"):
        parser.error(f"--move-seconds must be finite and at least {minimum:.3f}")
    interval = round(args.move_seconds * FPS)
    try:
        games = list(load_games(args.pgn))
    except (OSError, ValueError) as error:
        parser.error(str(error))
    if len(games) != 1 or games[0].next() is None:
        parser.error("Expected one PGN game with at least one move")
    game = games[0]
    board = game.board()
    if type(board) is not chess.Board or board.chess960 or not board.is_valid():
        parser.error("Expected a valid standard chess game")
    if any(not move for move in game.mainline_moves()):
        parser.error("The game cannot contain null moves")
    headers = game.headers
    if any(not headers[tag].strip(" ?") for tag in ("Event", "Site", "White", "Black")) or not re.fullmatch(
            r"[0-9]{4}", headers["Date"][:4]):
        parser.error("Expected named players, event, site and a four-digit year")
    copy = upload_copy(headers, args.description_hook)
    title, _, description = copy.partition("\n\n")
    if len(title) > 100 or len(description) > 5000 or any(char in copy for char in "<>"):
        parser.error("Upload copy exceeds YouTube limits or contains angle brackets")

    videos = args.out / "videos"
    metadata = args.out / "out"
    videos.mkdir(parents=True, exist_ok=True)
    metadata.mkdir(parents=True, exist_ok=True)
    scenario, sections = make_replay(game, slug, args.theme, interval)
    renderer = YouTubeRenderer(scenario, headers, args.assets)
    name, size = encode_sections(scenario, sections, renderer, videos)
    (metadata / f"youtube-{slug}.txt").write_text(copy, encoding="utf-8")
    print(f"{videos / (name + '.mp4')} ({size:,} bytes)")


if __name__ == "__main__":
    main()
