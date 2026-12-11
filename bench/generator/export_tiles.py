"""Export N labelled boards and their 64 RGB square tiles per board."""
import argparse
import json
from pathlib import Path
import random
import re

import chess
from PIL import Image

from paths import DATA, OUT, ROOT
from render import frame_squares, sample_board, square_rect
from timeline import load_games


def piece_classes():
    # Keep one authority for the classifier's class order.
    contract = (ROOT / "src/shared/contracts.ts").read_text()
    classes = re.search(r"PIECE_CLASSES[^=]*=\s*\[([^\]]+)\]", contract).group(1)
    return json.loads("[" + classes.replace("'", '"').strip().rstrip(",") + "]")


def export(split, count, seed, tile_size, games_path=DATA / "games.pgn"):
    config = json.loads((DATA / "piece-sets.json").read_text())
    pieces = [item["name"] for item in config["sets"] if item["split"] == split]
    games = list(load_games(games_path))
    labels = piece_classes()
    rng = random.Random(seed)
    root = OUT / "tiles" / split
    root.mkdir(parents=True, exist_ok=True)
    metadata = root / "labels.jsonl"
    temp = root / "labels.tmp"
    with temp.open("w") as records:
        for index in range(count):
            scenario, board, image, flipped = sample_board(rng, games, pieces)
            folder = root / f"{index:06d}"
            folder.mkdir(exist_ok=True)
            image.resize((512, 512), Image.Resampling.LANCZOS).save(folder / "board.png")
            tiles = []
            for square in frame_squares(flipped):
                name = chess.square_name(square)
                tile = image.crop(square_rect(image.width, square, flipped))
                tile.resize((tile_size, tile_size), Image.Resampling.LANCZOS).save(folder / f"{name}.png")
                piece = board.piece_at(square)
                tiles.append(dict(square=name, label=labels.index(piece.symbol() if piece else None),
                                  path=f"{folder.name}/{name}.png"))
            records.write(json.dumps(dict(board=f"{folder.name}/board.png", fen=board.fen(), flipped=flipped,
                                          split=split, pieces=scenario["pieces"], theme=scenario["theme"],
                                          tiles=tiles)) + "\n")
    temp.replace(metadata)
    print(f"{count} boards and {count * 64} tiles: {metadata}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--split", choices=["train", "test"], required=True)
    parser.add_argument("--n", type=int, required=True, help="Number of board samples (64 tiles each)")
    parser.add_argument("--seed", type=int, default=4823)
    parser.add_argument("--games", type=Path, default=DATA / "games.pgn")
    parser.add_argument("--tile-size", type=int, default=64)
    args = parser.parse_args()
    if args.n < 1 or args.tile_size < 1:
        parser.error("--n and --tile-size must be positive")
    export(args.split, args.n, args.seed, args.tile_size, args.games)
