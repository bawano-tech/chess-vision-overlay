"""Regression checks for the held-out split and model input contract."""
import subprocess
import unittest

import chess
import numpy as np
from PIL import Image

from corpus import LABELS, OUT, ROOT, training_sets, board_labels, to_tiles
from models import load_fenshot
import torch


class PipelineTest(unittest.TestCase):
    def test_explicit_extra_set_allowlist_cannot_include_bench_test_sets(self):
        with self.assertRaises(ValueError):
            training_sets(["firi"])
        self.assertIn("totoy", training_sets(["totoy"]))

    def test_tile_pixels_and_fen_labels_share_screen_order(self):
        image = Image.new("RGB", (256, 256))
        image.paste((255, 0, 0), (0, 224, 32, 256))
        tiles = to_tiles(image, (0, 0, 256, 256))
        self.assertEqual(tiles.shape, (64, 1024))
        np.testing.assert_allclose(tiles[0], .299, atol=1e-6)
        np.testing.assert_array_equal(tiles[56], 0)
        rgb_tiles = to_tiles(image, (0, 0, 256, 256), channels=3)
        self.assertEqual(rgb_tiles.shape, (64, 3072))
        np.testing.assert_array_equal(rgb_tiles[0, :1024], 1)
        np.testing.assert_array_equal(rgb_tiles[0, 1024:], 0)
        board = chess.Board()
        self.assertEqual(LABELS[board_labels(board, False)[0]], "R")
        self.assertEqual(LABELS[board_labels(board, True)[0]], "r")

    def test_checkpoint_matches_fenshot(self):
        torch.set_num_threads(1)
        model_path = OUT / "original.onnx"
        pixels = np.random.default_rng(42).random((64, 1024), dtype=np.float32)
        result = subprocess.run(
            ["node", str(ROOT / "tools/train/parity.mjs"), str(model_path)],
            input=pixels.tobytes(), stdout=subprocess.PIPE, check=True, timeout=60,
        )
        expected = np.frombuffer(result.stdout, dtype=np.float32).reshape(64, 13)
        model = load_fenshot(model_path).eval()
        with torch.inference_mode():
            actual = model(torch.from_numpy(pixels)).softmax(1).numpy()
        np.testing.assert_allclose(actual, expected, rtol=1e-4, atol=1e-5)

    def test_colour_head_preserves_empty_and_piece_type_marginals(self):
        from color_branch import ColorClassifier, ColorEvidence

        torch.set_num_threads(1)
        base = load_fenshot(OUT / "original.onnx").eval()
        head = ColorEvidence().eval()
        head.features[-1].bias.data.fill_(5)
        model = ColorClassifier(base, head).eval()
        rng = np.random.default_rng(42)
        pixels = torch.from_numpy(rng.random((8, 3, 32, 32), dtype=np.float32))
        with torch.inference_mode():
            original = base(model.grayscale(pixels)).softmax(1)
            corrected = model(pixels)
        torch.testing.assert_close(original[:, :1], corrected[:, :1])
        torch.testing.assert_close(original[:, 1:7] + original[:, 7:], corrected[:, 1:7] + corrected[:, 7:])

    def test_deployed_wasm_model_preserves_shape_and_empty_probabilities(self):
        pixels = np.random.default_rng(42).random((64, 3, 32, 32), dtype=np.float32)

        def probabilities(model):
            result = subprocess.run(
                ["node", str(ROOT / "tools/train/parity.mjs"), str(model)],
                input=pixels.tobytes(), stdout=subprocess.PIPE, check=True, timeout=60,
            )
            return np.frombuffer(result.stdout, dtype=np.float32).reshape(64, 13)

        baseline = probabilities(OUT / "baseline.onnx")
        deployed = probabilities(ROOT / "public/models/piece-classifier.onnx")
        np.testing.assert_allclose(deployed[:, 0], baseline[:, 0], rtol=2e-6, atol=2e-6)
        np.testing.assert_allclose(deployed[:, 1:7] + deployed[:, 7:],
                                   baseline[:, 1:7] + baseline[:, 7:], rtol=2e-6, atol=2e-6)

    def test_refitting_replaces_only_the_colour_head_initializers(self):
        import onnx
        from worker_refit import colour_head, replace_head

        baseline = onnx.load(OUT / "baseline.onnx")
        head = colour_head(baseline)
        after = replace_head(baseline, head, mix=0.5)
        self.assertEqual(list(baseline.graph.node), list(after.graph.node))
        for before, current in zip(baseline.graph.initializer, after.graph.initializer, strict=True):
            self.assertEqual(before.name, current.name)
            np.testing.assert_array_equal(onnx.numpy_helper.to_array(before),
                                          onnx.numpy_helper.to_array(current))
        with torch.no_grad():
            head.features[-1].bias.add_(1)
        after = replace_head(baseline, head, mix=0.5)
        changed = [before.name for before, current in zip(
            baseline.graph.initializer, after.graph.initializer, strict=True
        ) if not np.array_equal(onnx.numpy_helper.to_array(before), onnx.numpy_helper.to_array(current))]
        self.assertEqual(changed, ["head.features.9.bias"])

    def test_extracts_the_same_quantized_odds_and_features_for_linear_calibration(self):
        import onnx
        import onnxruntime as ort
        from worker_refit import frozen_colour_odds

        model = onnx.load(OUT / "baseline.onnx")
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        pixels = np.random.default_rng(42).random((4, 3, 32, 32), dtype=np.float32)
        plain = frozen_colour_odds(model)
        combined = frozen_colour_odds(model, include_features=True)
        session = ort.InferenceSession(plain.SerializeToString(), sess_options=options)
        merged = ort.InferenceSession(combined.SerializeToString(), sess_options=options)
        expected, = session.run(None, {"tiles": pixels})
        actual, features = merged.run(None, {"tiles": pixels})
        np.testing.assert_allclose(actual, expected, rtol=2e-6, atol=2e-6)
        self.assertEqual(features.shape, (4, 48))


if __name__ == "__main__":
    unittest.main()
