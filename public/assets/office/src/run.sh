#!/bin/bash
# usage: run.sh name [second reference image]
cd "$(dirname "$0")" || exit 1
if [ -n "$2" ]; then
  codex exec --skip-git-repo-check -s workspace-write -C "$PWD" -i ref.png -i "$2" -o "$1.out" - < "$1.txt" > "$1.log" 2>&1
else
  codex exec --skip-git-repo-check -s workspace-write -C "$PWD" -i ref.png -o "$1.out" - < "$1.txt" > "$1.log" 2>&1
fi
