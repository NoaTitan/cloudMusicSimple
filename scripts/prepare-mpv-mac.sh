#!/bin/sh
set -eu

# The upstream app keeps its dylibs relative to the executable. Extract it intact.
version=v0.42.0
asset="mpv-$version-macos-15-arm.zip"
archive=".local/downloads/$asset"
digest=be1b8d2445e6880860869c080b8710dee189721f1fa4689840db6a2c10d7be69
mkdir -p .local/downloads .local/mpv-macos
if [ ! -f "$archive" ]; then
  curl --fail --location --retry 2 --output "$archive.partial" \
    "https://github.com/mpv-player/mpv/releases/download/$version/$asset"
  mv "$archive.partial" "$archive"
fi
printf '%s  %s\n' "$digest" "$archive" | shasum -a 256 --check
unzip -p "$archive" mpv.tar.gz | tar -xz -C .local/mpv-macos
