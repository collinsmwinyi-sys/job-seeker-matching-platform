#!/usr/bin/env bash
# Boots the MatchWork server on a test port and runs the HTTP smoke test.
set -euo pipefail
cd "$(dirname "$0")/.."
exec node scripts/smoke.js
