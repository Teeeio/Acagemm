import torch


def run(inputs):
    value = inputs["x"] * 1.25 + inputs["y"] * 0.75 - 0.125
    return torch.relu(value).clone()
