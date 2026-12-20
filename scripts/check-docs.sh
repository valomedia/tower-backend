#!/bin/sh
# Copyright (c) 2026.
# valo.media GmbH
# All rights reserved.

# Validate API docs without changing the working tree or Git index.
set -eu

work=$(mktemp -d "${TMPDIR:-/tmp}/tower-backend-docs-check.XXXXXX")
trap 'rm -rf -- "$work"' 0
trap 'exit 1' HUP INT TERM

cd src
npm ci --include=dev
cd ..

npm run docs -- --out "$work/api"

if ! diff -ru docs/api "$work/api"; then
    printf '%s\n' 'API docs are missing or outdated. Run npm run docs and commit docs/api.' >&2
    exit 1
fi
