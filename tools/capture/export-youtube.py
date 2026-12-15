"""Frame a record-youtube.mjs take as README clips, store screenshots and a 30 s demo.

Usage: python tools/capture/export-youtube.py <take dir> <assets dir> <out dir>
The assets dir holds fonts/nunito-{600,700}.woff2 and icon/icon512.png.
"""
import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw

from export import MIDNIGHT, NAVY, ffmpeg, font, rounded_mask

STORE = (1280, 800)
GIF_WIDTH = 960
PAD = 24
# Video-page crop, in CSS pixels across the theatre-mode player: the board and its
# margin, leaving out the title card on the right of the demo video.
CROP_RIGHT = 740
CLIPS = {
    "arrows": (14.5, 10, "Best moves drawn on the video's board"),
    "blunder": (25.5, 8.4, "Evaluation swings after a blunder"),
    "explore": (33.3, 10, "Try your own moves, then jump back"),
}
STILLS = {
    "following": "Follows the game in any recorded chess video",
    "arrows": "Best moves drawn on the video's board",
    "engine": "Stockfish 17.1: evaluation and best lines",
    "explore": "Try your own moves, then jump back",
    "settings": "Runs on your computer, no account",
}
DEMO = [  # (start, length, caption) in video time; then a 3 s end card
    (5.5, 6.0, "Follows the game in any recorded chess video"),
    (15.0, 7.8, "Best moves drawn on the video's board"),
    (28.6, 4.8, "Evaluation swings after a blunder"),
    (33.4, 8.4, "Try your own moves, then jump back"),
]
END_SECONDS = 3


def geometry(take):
    meta = json.loads((take / "take.json").read_text())
    scale = meta["scale"]
    player = meta["player"]
    height = player["height"] * scale
    panel_width = meta["panel"]["width"] * scale
    inner = (STORE[0] - 2 * PAD, STORE[1] - 2 * PAD)
    video_width = round(height * inner[0] / inner[1]) - panel_width
    video_width -= video_width % 2
    right = CROP_RIGHT * scale
    return meta, dict(scale=scale, top=player["y"] * scale, height=height, left=right - video_width,
                      video_width=video_width, panel_width=panel_width)


def caption_art(size, caption, face, radius=12):
    """Midnight frame with a rounded window and a caption pill in the bottom left."""
    art = Image.new("RGBA", size, MIDNIGHT)
    art.paste((0, 0, 0, 0), (0, 0, *size), rounded_mask(size, radius, PAD))
    if caption:
        ascent, descent = face.getmetrics()
        width = round(face.getlength(caption)) + 32 + 18
        height = ascent + descent + 16
        pill = Image.new("RGBA", (width, height), NAVY)
        pill.putalpha(rounded_mask(pill.size, 12).point(lambda value: round(value * .9)))
        draw = ImageDraw.Draw(pill)
        dot = height // 2
        draw.ellipse((16, dot - 4, 24, dot + 4), fill="#22D3EE")
        draw.text((16 + 18, 8 + ascent), caption, font=face, anchor="ls", fill="white")
        art.alpha_composite(pill, (PAD * 2, size[1] - height - PAD - 4))
    return art


def still(take, name, g):
    with Image.open(take / f"{name}-video.png") as video, Image.open(take / f"{name}-panel.png") as panel:
        crop = video.crop((g["left"], 0, g["left"] + g["video_width"], g["height"]))
        joined = Image.new("RGB", (g["video_width"] + panel.width, g["height"]))
        joined.paste(crop)
        joined.paste(panel, (g["video_width"], 0))
    return joined


def raw_demo(take, g, out, fps):
    """The full take as one side-by-side recording at device resolution."""
    raw = out / "raw-demo.mp4"
    video = (f"[0:v]crop={g['video_width']}:{g['height']}:{g['left']}:{g['top']}[v];"
             f"[v][1:v]hstack=inputs=2")
    ffmpeg("-framerate", fps, "-i", take / "video/%04d.jpg", "-framerate", fps, "-i", take / "panel/%04d.jpg",
           "-filter_complex", video, "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "16",
           "-pix_fmt", "yuv420p", "-movflags", "+faststart", raw)
    return raw


def framed_filter(width, height, fps):
    inner_w, inner_h = width - 2 * PAD, height - 2 * PAD
    return (f"[0:v]fps={fps},scale={inner_w}:{inner_h}:flags=lanczos,setsar=1,format=rgb24,"
            f"pad={width}:{height}:{PAD}:{PAD}:color=0x050A14[base];[base][1:v]overlay=format=rgb")


def export_clips(raw, g, out, face, scratch):
    total = g["video_width"] + g["panel_width"]
    height = round((GIF_WIDTH - 2 * PAD) * g["height"] / total) + 2 * PAD
    height += height % 2
    for name, (start, length, caption) in CLIPS.items():
        overlay = scratch / f"frame-{name}.png"
        caption_art((GIF_WIDTH, height), caption, face).save(overlay)
        filters = framed_filter(GIF_WIDTH, height, 15)
        source = ("-ss", start, "-t", length, "-i", raw, "-i", overlay, "-t", length)
        ffmpeg(*source, "-filter_complex", filters, "-an", "-c:v", "libx264", "-crf", "18",
               "-pix_fmt", "yuv420p", "-movflags", "+faststart", out / f"gif-{name}.mp4")
        gif = out / f"gif-{name}.gif"
        ffmpeg(*source, "-filter_complex", filters +
               ",split[clip][palette];[palette]palettegen=stats_mode=full[p];"
               "[clip][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle", "-loop", "0", gif)
        if gif.stat().st_size >= 8_000_000:
            raise RuntimeError(f"{gif.name} exceeds 8 MB")


def end_card(assets, size):
    card = Image.new("RGB", size, MIDNIGHT)
    with Image.open(assets / "icon/icon512.png") as original:
        icon = original.convert("RGBA").resize((220, 220), Image.Resampling.LANCZOS)
    card.paste(icon, ((size[0] - icon.width) // 2, 250), icon)
    draw = ImageDraw.Draw(card)
    draw.text((size[0] // 2, 560), "Chess Board Vision", anchor="mm", font=font(assets, 700, 84), fill="white")
    draw.text((size[0] // 2, 650), "Free · open source · Chrome", anchor="mm", font=font(assets, 600, 40),
              fill="#AEBBCD")
    draw.text((size[0] // 2, 940), "by SMJ Dynamics · smj.dev", anchor="mm", font=font(assets, 600, 30),
              fill="#94A3B8")
    return card


def export_demo(raw, assets, out, scratch):
    size = (1920, 1080)
    face = font(assets, 600, 40)
    parts = []
    for index, (start, length, caption) in enumerate(DEMO):
        overlay = scratch / f"demo-frame-{index}.png"
        caption_art(size, caption, face, 16).save(overlay)
        part = scratch / f"demo-{index}.mp4"
        ffmpeg("-ss", start, "-t", length, "-i", raw, "-i", overlay, "-t", length,
               "-filter_complex", f"[0:v]fps=30,scale=-2:{size[1] - 2 * PAD}:flags=lanczos,setsar=1,"
               f"pad={size[0]}:{size[1]}:(ow-iw)/2:{PAD}:color=0x050A14[base];[base][1:v]overlay=format=auto",
               "-an", "-c:v", "libx264", "-crf", "17", "-pix_fmt", "yuv420p", part)
        parts.append(part)
    card = scratch / "end-card.png"
    end_card(assets, size).save(card)
    ending = scratch / "demo-end.mp4"
    ffmpeg("-loop", "1", "-framerate", 30, "-t", END_SECONDS, "-i", card,
           "-c:v", "libx264", "-crf", "17", "-pix_fmt", "yuv420p", ending)
    parts.append(ending)
    listing = scratch / "demo-parts.txt"
    listing.write_text("".join(f"file '{part.resolve()}'\n" for part in parts))
    ffmpeg("-f", "concat", "-safe", 0, "-i", listing, "-c:v", "libx264", "-crf", "17",
           "-pix_fmt", "yuv420p", "-movflags", "+faststart", out / "demo-30s.mp4")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("take", type=Path)
    parser.add_argument("assets", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    out = args.out
    scratch = out / "work"
    scratch.mkdir(parents=True, exist_ok=True)
    meta, g = geometry(args.take)

    store_face = font(args.assets, 600, 28)
    for name, caption in STILLS.items():
        joined = still(args.take, name, g)
        inner = (STORE[0] - 2 * PAD, STORE[1] - 2 * PAD)
        surface = Image.new("RGBA", STORE, MIDNIGHT)
        surface.paste(joined.resize(inner, Image.Resampling.LANCZOS), (PAD, PAD))
        surface.alpha_composite(caption_art(STORE, caption, store_face))
        surface.convert("RGB").save(out / f"store-{name}.png", optimize=True)

    raw = raw_demo(args.take, g, out, meta["fps"])
    export_clips(raw, g, out, font(args.assets, 600, 22), scratch)
    export_demo(raw, args.assets, out, scratch)


if __name__ == "__main__":
    main()
