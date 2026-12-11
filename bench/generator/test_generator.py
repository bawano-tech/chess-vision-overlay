from collections import Counter
import json
import unittest

import chess

from timeline import load_games, make_timeline
from render import render_board, frame_squares, pixel_bounds, sprite
from paths import DATA


class GeneratorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.scenarios = json.loads((DATA / "scenarios.json").read_text())
        cls.games = list(load_games(DATA / "games.pgn"))

    def test_suites_cover_all_assets_and_every_timeline_replays(self):
        self.assertEqual(len(self.scenarios["smoke"]), 4)
        self.assertEqual(len(self.scenarios["standard"]), 30)
        standard = self.scenarios["standard"]
        frequencies = Counter(scenario["pieces"] for scenario in standard)
        manifest = json.loads((DATA / "piece-sets.json").read_text())
        held_out = {item["name"] for item in manifest["sets"] if item["split"] == "test"}
        self.assertEqual(set(frequencies), held_out)
        self.assertEqual(sorted(frequencies.values()), [6] * 5)
        self.assertEqual(len(self.games), 200)

        for key in ("theme", "position", "arrows", "highlight", "fps", "crf"):
            self.assertGreaterEqual(min(Counter(scenario[key] for scenario in standard).values()), 3)
        for key in ("facecam", "panels", "cursor", "drag", "premove", "rapid", "layout"):
            self.assertGreaterEqual(sum(bool(scenario.get(key)) for scenario in standard), 3)
        self.assertEqual({tuple(scenario["canvas"]) for scenario in standard}, {(1280, 720), (1920, 1080)})
        self.assertGreaterEqual(sum(not scenario["coordinates"] for scenario in standard), 3)
        self.assertGreaterEqual(sum(any("game" not in segment for segment in scenario["segments"])
                                    for scenario in standard), 3)
        self.assertGreaterEqual(sum(any(segment.get("kind") == "jump" for segment in scenario["segments"])
                                    for scenario in standard), 3)

        for suite in self.scenarios.values():
            for scenario in suite:
                fps = scenario["fps"]
                self.assertGreaterEqual(scenario["duration"], 30)
                timeline = make_timeline(scenario, self.games)
                for section in timeline:
                    if section.game is None:
                        continue
                    board = chess.Board(section.game["startFen"])
                    for event in section.events:
                        with self.subTest(scenario=scenario["name"], move=event.move):
                            self.assertEqual(board.san(event.move), event.truth["san"])
                            self.assertGreater(event.end, event.begin)
                            self.assertLess(event.end, section.end)
                            self.assertEqual(event.truth["time"], event.end / fps)
                            board.push(event.move)
                            self.assertEqual(board.fen(), event.truth["fenAfter"])

    def test_board_rectangles_stay_in_requested_bounds_after_layout_switches(self):
        for suite in self.scenarios.values():
            for scenario in suite:
                width, height = scenario["canvas"]
                rects = [scenario["board"]]
                if scenario.get("layout"):
                    rects.append(scenario["layout"]["board"])
                for x, y, size in rects:
                    with self.subTest(scenario=scenario["name"], rect=(x, y, size)):
                        self.assertTrue(280 <= size <= 900)
                        self.assertTrue(0 <= x and x + size <= width)
                        self.assertTrue(0 <= y and y + size <= height)

    def test_all_piece_sprites_rasterize_and_mono_distinguishes_colours(self):
        manifest = json.loads((DATA / "piece-sets.json").read_text())
        for item in manifest["sets"]:
            for symbol in "PNBRQKpnbrqk":
                self.assertIsNotNone(sprite(item["name"], symbol, 64).getbbox())
        self.assertNotEqual(sprite("mono", "K", 64).tobytes(), sprite("mono", "k", 64).tobytes())

    def test_flipped_tiles_and_non_divisible_board_size(self):
        board = chess.Board()
        squares = list(frame_squares(True))
        self.assertEqual(squares[0], chess.H1)
        self.assertEqual(squares[-1], chess.A8)
        self.assertEqual(pixel_bounds(900)[-1], 900)
        scenario = self.scenarios["smoke"][0]
        image = render_board(scenario, board, 280, True, None, None, None)
        self.assertEqual((image.mode, image.size), ("RGB", (280, 280)))


if __name__ == "__main__":
    unittest.main()
