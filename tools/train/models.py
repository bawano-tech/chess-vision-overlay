"""fenshot-compatible tile models and transfer from the shipped ONNX weights.

The original TileNet architecture is from fenshot under MIT.
See public/models/FENSHOT-LICENSE.txt.
"""
import onnx
from onnx import numpy_helper
import torch
from torch import nn
from torch.nn import functional as F


class Fenshot(nn.Module):
    """fenshot TileNet with the exported batch norms already folded into Conv."""

    def __init__(self):
        super().__init__()
        self.conv1 = nn.Conv2d(1, 32, 3, padding=1)
        self.conv2 = nn.Conv2d(32, 64, 3, padding=1)
        self.conv3 = nn.Conv2d(64, 64, 3, padding=1)
        self.fc1 = nn.Linear(1024, 256)
        self.fc2 = nn.Linear(256, 13)

    def forward(self, tiles):
        x = tiles.reshape(-1, 1, 32, 32)
        x = F.max_pool2d(F.relu(self.conv1(x)), 2)
        x = F.max_pool2d(F.relu(self.conv2(x)), 2)
        x = F.max_pool2d(F.relu(self.conv3(x)), 2)
        x = F.dropout(F.relu(self.fc1(x.flatten(1))), .2, self.training)
        return self.fc2(x)


class Compact(nn.Module):
    """Reduce early spatial work and pool before a smaller dense classifier."""

    def __init__(self):
        super().__init__()
        self.features = nn.Sequential(
            nn.Conv2d(1, 24, 5, stride=2, padding=2), nn.BatchNorm2d(24), nn.ReLU(),
            nn.Conv2d(24, 32, 3, stride=2, padding=1), nn.BatchNorm2d(32), nn.ReLU(),
            nn.Conv2d(32, 48, 3, padding=1), nn.BatchNorm2d(48), nn.ReLU(),
            nn.Conv2d(48, 64, 3, stride=2, padding=1), nn.BatchNorm2d(64), nn.ReLU(),
        )
        self.classifier = nn.Sequential(nn.Flatten(), nn.Linear(1024, 96), nn.ReLU(), nn.Linear(96, 13))

    def forward(self, tiles):
        return self.classifier(self.features(tiles.reshape(-1, 1, 32, 32)))


def load_fenshot(path):
    model = Fenshot()
    graph = onnx.load(path).graph
    arrays = {value.name.removeprefix("net.").removeprefix("model."): numpy_helper.to_array(value) for value in graph.initializer}
    state = {key: torch.from_numpy(arrays[key].copy()) for key in model.state_dict()}
    model.load_state_dict(state)
    return model


class Probabilities(nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, tiles):
        return self.model(tiles).softmax(dim=1)
