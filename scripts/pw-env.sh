#!/bin/sh
# Persistent Playwright system libraries (extracted once into ~/.local/pwlibs).
# Usage: . scripts/pw-env.sh && node your-playwright-script.mjs
PWLIB="$HOME/.local/pwlibs/root"
export LD_LIBRARY_PATH="$PWLIB/usr/lib/x86_64-linux-gnu:$PWLIB/usr/lib:$PWLIB/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
