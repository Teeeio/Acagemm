# Minimal independent acceptance entrypoint for the sample execution package.
#
# The oracle owns the cases and the reference semantics; the candidate owns only
# run(inputs). Case count must equal test-spec.json correctness.requestedCases and
# the categories must cover every declared required category — the runner checks
# both and reports a configuration error, not a candidate failure, when they drift.
#
# Cases are fixed literals on purpose: this sample is deterministic by construction,
# so it can be used as a control case.


def _case(name, category, values):
    return {"name": name, "category": category, "inputs": {"values": list(values)}}


def get_test_cases():
    return [
        _case("sample-minimal", "minimal", [1]),
        _case("sample-representative", "representative", list(range(8))),
        _case("sample-boundary", "boundary", [0, -1, 2 ** 31 - 1, -(2 ** 31)]),
        _case("sample-ragged", "ragged", [1, 2, 3, 4, 5, 6, 7]),
    ]


def get_benchmark_inputs():
    return [
        _case("primary", "primary", list(range(1024))),
        _case("small", "small", list(range(16))),
        _case("boundary", "boundary", [0, -1, 2 ** 31 - 1, -(2 ** 31)]),
    ]


def reference(inputs):
    return [value * 2 for value in inputs["values"]]
