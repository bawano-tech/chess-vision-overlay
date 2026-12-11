"""Pack held-out boards for the ONNX Runtime benchmark, with truth labels."""
import argparse
from contextlib import contextmanager
import json
from pathlib import Path
import subprocess

import chess
import numpy as np
from PIL import Image

from corpus import DATA, LUMA, OUT, ROOT, board_labels, to_tiles


@contextmanager
def dataset(name, channels):
    root = OUT / ("eval-rgb" if channels == 3 else "eval")
    root.mkdir(exist_ok=True, parents=True)
    records = []
    pixels = root / f"{name}.f32"
    temporary = pixels.with_suffix(".tmp")
    try:
        with temporary.open("wb") as file:
            def add(image, rect, fen, flipped, id, style=None, theme=None):
                to_tiles(image, rect, channels).astype("<f4").tofile(file)
                pieces = chess.Board(fen)
                records.append(dict(id=id, labels=board_labels(pieces, flipped).tolist(), style=style, theme=theme))
            yield add
        temporary.replace(pixels)
        (root / f"{name}.json").write_text(json.dumps(records))
    finally:
        temporary.unlink(missing_ok=True)
    print(f"{name}: {len(records)} boards", flush=True)


def corners(rect):
    x, y = rect["x"], rect["y"]
    return x, y, x + rect["width"], y + rect["height"]


def youtube(channels):
    path = ROOT / "test/fixtures/youtube"
    with dataset("youtube", channels) as add:
        for record in json.loads((path / "labels.json").read_text()):
            with Image.open(path / record["file"]) as image:
                add(image, corners(record["rect"]), record["placement"], record["flipped"], record["file"])


def bench_tiles(bench, channels):
    path = bench / "tiles" / "test"
    config = json.loads((DATA / "piece-sets.json").read_text())
    held_out = {item["name"] for item in config["sets"] if item["split"] == "test"}
    with dataset("bench-tiles", channels) as add:
        for line in (path / "labels.jsonl").read_text().splitlines():
            record = json.loads(line)
            if record["split"] != "test" or record["pieces"] not in held_out:
                raise ValueError(f"Unapproved eval export: {record['board']}")
            with Image.open(path / record["board"]) as image:
                add(image, (0, 0, *image.size), record["fen"], record["flipped"], record["board"], record["pieces"], record["theme"])


def video_frames(path, scenario, add):
    name = scenario["name"]
    data = json.loads((path / f"{name}.truth.json").read_text())
    width, height = scenario["canvas"]
    moves = []
    for game in data["games"]:
        for move in game["moves"]:
            rect = game["boardRect"]
            for change in game.get("boardRects", []):
                if change["time"] <= move["time"]:
                    rect = change
            moves.append((round(move["time"] * data["fps"]), rect, move["fenAfter"], game["flipped"]))
    if not moves:
        return
    indices = "+".join(f"eq(n,{frame})" for frame, *_ in moves)
    command = ["ffmpeg", "-nostdin", "-loglevel", "error", "-threads", "1", "-i", str(path / f"{name}.mp4"),
               "-filter_threads", "1", "-vf", f"select='{indices}'", "-fps_mode", "passthrough",
               "-pix_fmt", "rgb24", "-threads", "1", "-f", "rawvideo", "pipe:1"]
    with subprocess.Popen(command, stdout=subprocess.PIPE) as ffmpeg:
        try:
            frame_size = width * height * 3
            for index, rect, fen, flipped in moves:
                raw = ffmpeg.stdout.read(frame_size)
                if len(raw) != frame_size:
                    raise RuntimeError(f"Missing frame {index} for {name}")
                image = Image.frombytes("RGB", (width, height), raw)
                add(image, corners(rect), fen, flipped, f"{name}:{index}", scenario["pieces"], scenario["theme"])
            if ffmpeg.stdout.read(1) or ffmpeg.wait(timeout=15):
                raise RuntimeError(f"Unexpected ffmpeg output for {name}")
        finally:
            if ffmpeg.poll() is None:
                ffmpeg.kill()


def bench_videos(bench, suite, channels, clips):
    scenarios = json.loads((DATA / "scenarios.json").read_text())
    selected = [scenario for scenario in scenarios[suite] if not clips or scenario["name"] in clips]
    if clips and len(clips) != len(selected):
        raise ValueError(f"Unknown or repeated clip name for {suite}")
    with dataset(f"bench-{suite}", channels) as add:
        for scenario in selected:
            video_frames(bench / "videos", scenario, add)


def fenshot(root, channels):
    """Provide images for upstream's own detection and alignment arbitration."""
    dest = OUT / ("eval-rgb" if channels == 3 else "eval") / "fenshot"
    dest.mkdir(parents=True, exist_ok=True)
    records = json.loads((root / "testset-manifest.json").read_text())
    records["reddit-chrome-no-board.png"] = {"fen": None}
    for name, info in records.items():
        with Image.open(root / name) as image:
            image = image.convert("RGB")
            image.thumbnail((1600, 1600), Image.Resampling.BILINEAR)
            gray = np.asarray(image) @ LUMA
            gray.astype("<f4").tofile(dest / f"{name}.gray")
            if channels == 3:
                np.asarray(image).tofile(dest / f"{name}.rgb")
            info["width"], info["height"] = image.size
            if info["fen"]:
                board = chess.Board(info["fen"])
                info["labels"] = board_labels(board, info["orientation"] == "black").tolist()
    (dest / "manifest.json").write_text(json.dumps(records))
    print(f"fenshot: {len(records) - 1} positive boards and 1 negative")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--channels", type=int, choices=(1, 3), default=1)
    parser.add_argument("--videos", help="Comma-separated clips of a video suite")
    parser.add_argument("--bench", type=Path, default=OUT / "bench")
    parser.add_argument("--fenshot-fixtures", type=Path)
    parser.add_argument("sources", nargs="+", choices=("youtube", "tiles", "standard", "smoke", "fenshot"))
    args = parser.parse_args()
    for source in args.sources:
        if source == "youtube":
            youtube(args.channels)
        elif source == "tiles":
            bench_tiles(args.bench, args.channels)
        elif source == "fenshot":
            if not args.fenshot_fixtures:
                parser.error("--fenshot-fixtures is required for fenshot")
            fenshot(args.fenshot_fixtures, args.channels)
        else:
            bench_videos(args.bench, source, args.channels, args.videos.split(",") if args.videos else None)
