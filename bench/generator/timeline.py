"""A frame-indexed schedule shared by the renderer and truth writer."""
from dataclasses import dataclass, field
from pathlib import Path
import random

import chess
import chess.pgn


@dataclass
class Event:
    begin: int
    end: int
    move: chess.Move
    drag: bool
    before: chess.Board
    after: chess.Board
    truth: dict


@dataclass
class Section:
    start: int
    end: int
    game: dict | None = None
    events: list[Event] = field(default_factory=list)


def load_games(path: Path):
    with path.open(encoding="utf-8") as file:
        while game := chess.pgn.read_game(file):
            if game.errors:
                raise ValueError(f"Invalid source game {game.headers['Site']}")
            yield game


def rect_at(scenario, frame):
    layout = scenario.get("layout")
    if layout and frame >= round(scenario["fps"] * layout["at"]):
        return layout["board"]
    return scenario["board"]


def rect_json(rect):
    x, y, size = rect
    return dict(x=x, y=y, width=size, height=size)


def make_timeline(scenario, games):
    fps = scenario["fps"]
    rng = random.Random(scenario["seed"])
    entries = scenario["segments"]
    sections = []
    for index, entry in enumerate(entries):
        start = round(entry["at"] * fps)
        end = round((entries[index + 1]["at"] if index + 1 < len(entries) else scenario["duration"]) * fps)
        section = Section(start, end)
        sections.append(section)
        if "game" not in entry:
            continue
        game = games[entry["game"]]
        moves = list(game.mainline_moves())
        skip = entry.get("skip", 0)
        board = game.board()
        for move in moves[:skip]:
            board.push(move)
        section.game = dict(startFen=board.fen(), startTime=start / fps, endTime=end / fps,
                            flipped=entry["flipped"], boardRect=rect_json(rect_at(scenario, start)),
                            moves=[], source=game.headers["Site"])
        if "kind" in entry:
            section.game["kind"] = entry["kind"]
        layout = scenario.get("layout")
        if layout and start < round(layout["at"] * fps) < end:
            section.game["boardRects"] = [dict(time=layout["at"], **rect_json(layout["board"]))]
        previous = start
        for ply, move in enumerate(moves[skip:]):
            drag = scenario["drag"] and ply % 7 == 2
            animation = round(fps * rng.uniform(.65, 1.4)) if drag else rng.randint(
                (fps * 15 + 99) // 100, fps * 30 // 100)
            if scenario["rapid"] and ply % 9 in (4, 5):
                gap = round(.3 * fps)
            else:
                gap = round(fps * rng.uniform(1, 4))
            finish = previous + max(gap, animation + 1)
            if finish + round(.4 * fps) >= end:
                break
            before = board.copy(stack=False)
            san = board.san(move)
            board.push(move)
            truth = dict(uci=move.uci(), san=san, fenAfter=board.fen(), time=finish / fps)
            section.events.append(Event(finish - animation, finish, move, drag, before, board.copy(stack=False), truth))
            section.game["moves"].append(truth)
            previous = finish
    return sections


def make_truth(scenario, sections):
    return dict(name=scenario["name"], duration=scenario["duration"], fps=scenario["fps"],
                games=[s.game for s in sections if s.game is not None],
                noBoard=[dict(startTime=s.start / scenario["fps"], endTime=s.end / scenario["fps"])
                         for s in sections if s.game is None])
