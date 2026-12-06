#!/usr/bin/env bash
# Pasang tool eksternal BountySwarm di sandbox (Debian/Ubuntu).
#
# Instalasi di luar ~/ (apt, /usr/local/bin, pip system) HILANG saat VM
# diganti — jalankan ulang skrip ini setelah deployment/restart bila
# verifikasi mengeluh "tidak terpasang" (terjadi 2026-12-06: nmap yang
# dipasang di Fase 3 lenyap setelah pergantian VM).
set -euo pipefail

apt-get update -qq
apt-get install -y --no-install-recommends nmap zstd unzip

if ! command -v nuclei >/dev/null 2>&1; then
  cd /tmp
  curl -fsSL -o nuclei.zip https://github.com/projectdiscovery/nuclei/releases/download/v3.11.1/nuclei_3.11.1_linux_amd64.zip
  unzip -o -q nuclei.zip nuclei
  install -m 755 nuclei /usr/local/bin/nuclei
fi

if ! command -v sqlmap >/dev/null 2>&1; then
  pip3 install --break-system-packages --quiet sqlmap
fi

nmap --version | head -1
nuclei -version 2>&1 | head -1
sqlmap --version | head -1
