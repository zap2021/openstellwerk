#!/usr/bin/env bash
# Lädt die Projektseite per FTPS auf den Webspace (Zugang aus ~/.netrc).
set -euo pipefail
cd "$(dirname "$0")"
H=ftp://w00d7152.kasserver.com
for f in fonts/*.woff2 fonts.css favicon.svg poster.webp app-tablet.webp film.webm index.html hilfe.html beschleunigung.webm beschleunigung.mp4 beschleunigung.de.vtt poster-beschleunigung.jpg licht-trailer.webm licht-trailer.mp4 licht-trailer.de.vtt poster-licht.jpg impressum.html datenschutz.html fonts/LICENSE-OFL.txt .htaccess; do
  curl -sS --netrc --ssl-reqd --ftp-create-dirs -T "$f" "$H/$f"
done
echo "Hochgeladen."
