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


def frozen_colour_odds(model, include_features=False):
    """Extract the quantized backbone's six white-minus-black logits."""
    nodes = {output: node for node in model.graph.node for output in node.output}
    sigmoid, = (node for node in model.graph.node if node.op_type == "Sigmoid")
    sum_node = nodes[sigmoid.input[0]]
    if sum_node.op_type != "Add":
        raise ValueError("Expected the colour head to adjust the base logits before sigmoid")
    odds, = (name for name in sum_node.input if nodes[name].op_type == "Sub")
    graph = onnx.ModelProto()
    graph.CopyFrom(model)
    outputs = [(odds, 6)]
    if include_features:
        projection, = (node for node in graph.graph.node if "head.features.9.weight" in node.input)
        outputs.append((projection.input[0], 48))
    available = {value.name for value in graph.graph.value_info}
    for name, width in outputs:
        if name not in available:
            graph.graph.value_info.append(helper.make_tensor_value_info(name, TensorProto.FLOAT, ["n", width]))
    return onnx.utils.Extractor(graph).extract_model(["tiles"], [name for name, _ in outputs])


def ort_session(model, threads):
    options = ort.SessionOptions()
    options.intra_op_num_threads = threads
    options.inter_op_num_threads = 1
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    return ort.InferenceSession(model.SerializeToString(), sess_options=options, providers=["CPUExecutionProvider"])


def baseline_values(model, head, images, labels, indices, batch, threads):
    session = ort_session(frozen_colour_odds(model), threads)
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


def training_tiles(args, rng):
    with args.corpus.with_suffix(".json").open() as file:
        records = json.load(file)
    allowed = set(args.training_sets)
    if any(record["style"] not in allowed for record in records):
        raise ValueError("Training manifest contains an evaluation-only piece set")
    labels = np.asarray([record["labels"] for record in records], dtype=np.uint8).flatten()
    images = np.memmap(args.corpus, mode="r", dtype=np.uint8, shape=(len(labels), 3072))
    clean = np.repeat([record["theme"] == "original/rendered" for record in records], 64)
    boards = rng.permutation(len(records))
    count = max(1, len(boards) // 12)

    def occupied(board_ids):
        indices = (board_ids[:, None] * 64 + np.arange(64)).flatten()
        return indices[labels[indices] != 0]

    return images, labels, clean, occupied(boards[count:]), occupied(boards[:count])


def fit(args):
    rng = np.random.default_rng(args.seed)
    torch.manual_seed(args.seed)
    images, labels, clean, train, val = training_tiles(args, rng)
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
    limit = min(args.epochs, args.stop_after_epochs or args.epochs)
    for epoch in range(limit):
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
            step = i // args.batch + 1
            if step % 40 == 0:
                print(f"Epoch {epoch + 1} batch {step}/{num_steps} ({perf_counter() - start:.1f} s)", flush=True)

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



def fit_linear(args):
    """Fit the final projection on cached features from the deployed colour head."""
    start = perf_counter()
    rng = np.random.default_rng(args.seed)
    images, labels, clean, train, val = training_tiles(args, rng)
    train = rng.permutation(train)[:args.train_tiles]
    ids = np.r_[train, val]
    model = onnx.load(args.baseline)
    head = colour_head(model)
    session = ort_session(frozen_colour_odds(model, include_features=True), args.threads)
    all_features, all_odds = [], []
    for offset in range(0, len(ids), args.batch):
        batch = ids[offset:offset + args.batch]
        pixels = tensor(images, batch)
        odds, features = session.run(None, {"tiles": pixels.numpy()})
        piece = (labels[batch].astype(np.int64) - 1) % 6
        all_odds.append(odds[np.arange(len(batch)), piece])
        all_features.append(features)
        if (offset // args.batch + 1) % 20 == 0:
            print(f"Cached {offset + len(batch)}/{len(ids)} occupied tiles", flush=True)
    del session
    print(f"Quantized logits and head features: {perf_counter() - start:.1f} s", flush=True)

    features = torch.from_numpy(np.concatenate(all_features)).double()
    odds = torch.from_numpy(np.concatenate(all_odds)).double()
    design = torch.cat((features, torch.ones((features.shape[0], 1), dtype=features.dtype)), dim=1)
    target = torch.from_numpy(labels[ids] < 7).double()
    clean_weight = torch.from_numpy(np.where(clean[ids], 1.8, .65)).double()
    count = len(train)
    projection = head.features[-1]
    initial = torch.cat((projection.weight.detach().flatten(), projection.bias.detach())).double()
    prior = (design @ initial).clamp(-12., 12.)
    weights = torch.nn.Parameter(initial.clone())
    optim = torch.optim.LBFGS([weights], max_iter=60, line_search_fn="strong_wolfe")

    def closure():
        optim.zero_grad(set_to_none=True)
        delta = (design[:count] @ weights).clamp(-12., 12.)
        supervised = F.binary_cross_entropy_with_logits(odds[:count] + delta, target[:count])
        drift = F.smooth_l1_loss(delta, prior[:count], reduction="none")
        loss = supervised + args.anchor * (drift * clean_weight[:count]).mean()
        loss += .002 * (weights - initial).square().sum()
        loss.backward()
        return loss

    optim.step(closure)
    with torch.no_grad():
        actual = target[count:].bool()
        clean_val = clean_weight[count:].gt(1)
        for label, params in (("baseline", initial), ("calibrated", weights)):
            colour = odds[count:] + (design[count:] @ params).clamp(-12., 12.)
            correct = colour.gt(0).eq(actual)
            print(f"Validation {label}, all / clean: "
                  f"{correct.double().mean().item():.5f} / {correct[clean_val].double().mean().item():.5f}", flush=True)
        projection.weight.copy_(weights[:-1].reshape_as(projection.weight))
        projection.bias.copy_(weights[-1:])
    torch.save(head.state_dict(), args.checkpoint)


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
    training.add_argument("--stop-after-epochs", type=int,
                          help="Stop early without changing the schedule")
    training.add_argument("--batch", type=int, default=256)
    training.add_argument("--seed", type=int, default=558031)
    training.add_argument("--lr", type=float, default=.00045)
    training.add_argument("--anchor", type=float, default=.06)
    linear = actions.add_parser("calibrate")
    linear.add_argument("--corpus", type=Path, default=OUT / "worker-train.u8")
    linear.add_argument("--train-tiles", type=int, default=12288)
    linear.add_argument("--batch", type=int, default=256)
    linear.add_argument("--seed", type=int, default=558031)
    linear.add_argument("--anchor", type=float, default=.045)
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
    {"fit": fit, "calibrate": fit_linear, "export": export}[args.action](args)
