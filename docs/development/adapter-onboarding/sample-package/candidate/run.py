# Minimal candidate entrypoint for a read-only sample execution package.
#
# The candidate layer only has to expose the executable path the runner calls.
# Everything else (case generation, reference semantics, benchmark inputs) lives
# in the frozen acceptance layer, so a candidate cannot widen its own tests.


def run(inputs):
    return [value * 2 for value in inputs["values"]]
