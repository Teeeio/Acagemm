import torch


def _inputs(rows, cols):
    x = torch.linspace(-2, 2, rows * cols, dtype=torch.float32, device="cpu")
    x = x.reshape(rows, cols)
    return {"x": x, "y": x.flip(-1)}


def get_inputs():
    return _inputs(32, 256)


def get_test_cases():
    return [
        {"name": "minimal", "category": "minimal", "inputs": _inputs(1, 1)},
        {"name": "representative", "category": "representative", "inputs": get_inputs()},
        {"name": "boundary", "category": "boundary", "inputs": _inputs(2, 32)},
        {"name": "ragged", "category": "ragged", "inputs": _inputs(3, 17)},
    ]


def get_benchmark_inputs():
    return [
        {"name": "primary", "inputs": get_inputs()},
        {"name": "small", "inputs": _inputs(2, 32)},
    ]


def reference(inputs):
    x = inputs["x"].to(device="cpu", dtype=torch.float64)
    y = inputs["y"].to(device="cpu", dtype=torch.float64)
    value = 1.25 * x + 0.75 * y - 0.125
    return torch.maximum(value, torch.zeros_like(value)).to(torch.float32)


def run(inputs):
    value = torch.add(inputs["x"] * 1.25, inputs["y"], alpha=0.75)
    return torch.relu(value - 0.125)


def benchmark_reference(inputs):
    return run(inputs)
