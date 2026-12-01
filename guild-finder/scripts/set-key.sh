#!/bin/bash
# Prompts for a Claude API key (hidden), replaces the Keychain item the helper reads,
# then makes one tiny test call. The key is never echoed or written to disk.
set -euo pipefail
read -rsp "Paste your Claude API key, then press Enter: " KEY; echo
[ -n "$KEY" ] || { echo "No key entered."; exit 1; }
while security delete-generic-password -s apply-helper -a anthropic >/dev/null 2>&1; do :; done
security add-generic-password -s apply-helper -a anthropic -w "$KEY"
unset KEY
echo "Saved. Testing..."
node "$(dirname "$0")/../helper/smoke.ts"
