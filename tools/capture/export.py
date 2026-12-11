"""Composite the two real browser viewports and frame the README and store assets."""
import argparse
from io import BytesIO
from pathlib import Path
import json
import shutil
import subprocess

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

MIDNIGHT = "#050A14"
NAVY = "#0B1221"
CLIPS = {
    "blunder": (19, 10, "Evaluation swings after a blunder"),
    "arrows": (25, 10, "Best move drawn on the video"),
    "explore": (34.75, 10, "Play a line, then jump back"),
}
STILLS = {
    "following": "Follow the video",
    "arrows": "Best move drawn on the video",
    "engine": "Engine lines and evaluation",
    "explore": "Explore a line",
    "settings": "Runs on your computer, no account",
}


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                    "-filter_threads", "1", "-filter_complex_threads", "1", *map(str, args)],
                   check=True, timeout=150)


def font(assets, weight, size):
    with TTFont(assets / "fonts" / f"nunito-{weight}.woff2") as source:
        source.flavor = None
        sfnt = BytesIO()
        source.save(sfnt)
    sfnt.seek(0)
    return ImageFont.truetype(sfnt, size)


def rounded_mask(size, radius, pad=0):
    width, height = size
    scale = 4
    mask = Image.new("L", (width * scale, height * scale))
    ImageDraw.Draw(mask).rounded_rectangle(
        (pad * scale, pad * scale, (width - pad) * scale - 1, (height - pad) * scale - 1),
        radius * scale, fill=255)
    return mask.resize(size, Image.Resampling.LANCZOS)


def frame_art(size, caption, face):
    art = Image.new("RGBA", size, MIDNIGHT)
    art.paste((0, 0, 0, 0), (0, 0, *size), rounded_mask(size, 12, 24))
    ascent, descent = face.getmetrics()
    width = round(face.getlength(caption)) + 32
    height = ascent + descent + 20
    pill = Image.new("RGBA", (width, height), NAVY)
    pill.putalpha(rounded_mask(pill.size, 12).point(lambda value: round(value * .9)))
    ImageDraw.Draw(pill).text((16, 10 + ascent), caption, font=face, anchor="ls", fill="white")
    art.alpha_composite(pill, (24, size[1] - height - 24))
    return art


def composite(take, name, size):
    with Image.open(take / (name + "-video.png")) as video, Image.open(take / (name + "-panel.png")) as panel:
        width, height = size
        # The store canvas is taller. Trim the blank span between the board and
        # the title strip's right-hand label to keep the two viewports undistorted.
        inner_width, inner_height = width - 48, height - 48
        seam = round(panel.width * inner_height / panel.height)
        video_width = inner_width - seam
        crop_width = round(video_width * video.height / inner_height)
        strip_gap = video.width - crop_width
        cut = round(video.width * .64)
        cropped_video = Image.new("RGB", (crop_width, video.height))
        cropped_video.paste(video.crop((0, 0, cut, video.height)))
        cropped_video.paste(video.crop((cut + strip_gap, 0, video.width, video.height)), (cut, 0))
        surface = Image.new("RGBA", size, MIDNIGHT)
        surface.paste(cropped_video.resize((video_width, inner_height), Image.Resampling.LANCZOS), (24, 24))
        surface.paste(panel.resize((seam, inner_height), Image.Resampling.LANCZOS), (24 + video_width, 24))
        return surface


def promo(assets, out):
    tile = Image.new("RGBA", (440, 280), MIDNIGHT)
    with Image.open(assets / "icon/icon512.png") as original:
        icon = original.convert("RGBA").resize((106, 106), Image.Resampling.LANCZOS)
    tile.alpha_composite(icon, ((440 - icon.width) // 2, 54))
    ImageDraw.Draw(tile).text((220, 198), "Chess Board Vision", anchor="mm",
                              font=font(assets, 700, 32), fill="white")
    tile.convert("RGB").save(out / "promo-tile.png", optimize=True)


def export_clips(take, out, raw, face):
    for name, (start, length, caption) in CLIPS.items():
        overlay = take / "framing.png"
        frame_art((960, 562), caption, face).save(overlay)
        filters = ("[0:v]fps=15,scale=912:514:flags=lanczos,setsar=1,format=rgb24,"
                   "pad=960:562:24:24:color=0x050A14[base];[base][1:v]overlay=format=rgb")
        source = ("-ss", start, "-t", length, "-i", raw, "-i", overlay, "-t", length)
        mp4 = out / f"gif-{name}.mp4"
        ffmpeg(*source, "-filter_complex", filters,
               "-an", "-c:v", "libx264", "-threads", "2", "-crf", "17",
               "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4)
        gif = out / f"gif-{name}.gif"
        ffmpeg(*source, "-filter_complex", filters +
               ",split[clip][palette];[palette]palettegen=stats_mode=full[p];"
               "[clip][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle",
               "-loop", "0", gif)
        if gif.stat().st_size >= 8_000_000:
            raise RuntimeError(f"{gif.name} exceeds 8 MB")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("take", type=Path)
    parser.add_argument("assets", type=Path)
    args = parser.parse_args()
    take = args.take
    assets = args.assets
    out = assets / "out"
    out.mkdir(exist_ok=True)
    promo(assets, out)
    replay = Path(__file__).resolve().parents[2] / "bench/out/videos/demo-replay.mp4"
    shutil.copyfile(replay, out / replay.name)

    metadata = json.loads((take / "take.json").read_text())
    raw = out / "raw-demo.mp4"
    ffmpeg("-framerate", metadata["fps"], "-i", take / "video/%04d.jpg",
           "-framerate", metadata["fps"], "-i", take / "panel/%04d.jpg",
           "-filter_complex", "[0:v][1:v]hstack=inputs=2", "-an",
           "-c:v", "libx264", "-threads", "3", "-preset", "fast", "-crf", "16",
           "-pix_fmt", "yuv420p", "-movflags", "+faststart", raw)

    face = font(assets, 600, 22)
    export_clips(take, out, raw, face)

    for name, caption in STILLS.items():
        size = (1280, 800)
        photo = composite(take, name, size)
        photo.alpha_composite(frame_art(size, caption, face))
        photo.convert("RGB").save(out / f"store-{name}.png", optimize=True)


if __name__ == "__main__":
    main()
