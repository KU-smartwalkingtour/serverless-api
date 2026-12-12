#!/usr/bin/env bash
set -euo pipefail

# macOS/Linux 호환 래퍼 (실제 구현은 크로스플랫폼 setup-sso-profiles.mjs 사용)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "${SCRIPT_DIR}/setup-sso-profiles.mjs" "$@"
