#!/bin/sh
# Builds the page into the folder given: the program as WebAssembly, the page's own files and `ui.web`'s.
set -eu
out=${1:?where to put the page}
cd "$(dirname "$0")/.."
mkdir -p "$out/ui"
blood build web --cdylib --target wasm32-unknown-unknown -o "$out/app.wasm"
cp -R web/site/. "$out/"
cp pkg/ui/web/js/*.js "$out/ui/"
