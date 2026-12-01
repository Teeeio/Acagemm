#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
# One installer selects the host architecture, checks the official archive and
# verifies an existing or freshly extracted ELF before any Node invocation.
INSTALL_DIR="$(bash "$SCRIPT_DIR/install-bundled-node.sh" --print-install-dir)"

export PATH="$INSTALL_DIR/bin:$PATH"
hash -r
cd -- "$PROJECT_ROOT"

if [[ $# -eq 0 ]]; then
  printf 'node: %s\n' "$(node --version)"
  printf 'npm:  %s\n' "$(npm --version)"
  exit 0
fi

exec "$@"
