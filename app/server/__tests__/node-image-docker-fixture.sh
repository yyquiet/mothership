#!/bin/sh
# Substitutes isolated daemon responses. The archive inspector itself runs against the actual test tar.
set -eu
case "$1 $2" in
  'image inspect')
    if [ "$3" = --platform ]; then
      [ "$SCENARIO" != classic ] || exit 1
      echo "$SELECTED"
    elif [ "$4" = '{{.Id}}' ]; then
      if [ "$SCENARIO" = drift ] && [ -f "$STATE/saved" ]; then echo "$OTHER"; else echo "$SOURCE"; fi
    else
      echo "$SOURCE $SHAPE"
    fi ;;
  'image save')
    while [ "$1" != -o ]; do shift; done
    cp "$STATE/input.tar" "$2"
    touch "$STATE/saved" ;;
  'run --rm')
    while [ "$1" != /verify.mjs ]; do
      case "$1" in *:/image.tar:ro) archive=${1%:/image.tar:ro} ;; esac
      shift
    done
    exec "$BUN_BIN" "$CHECKER" "$archive" "$3" "$4" ;;
  'compose --env-file')
    while [ "$1" != docker ]; do shift; done
    shift
    if [ "$2" = load ]; then
      cat >/dev/null
      touch "$STATE/loaded"
    elif [ "$SCENARIO" = same ]; then
      echo "$SOURCE $SHAPE"
    else
      [ -f "$STATE/loaded" ] || exit 1
      case "$SCENARIO" in
        missing) exit 1 ;;
        wrong-node) echo "$OTHER $SHAPE" ;;
        wrong-layers) echo "$CONFIG $OTHER_SHAPE" ;;
        *) echo "$CONFIG $SHAPE" ;;
      esac
    fi ;;
  *) exit 2 ;;
esac
