#!/bin/zsh
set -eu
cd -- "${0:A:h}"
if ! command -v node >/dev/null 2>&1; then
  print -u2 "Symposion requires Node.js 22.13 or later. Run this launcher from a terminal where node --version works."
  exit 1
fi
exec node bin/open-quiet.mjs
