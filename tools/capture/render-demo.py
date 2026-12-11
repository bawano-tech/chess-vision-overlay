"""Render the capture scenario with the bench board, animation and truth writer."""
import argparse
import json
from pathlib import Path
import sys

import chess.pgn
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "bench/generator"))

import make_suite
import render
from paths import DATA, OUT
from render import VideoRenderer, font, render_board
from timeline import load_games


class DemoRenderer(VideoRenderer):
    def __init__(self, scenario):
        super().__init__(scenario)
        width, height = scenario["canvas"]
        self.intro = Image.new("RGB", (width, height), "#131c2c")
        self.strip = Image.new("RGB", (width, 100), "#0E1624")
        title = ImageDraw.Draw(self.strip)
        title.text((88, 34), scenario["title"], font=font(38), fill="#F3F6FB")
        title.text((width - 88, 48), scenario["subtitle"], anchor="rm",
                   font=font(25), fill="#AEBBCD")
        self.intro.paste(self.strip)

    def frame(self, section, index, settled):
        if section.game is None:
            return self.intro
        frame = super().frame(section, index, settled)
        frame.paste(self.strip)
        return frame


def board_without_demo_arrows(scenario, board, size, flipped, last, premove, arrow, **options):
    return render_board(scenario, board, size, flipped, last, premove, None, **options)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--opening", action="store_true", help="Render from the first position for startup verification")
    args = parser.parse_args()
    scenario = json.loads((DATA / "capture-demo.json").read_text())
    if args.opening:
        scenario["name"] = "demo-opening"
        scenario["segments"][1].pop("skip")
    source = list(load_games(DATA / "games.pgn"))[scenario["gameIndex"]]
    game = chess.pgn.Game(headers={"Site": source.headers["Site"]})
    game.add_line(list(source.mainline_moves())[:scenario["stopAfterPly"]])
    output = OUT / "videos"
    output.mkdir(parents=True, exist_ok=True)
    excerpt = output / "capture-excerpt.pgn"
    try:
        excerpt.write_text(str(game) + "\n")
        # Keep the bench encoder and ground truth in sync with the rendered moves.
        make_suite.VideoRenderer = DemoRenderer
        render.render_board = board_without_demo_arrows
        print(make_suite.encode((scenario, excerpt, output)))
    finally:
        excerpt.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
