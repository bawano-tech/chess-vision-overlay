"""Refit the shipped colour head while keeping its fenshot backbone and graph."""
import argparse
import json
from pathlib import Path
from time import perf_counter

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import onnxruntime as ort
import torch
from torch.nn import functional as F

from color_branch import ColorEvidence, tensor
from corpus import OUT


def colour_head(model):
    """Load the folded graph's colour parameters into its training module."""
    parameters = {value.name.removeprefix("head."): numpy_helper.to_array(value)
                  for value in model.graph.initializer if value.name.startswith("head.features.")}
    head = ColorEvidence()
    head.load_state_dict({key: torch.from_numpy(value.copy()) for key, value in parameters.items()})
    return head


def replace_head(model, head, mix):
    """Write the trained tensors into the existing graph without re-exporting it."""
    updated = onnx.ModelProto()
    updated.CopyFrom(model)
    weights = head.state_dict()
    for initializer in updated.graph.initializer:
        if not initializer.name.startswith("head.features."):
            continue
        key = initializer.name.removeprefix("head.")
        original = torch.from_numpy(numpy_helper.to_array(initializer).copy())
        blended = torch.lerp(original, weights[key].cpu(), mix).numpy()
        initializer.CopyFrom(numpy_helper.from_array(blended, initializer.name))
    return updated


def frozen_colour_odds(model):
    """Extract the quantized backbone's six white-minus-black logits."""
    nodes = {output: node for node in model.graph.node for output in node.output}
    sigmoid, = (node for node in model.graph.node if node.op_type == "Sigmoid")
    sum_node = nodes[sigmoid.input[0]]
    if sum_node.op_type != "Add":
        raise ValueError("Expected the colour head to adjust the base logits before sigmoid")
    odds, = (name for name in sum_node.input if nodes[name].op_type == "Sub")
    graph = onnx.ModelProto()
    graph.CopyFrom(model)
    if not any(value.name == odds for value in graph.graph.value_info):
        graph.graph.value_info.append(helper.make_tensor_value_info(odds, TensorProto.FLOAT, ["n", 6]))
    return onnx.utils.Extractor(graph).extract_model(["tiles"], [odds])


def baseline_values(model, head, images, labels, indices, batch, threads):
    options = ort.SessionOptions()
    options.intra_op_num_threads = threads
    options.inter_op_num_threads = 1
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    backbone = frozen_colour_odds(model)
    session = ort.InferenceSession(backbone.SerializeToString(), sess_options=options,
                                   providers=["CPUExecutionProvider"])
    odds, prior = [], []
    start = perf_counter()
    with torch.inference_mode():
        for offset in range(0, len(indices), batch):
            ids = indices[offset:offset + batch]
            pixels = tensor(images, ids)
            values, = session.run(None, {"tiles": pixels.numpy()})
            piece_type = (labels[ids].astype(np.int64) - 1) % 6
            odds.append(torch.from_numpy(values[np.arange(len(ids)), piece_type]))
            prior.append(head(pixels).flatten())
            if (offset // batch + 1) % 50 == 0:
                print(f"Frozen backbone {min(offset + batch, len(indices))}/{len(indices)}", flush=True)
    print(f"Frozen backbone and prior head: {perf_counter() - start:.1f} s", flush=True)
    return torch.cat(odds), torch.cat(prior)


def fit(args):
    with args.corpus.with_suffix(".json").open() as file:
        records = json.load(file)
    allowed = set(args.training_sets)
    if any(record["style"] not in allowed for record in records):
        raise ValueError("Training manifest contains an evaluation-only piece set")
    labels = np.asarray([record["labels"] for record in records], dtype=np.uint8).flatten()
    images = np.memmap(args.corpus, mode="r", dtype=np.uint8, shape=(len(labels), 3072))
    clean = np.repeat([record["theme"] == "original/rendered" for record in records], 64)
    rng = np.random.default_rng(args.seed)
    torch.manual_seed(args.seed)
    boards = rng.permutation(len(records))
    count = max(1, len(boards) // 12)

    def occupied(board_ids):
        indices = (board_ids[:, None] * 64 + np.arange(64)).flatten()
        return indices[labels[indices] != 0]

    train = occupied(boards[count:])
    val = occupied(boards[:count])
    model = onnx.load(args.baseline)
    head = colour_head(model).to(memory_format=torch.channels_last)
    head.eval()
    base, prior = baseline_values(model, head, images, labels, np.r_[train, val], args.batch, args.threads)
    base_train, base_val = base.split([len(train), len(val)])
    priors, val_prior = prior.split([len(train), len(val)])
    actual = torch.from_numpy(labels[train] < 7).float()
    val_actual = torch.from_numpy(labels[val] < 7)
    anchor = torch.from_numpy(np.where(clean[train], 1.8, .65).astype(np.float32))
    val_clean = torch.from_numpy(clean[val])

    def accuracy(colour_odds):
        correct = colour_odds.gt(0).eq(val_actual)
        return correct.float().mean().item(), correct[val_clean].float().mean().item()

    opt = torch.optim.AdamW(head.parameters(), lr=args.lr, weight_decay=1e-4)
    num_steps = (len(train) + args.batch - 1) // args.batch
    sch = torch.optim.lr_scheduler.CosineAnnealingLR(opt, args.epochs * num_steps, eta_min=args.lr * .08)
    print(f"Validation baseline, all / clean: {accuracy(base_val + val_prior)}", flush=True)
    best = -1.
    for epoch in range(args.epochs):
        start = perf_counter()
        head.train()
        order = rng.permutation(len(train))
        for i in range(0, len(order), args.batch):
            indices = order[i:i + args.batch]
            opt.zero_grad(set_to_none=True)
            delta = head(tensor(images, train[indices])).flatten()
            supervised = F.binary_cross_entropy_with_logits(base_train[indices] + delta, actual[indices])
            drift = F.smooth_l1_loss(delta, priors[indices], reduction="none")
            loss = supervised + args.anchor * (drift * anchor[indices]).mean()
            loss.backward()
            opt.step()
            sch.step()

        head.eval()
        with torch.inference_mode():
            deltas = torch.cat([head(tensor(images, val[i:i + args.batch])).flatten()
                                for i in range(0, len(val), args.batch)])
            colour, clean_colour = accuracy(base_val + deltas)
        score = .75 * colour + .25 * clean_colour
        print(f"Epoch {epoch + 1}/{args.epochs}: colour {colour:.5f}, clean {clean_colour:.5f} "
              f"({perf_counter() - start:.1f} s)", flush=True)
        if score > best:
            best = score
            tmp = args.checkpoint.with_suffix(".tmp")
            torch.save(head.state_dict(), tmp)
            tmp.replace(args.checkpoint)


def export(args):
    model = onnx.load(args.baseline)
    head = ColorEvidence()
    head.load_state_dict(torch.load(args.checkpoint, weights_only=True))
    candidate = replace_head(model, head, args.mix)
    onnx.checker.check_model(candidate)
    onnx.save(candidate, args.output)
    print(f"{args.output}: {args.output.stat().st_size} bytes")


if __name__ == "__main__":
    from corpus import EXTRA_SETS, training_sets

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--threads", type=int, choices=range(1, 7), default=4)
    parser.add_argument("--baseline", type=Path, default=OUT / "baseline.onnx")
    parser.add_argument("--checkpoint", type=Path, required=True)
    actions = parser.add_subparsers(dest="action", required=True)
    training = actions.add_parser("fit")
    training.add_argument("--corpus", type=Path, default=OUT / "worker-train.u8")
    training.add_argument("--epochs", type=int, default=8)
    training.add_argument("--batch", type=int, default=256)
    training.add_argument("--seed", type=int, default=558031)
    training.add_argument("--lr", type=float, default=.00045)
    training.add_argument("--anchor", type=float, default=.06)
    packaging = actions.add_parser("export")
    packaging.add_argument("--mix", type=float, required=True)
    packaging.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.training_sets = training_sets(EXTRA_SETS)
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    args.checkpoint.parent.mkdir(exist_ok=True, parents=True)
    if args.action == "export" and not 0 <= args.mix <= 1:
        parser.error("--mix must be within [0, 1]")
    (fit if args.action == "fit" else export)(args)
