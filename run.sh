#!/bin/sh
# One command (Linux/macOS): sh run.sh [project-dir]
exec node "$(dirname "$0")/install.mjs" "$@"
