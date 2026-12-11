"""Generate reproducible H.264 chess videos and frame-aligned truth."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from time import perf_counter

from paths import DATA, OUT
from render import VideoRenderer
from timeline import load_games, make_timeline, make_truth


def encode(job):
    scenario, games_path, root = job
    sections = make_timeline(scenario, list(load_games(games_path)))
    return encode_sections(scenario, sections, VideoRenderer(scenario), root)


def encode_sections(scenario, sections, renderer, root):
    """Encode frame images and write truth from the same timeline."""
    name = scenario["name"]
    width, height = scenario["canvas"]
    fps = scenario["fps"]
    video = root / f"{name}.mp4"
    with TemporaryDirectory(prefix=f".{name}-", dir=root) as staging:
        temp = Path(staging) / "video.mp4"
        truth_temp = Path(staging) / "truth.json"
        # Clock the pipe in video frames so encoder speed cannot affect truth.
        command = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-threads", "1",
                   "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", f"{width}x{height}",
                   "-framerate", str(fps), "-i", "pipe:0", "-an", "-filter_threads", "1",
                   "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-crf", str(scenario["crf"]),
                   "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(temp)]
        with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
            try:
                previous = pixels = None
                for section in sections:
                    settled = 0
                    for frame in range(section.start, section.end):
                        if settled < len(section.events) and frame == section.events[settled].end:
                            settled += 1
                        image = renderer.frame(section, frame, settled)
                        # Renderers may return the same immutable image during a hold.
                        if image is not previous:
                            previous, pixels = image, image.tobytes()
                        encoder.stdin.write(pixels)
                encoder.stdin.close()
                if encoder.wait() != 0:
                    raise RuntimeError(f"ffmpeg failed for {name}")
            except BaseException:
                encoder.kill()
                raise
        truth_temp.write_text(json.dumps(make_truth(scenario, sections), indent=2) + "\n")
        temp.replace(video)
        truth_temp.replace(root / f"{name}.truth.json")
        return name, video.stat().st_size


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suite", choices=["smoke", "standard"], required=True)
    parser.add_argument("--games", type=Path, default=DATA / "games.pgn")
    parser.add_argument("--videos", help="Comma-separated scenario names")
    parser.add_argument("--jobs", type=int, default=min(4, os.cpu_count() or 1))
    args = parser.parse_args()
    scenarios = json.loads((DATA / "scenarios.json").read_text())[args.suite]
    if args.videos:
        names = set(args.videos.split(","))
        if names - {scenario["name"] for scenario in scenarios}:
            parser.error("Unknown scenario name")
        scenarios = [scenario for scenario in scenarios if scenario["name"] in names]
    if args.jobs < 1:
        parser.error("--jobs must be positive")
    root = OUT / "videos"
    root.mkdir(parents=True, exist_ok=True)
    start = perf_counter()
    jobs = [(scenario, args.games, root) for scenario in scenarios]
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        sizes = []
        for name, size in pool.map(encode, jobs):
            sizes.append(size)
            print(f"{name}: {size / 2**20:.2f} MiB", flush=True)
    print(f"{len(sizes)} videos, {sum(sizes)} bytes ({sum(sizes) / 2**20:.2f} MiB) in {perf_counter() - start:.1f} s")


if __name__ == "__main__":
    main()
