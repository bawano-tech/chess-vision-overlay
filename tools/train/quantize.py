"""Calibrate int8 convolutions using training boards only."""
import argparse
from pathlib import Path

import numpy as np
import onnx
from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static

from corpus import OUT


class TrainingCalibration(CalibrationDataReader):
    def __init__(self, corpus, tile_shape):
        self.tile_shape = tile_shape
        rng = np.random.default_rng(413)
        with np.load(corpus) as data:
            tiles = data["tiles"]
            self.tiles = iter(tiles[rng.choice(len(tiles), 96, replace=False)])

    def get_next(self):
        board = next(self.tiles, None)
        return None if board is None else {"tiles": board.reshape(-1, *self.tile_shape).astype(np.float32) / 255}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=OUT / "original.onnx")
    parser.add_argument("--corpus", type=Path, default=OUT / "train.npz")
    parser.add_argument("--conv-index", type=int, help="Only quantize this zero-based convolution index")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    graph = onnx.load(args.model).graph
    tile_shape = tuple(dim.dim_value for dim in graph.input[0].type.tensor_type.shape.dim[1:])
    if tile_shape not in ((1024,), (3, 32, 32)):
        parser.error("Calibration expects flat grayscale or channel-first RGB tiles")
    selected = None
    if args.conv_index is not None:
        convolutions = [node.name for node in graph.node if node.op_type == "Conv"]
        if not 0 <= args.conv_index < len(convolutions):
            parser.error("--conv-index is outside the graph's convolution list")
        selected = [convolutions[args.conv_index]]
    quantize_static(
        str(args.model), str(args.output), TrainingCalibration(args.corpus, tile_shape), quant_format=QuantFormat.QOperator,
        activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8, per_channel=True,
        op_types_to_quantize=["Conv"], nodes_to_quantize=selected,
    )
    print(f"{args.output}: {args.output.stat().st_size} bytes")
