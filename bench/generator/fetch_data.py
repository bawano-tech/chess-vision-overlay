"""Fetch the pinned Lichess data used by the bench."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import io
import json
from pathlib import Path
import shutil
from urllib.request import urlopen

from paths import DATA, OUT

import chess.pgn
import zstandard

ARCHIVE = "https://database.lichess.org/standard/lichess_db_standard_rated_2013-01.pgn.zst"


def fetch_pieces():
    config = json.loads((DATA / "piece-sets.json").read_text())
    source = f"https://raw.githubusercontent.com/lichess-org/lila/{config['revision']}/public/piece"
    pieces = [f"{item['name']}/{color}{piece}.svg" for item in config["sets"]
              for color in (("",) if item["name"] == "mono" else ("w", "b")) for piece in "PNBRQK"]

    def download(piece):
        dest = DATA / "pieces" / piece
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not dest.exists():
            with urlopen(f"{source}/{piece}", timeout=30) as response:
                dest.write_bytes(response.read())

    with ThreadPoolExecutor(max_workers=12) as pool:
        list(pool.map(download, pieces))


def fetch_games(count, dest, archive):
    if not archive.exists():
        archive.parent.mkdir(parents=True, exist_ok=True)
        temp = archive.with_suffix(".tmp")
        with urlopen(ARCHIVE, timeout=60) as response, temp.open("wb") as file:
            shutil.copyfileobj(response, file)
        temp.replace(archive)
    shorts, regular = [], []
    def export(game):
        return game.accept(chess.pgn.StringExporter(headers=True, variations=False, comments=False))
    with archive.open("rb") as compressed, zstandard.ZstdDecompressor().stream_reader(compressed) as stream:
        with io.TextIOWrapper(stream, encoding="utf-8") as pgn:
            while len(shorts) < 8 or len(regular) < count - 8:
                game = chess.pgn.read_game(pgn)
                if game is None:
                    raise ValueError("Archive ended before the requested sample was filled")
                plies = len(list(game.mainline_moves()))
                if game.errors or game.headers["Result"] == "*":
                    continue
                if 2 <= plies <= 15 and len(shorts) < 8 and not game.end().board().is_game_over():
                    shorts.append(export(game))
                elif plies >= 42 and len(regular) < count - 8:
                    regular.append(export(game))
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text("\n\n".join(shorts + regular) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pieces", action="store_true")
    parser.add_argument("--games", type=int, default=500)
    parser.add_argument("--game-output", type=Path, default=DATA / "games.pgn")
    parser.add_argument("--archive", type=Path, default=OUT / "2013-01.pgn.zst")
    args = parser.parse_args()
    if args.pieces:
        fetch_pieces()
    else:
        if args.games < 8:
            parser.error("--games must be at least 8")
        fetch_games(args.games, args.game_output, args.archive)
