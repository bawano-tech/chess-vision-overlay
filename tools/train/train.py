"""Fine-tune the fenshot checkpoint or distil it into a compact CNN on CPU."""
import argparse
import hashlib
from pathlib import Path
from time import perf_counter

import numpy as np
import onnx
import torch
from torch.nn import functional as F

from corpus import OUT
from models import Compact, Fenshot, Probabilities, load_fenshot


def inputs(data, idx):
    return torch.from_numpy(data[idx]).float().div_(255)


def evaluate(model, x, y, batch):
    model.eval()
    with torch.inference_mode():
        pred = torch.cat([model(xb).argmax(1) for xb in x.split(batch)])
    correct = pred.eq(y)
    return correct.float().mean().item(), correct.reshape(-1, 64).all(1).float().mean().item()


def generate_teacher(model, x, batch, path):
    start = perf_counter()
    model.eval()
    logits = np.empty((len(x), 13), dtype=np.float16)
    with torch.inference_mode():
        for offset in range(0, len(x), batch):
            selection = slice(offset, offset + batch)
            logits[selection] = model(inputs(x, selection)).numpy()
            step = offset // batch + 1
            if step % 200 == 0:
                print(f"Teacher batch {step}/{(len(x) + batch - 1) // batch} "
                      f"({perf_counter() - start:.1f} s)", flush=True)
    temporary = path.with_suffix('.tmp.npy')
    np.save(temporary, logits)
    temporary.replace(path)
    print(f"Teacher logits: {perf_counter() - start:.1f} s", flush=True)


def train(args):
    torch.manual_seed(args.seed)
    rng = np.random.default_rng(args.seed)
    model = load_fenshot(args.original) if args.arch == "fenshot" else Compact()
    if args.resume:
        model.load_state_dict(torch.load(args.resume, weights_only=True))
    model.to(memory_format=torch.channels_last)
    with np.load(args.corpus) as data:
        x = data["tiles"].reshape(-1, 1024)
        y = torch.from_numpy(data["labels"].flatten()).long()

    rng_boards = rng.permutation(len(x) // 64)
    val_count = max(1, len(rng_boards) // 20)
    val = (rng_boards[:val_count, None] * 64 + np.arange(64)).flatten()
    train_tiles = (rng_boards[val_count:, None] * 64 + np.arange(64)).flatten()
    x_val, y_val = inputs(x, val), y[val]
    teacher_path = args.teacher or args.original
    key = hashlib.sha256()
    for path in (teacher_path, args.corpus):
        with path.open("rb") as file:
            key.update(hashlib.file_digest(file, "sha256").digest())
    logits_path = args.corpus.parent / f"teacher-{key.hexdigest()[:16]}.npy"
    if not logits_path.exists():
        target = load_fenshot(teacher_path).to(memory_format=torch.channels_last)
        generate_teacher(target, x, args.batch, logits_path)
        del target
    if args.cache_only:
        print(f"Teacher cache ready: {logits_path}", flush=True)
        return
    logits = np.load(logits_path, mmap_mode="r")

    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    epoch_tiles = min(len(train_tiles), args.epoch_tiles or len(train_tiles))
    steps = (epoch_tiles + args.batch - 1) // args.batch
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(opt, args.epochs * steps, eta_min=args.lr * .07)
    top_accuracy = -1
    print(f"{args.arch}: validation before training {evaluate(model, x_val, y_val, args.batch)}", flush=True)
    completed_epochs = min(args.epochs, args.stop_after_epochs or args.epochs)
    for epoch in range(completed_epochs):
        start = perf_counter()
        model.train()
        order = rng.permutation(train_tiles)[:epoch_tiles]
        total_loss = 0.
        for offset in range(0, len(order), args.batch):
            indices = order[offset:offset + args.batch]
            xb = inputs(x, indices)
            yb = y[indices]
            teacher = torch.from_numpy(logits[indices]).float()
            gain = 1 + (torch.rand(len(xb), 1) - .5) * .14
            bias = (torch.rand(len(xb), 1) - .5) * .07
            xb = (xb * gain + bias + torch.randn_like(xb) * .009).clamp_(0, 1)
            opt.zero_grad(set_to_none=True)
            out = model(xb)
            loss = F.cross_entropy(out, yb, label_smoothing=.02)
            # Supervised targets take precedence where the teacher disagrees.
            mask = teacher.argmax(1).eq(yb)
            temperature = 2.
            agreement = F.kl_div((out / temperature).log_softmax(1),
                                 (teacher / temperature).softmax(1), reduction="none").sum(1)
            loss += args.distil * temperature ** 2 * (agreement * mask).mean()
            loss.backward()
            opt.step()
            schedule.step()
            total_loss += loss.item() * len(indices)
            if (offset // args.batch + 1) % 200 == 0:
                print(f"epoch {epoch + 1} step {offset // args.batch + 1}/{steps} "
                      f"({perf_counter() - start:.1f} s)", flush=True)

        accuracy, exact = evaluate(model, x_val, y_val, args.batch)
        print(f"epoch {epoch + 1}/{args.epochs} loss {total_loss / len(order):.5f} "
              f"val tiles {accuracy:.5f} boards {exact:.5f} ({perf_counter() - start:.1f} s)", flush=True)
        if accuracy > top_accuracy:
            top_accuracy = accuracy
            tmp = args.checkpoint.with_suffix(".tmp")
            torch.save(model.state_dict(), tmp)
            tmp.replace(args.checkpoint)


def export(args):
    model = Fenshot() if args.arch == "fenshot" else Compact()
    model.load_state_dict(torch.load(args.checkpoint, weights_only=True))
    wrapped = Probabilities(model.eval()).eval()
    torch.onnx.export(
        wrapped, (torch.zeros(64, 1024),), args.output, dynamo=False,
        input_names=["tiles"], output_names=["probs"],
        dynamic_axes={"tiles": {0: "n"}, "probs": {0: "n"}},
        opset_version=17, external_data=False,
    )
    onnx.checker.check_model(str(args.output))
    print(f"{args.output}: {args.output.stat().st_size} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--threads", type=int, choices=range(1, 7), default=4)
    parser.add_argument("--arch", choices=("fenshot", "compact"), required=True)
    parser.add_argument("--checkpoint", type=Path, required=True)
    actions = parser.add_subparsers(dest="action", required=True)
    fit = actions.add_parser("fit")
    fit.add_argument("--original", type=Path, default=OUT / "original.onnx")
    fit.add_argument("--teacher", type=Path, help="Optional compatible fenshot ONNX teacher")
    fit.add_argument("--corpus", type=Path, default=OUT / "train.npz")
    fit.add_argument("--epochs", type=int, required=True)
    fit.add_argument("--stop-after-epochs", type=int, help="Stop early without changing the learning-rate schedule")
    fit.add_argument("--epoch-tiles", type=int, help="Random tile budget per epoch")
    fit.add_argument("--cache-only", action="store_true", help="Prepare reusable teacher targets and exit")
    fit.add_argument("--resume", type=Path, help="Start a new fitting phase from this checkpoint")
    fit.add_argument("--lr", type=float, required=True)
    fit.add_argument("--distil", type=float, default=.65)
    fit.add_argument("--seed", type=int, default=12489)
    fit.add_argument("--batch", type=int, default=256)
    packaging = actions.add_parser("export")
    packaging.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    args.checkpoint.parent.mkdir(parents=True, exist_ok=True)
    (train if args.action == "fit" else export)(args)
