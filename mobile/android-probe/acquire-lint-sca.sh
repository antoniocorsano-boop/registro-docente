#!/usr/bin/env bash
# CI acquisition only. The scanner is the exact previously qualified binary.
set -euo pipefail
root=${1:?new scanner directory required}
mkdir "$root"
mkdir -p "$root/cache/osv-scalibr/Maven"
fetch() {
  curl --proto '=https' --proto-redir '=https' --fail --silent --show-error --location \
    --max-time 120 --max-filesize "$1" --output "$2" "$3"
}
fetch 70000000 "$root/osv-scanner" 'https://github.com/google/osv-scanner/releases/download/v2.7.1/osv-scanner_linux_amd64'
printf '%s  %s\n' 'fb7dab19a8bd9bbe5c3189f09d4b7ee1820c9553a23bac202648a56efd2f6ee8' "$root/osv-scanner" | sha256sum -c -
chmod 0755 "$root/osv-scanner"
fetch 100000000 "$root/cache/osv-scalibr/Maven/all.zip" 'https://osv-vulnerabilities.storage.googleapis.com/Maven/all.zip'
# The Python gate checks the complete ZIP, freshness and actual scanner DB load.
