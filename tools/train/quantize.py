"""Calibrate int8 convolutions using grayscale training boards only."""
import argparse
from pathlib import Path

import numpy as np
from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static

from corpus import OUT


class TrainingCalibration(CalibrationDataReader):
    def __init__(self, corpus):
        rng = np.random.default_rng(413)
        with np.load(corpus) as data:
            tiles = data["tiles"]
            self.tiles = iter(tiles[rng.choice(len(tiles), 96, replace=False)])

    def get_next(self):
        board = next(self.tiles, None)
        return None if board is None else {"tiles": board.astype(np.float32) / 255}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=OUT / "original.onnx")
    parser.add_argument("--corpus", type=Path, default=OUT / "train.npz")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    quantize_static(
        str(args.model), str(args.output), TrainingCalibration(args.corpus), quant_format=QuantFormat.QOperator,
        activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8, per_channel=True, op_types_to_quantize=["Conv"],
    )
    print(f"{args.output}: {args.output.stat().st_size} bytes")
