#!/usr/bin/env bash
set -euo pipefail

echo "[preflight] checking Node.js"
node -e 'const major = Number(process.versions.node.split(".")[0]); if (major < 18) { throw new Error(`Node.js 18+ required, found ${process.version}`); } console.log(process.version);'

echo "[preflight] checking npm"
npm --version

echo "[preflight] checking bridge package"
test -f phodex-bridge/package.json
node -e 'const pkg = require("./phodex-bridge/package.json"); if (!pkg.bin || !pkg.bin.remodex) { throw new Error("remodex bin is missing"); } console.log(`${pkg.name}@${pkg.version}`);'

echo "[preflight] checking git"
git --version
