"""Extract and compare the twelve smoke frames used in the verification report."""
from bisect import bisect_right
import json
import subprocess

from PIL import Image, ImageChops, ImageStat

from paths import DATA, OUT
from render import VideoRenderer
from timeline import load_games, make_timeline, rect_at


def samples(sections, fps, layout):
    first = sections[0].events[0].end + 1
    if len(sections) == 3:
        return [("opening-arrow", first), ("talking-head", sections[1].start + fps),
                ("second-game-arrow", sections[2].events[0].end + 1)]
    if len(sections) == 2:
        return [("opening-arrow", first), ("jump", sections[1].start),
                ("post-jump-arrow", sections[1].events[0].end + 1)]
    drag = next(event for event in sections[0].events if event.drag)
    last = round(layout["at"] * fps) + 1 if layout else sections[0].events[-1].end + 1
    return [("opening-arrow", first), ("drag", (drag.begin + drag.end) // 2),
            ("layout" if layout else "final-position", last)]


def main():
    directory = OUT / "frames"
    directory.mkdir(parents=True, exist_ok=True)
    games = list(load_games(DATA / "games.pgn"))
    results = []
    for scenario in json.loads((DATA / "scenarios.json").read_text())["smoke"]:
        fps = scenario["fps"]
        sections = make_timeline(scenario, games)
        renderer = VideoRenderer(scenario)
        montage = Image.new("RGB", (1440, 270))
        for column, (label, frame) in enumerate(samples(sections, fps, scenario.get("layout"))):
            name = scenario["name"]
            source = OUT / "videos" / f"{name}.mp4"
            png = directory / f"{name}-{label}.png"
            subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-threads", "1",
                            "-i", str(source), "-vf", f"select=eq(n\\,{frame})", "-frames:v", "1",
                            "-threads", "1", str(png)], check=True)
            section = next(section for section in sections if section.start <= frame < section.end)
            settled = bisect_right([event.end for event in section.events], frame)
            fen = None
            if section.game:
                fen = section.events[settled-1].truth["fenAfter"] if settled else section.game["startFen"]
            reference = renderer.frame(section, frame, settled)
            with Image.open(png) as decoded:
                actual = decoded.convert("RGB")
                montage.paste(actual.resize((480, 270), Image.Resampling.LANCZOS), (column*480, 0))
            if section.game:
                x, y, size = rect_at(scenario, frame)
                box = (x, y, x+size, y+size)
                actual, reference = actual.crop(box), reference.crop(box)
            mean_error = sum(ImageStat.Stat(ImageChops.difference(actual, reference)).mean) / 3
            if mean_error > 12:
                raise ValueError(f"{png.name} differs from its scheduled render by {mean_error:.2f} RGB levels")
            results.append(dict(png=png.name, time=frame/fps, fen=fen, meanRgbError=round(mean_error, 2)))
        montage.save(directory / f"{scenario['name']}-contact.png")
    (directory / "checks.json").write_text(json.dumps(results, indent=2) + "\n")
    print(f"Extracted and compared {len(results)} frames in {directory}")


if __name__ == "__main__":
    main()
