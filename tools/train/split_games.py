"""Write disjoint game inputs for the labelled tile exporter."""
import chess.pgn
import json

from corpus import DATA, OUT, load_games


if __name__ == "__main__":
    scenarios = json.loads((DATA / "scenarios.json").read_text())
    video_games = {segment["game"] for suite in scenarios.values() for video in suite
                   for segment in video["segments"] if "game" in segment}
    OUT.mkdir(parents=True, exist_ok=True)
    with (OUT / "train.pgn").open("w") as train, (OUT / "test.pgn").open("w") as test:
        for index, game in enumerate(load_games(DATA / "games.pgn")):
            print(game, file=test if index in video_games else train, end="\n\n")
