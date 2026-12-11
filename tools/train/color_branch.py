"""Fit colour evidence on top of the original fenshot piece-shape model."""
import argparse
from pathlib import Path
from time import perf_counter

import numpy as np
import onnx
import torch
from torch import nn
from torch.nn import functional as F

from corpus import LUMA, OUT
from models import load_fenshot


class ColorEvidence(nn.Module):
    def __init__(self):
        super().__init__()
        self.features = nn.Sequential(
            nn.Conv2d(6, 12, 5, padding=2, stride=2), nn.ReLU(),
            nn.Conv2d(12, 20, 3, padding=1, stride=2), nn.ReLU(),
            nn.Conv2d(20, 24, 3, padding=1, stride=2), nn.ReLU(),
            nn.Flatten(), nn.Linear(384, 48), nn.ReLU(), nn.Linear(48, 1),
        )
        nn.init.zeros_(self.features[-1].weight)
        nn.init.zeros_(self.features[-1].bias)

    def forward(self, rgb):
        corners = torch.stack([rgb[:, :, y, x] for y in (0, 31) for x in (0, 31)], dim=-1)
        background = corners.mean(dim=-1).unsqueeze(-1).unsqueeze(-1)
        return self.features(torch.cat((rgb, rgb - background), dim=1)).clamp(-12., 12.)


class ColorClassifier(nn.Module):
    def __init__(self, base, head):
        super().__init__()
        self.base = base
        self.head = head
        self.register_buffer("luma", torch.from_numpy(LUMA.copy()).reshape(1, 3, 1, 1))

    def grayscale(self, rgb):
        return (rgb * self.luma).sum(1).reshape(-1, 1024)

    def forward(self, rgb):
        logits = self.base(self.grayscale(rgb))
        probabilities = logits.softmax(1)
        white, black = probabilities[:, 1:7], probabilities[:, 7:13]
        white_share = (logits[:, 1:7] - logits[:, 7:13] + self.head(rgb)).sigmoid()
        occupancy_by_piece_type = white + black
        return torch.cat((probabilities[:, :1], occupancy_by_piece_type * white_share,
                          occupancy_by_piece_type * (1 - white_share)), 1)


def tensor(data, idx):
    return torch.from_numpy(data[idx].reshape(-1, 3, 32, 32)).float().div_(255)


def cache_color_logits(model, images, labels, batch):
    start = perf_counter()
    parts = []
    with torch.inference_mode():
        for section in range(0, len(images), batch):
            pixels = tensor(images, slice(section, section + batch))
            logits = model.base(model.grayscale(pixels))
            classes = torch.from_numpy((labels[section:section + batch].astype(np.int64) - 1) % 6)
            row = torch.arange(len(classes))
            parts.append(logits[row, classes + 1] - logits[row, classes + 7])
            step = section // batch + 1
            if step % 100 == 0:
                print(f"Frozen model batch {step} ({perf_counter() - start:.1f} s)", flush=True)
    return torch.cat(parts)


def fit(args):
    with np.load(args.corpus) as data:
        images = data["tiles"].reshape(-1, 3072)
        labels = data["labels"].flatten()

    rng = np.random.default_rng(args.seed)
    torch.manual_seed(args.seed)
    boards = rng.permutation(len(images) // 64)
    val_boards = boards[:max(1, len(boards) // 20)]
    train_boards = boards[len(val_boards):]
    val = (val_boards[:, None] * 64 + np.arange(64)).flatten()
    train = (train_boards[:, None] * 64 + np.arange(64)).flatten()
    val = val[labels[val] != 0]
    train = rng.permutation(train[labels[train] != 0])[:args.train_tiles]

    head = ColorEvidence().to(memory_format=torch.channels_last)
    model = ColorClassifier(load_fenshot(args.original).eval().to(memory_format=torch.channels_last), head)
    base_train = cache_color_logits(model, images[train], labels[train], args.batch)
    base_val = cache_color_logits(model, images[val], labels[val], args.batch)
    target = torch.from_numpy(labels[train] < 7).float()
    val_white = torch.from_numpy(labels[val] < 7)
    print(f"Base colour accuracy on labelled validation pieces: "
          f"{base_val.gt(0).eq(val_white).float().mean().item():.5f}", flush=True)

    opt = torch.optim.AdamW(head.parameters(), lr=args.lr, weight_decay=1e-4)
    num_steps = (len(train) + args.batch - 1) // args.batch
    sch = torch.optim.lr_scheduler.CosineAnnealingLR(opt, args.epochs * num_steps, eta_min=args.lr * .08)
    best = -1.
    for epoch in range(args.epochs):
        start = perf_counter()
        head.train()
        order = rng.permutation(len(train))
        for i in range(0, len(order), args.batch):
            batch_idx = order[i:i + args.batch]
            opt.zero_grad(set_to_none=True)
            delta = head(tensor(images, train[batch_idx])).flatten()
            loss = F.binary_cross_entropy_with_logits(base_train[batch_idx] + delta, target[batch_idx])
            # Prefer the original color decision where the imagery supplies little evidence.
            loss += .004 * delta.abs().mean()
            loss.backward()
            opt.step()
            sch.step()

        head.eval()
        with torch.inference_mode():
            deltas = torch.cat([head(tensor(images, val[i:i + args.batch])).flatten()
                                for i in range(0, len(val), args.batch)])
            accuracy = (base_val + deltas).gt(0).eq(val_white).float().mean().item()
        print(f"epoch {epoch + 1}/{args.epochs} validation colour {accuracy:.5f} "
              f"({perf_counter() - start:.1f} s)", flush=True)
        if accuracy > best:
            best = accuracy
            tmp = args.checkpoint.with_suffix(".tmp")
            torch.save(head.state_dict(), tmp)
            tmp.replace(args.checkpoint)


def export(args):
    head = ColorEvidence()
    head.load_state_dict(torch.load(args.checkpoint, weights_only=True))
    model = ColorClassifier(load_fenshot(args.original), head).eval()
    torch.onnx.export(
        model, (torch.zeros(64, 3, 32, 32),), args.output, dynamo=False,
        input_names=["tiles"], output_names=["probs"],
        dynamic_axes={"tiles": {0: "n"}, "probs": {0: "n"}},
        opset_version=17, external_data=False,
    )
    onnx.checker.check_model(str(args.output))
    print(f"{args.output}: {args.output.stat().st_size} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--threads", type=int, choices=range(1, 7), default=4)
    parser.add_argument("--original", type=Path, default=OUT / "original.onnx")
    parser.add_argument("--checkpoint", type=Path, required=True)
    actions = parser.add_subparsers(dest="action", required=True)
    train = actions.add_parser("fit")
    train.add_argument("--corpus", type=Path, default=OUT / "train-rgb.npz")
    train.add_argument("--train-tiles", type=int, default=48000)
    train.add_argument("--epochs", type=int, default=6)
    train.add_argument("--lr", type=float, default=.0018)
    train.add_argument("--seed", type=int, default=86743)
    train.add_argument("--batch", type=int, default=256)
    packaging = actions.add_parser("export")
    packaging.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    args.checkpoint.parent.mkdir(parents=True, exist_ok=True)
    (fit if args.action == "fit" else export)(args)
