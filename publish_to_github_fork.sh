#!/usr/bin/env bash
set -euo pipefail

FORK_URL="https://github.com/Bunnyx1x456/voice-over-translation.git"

if [ ! -d ".git" ]; then
  git init
  git branch -M master
fi

git config user.name "${GIT_AUTHOR_NAME:-Oleksandr Stetsiura}" || true
git remote remove origin 2>/dev/null || true
git remote add origin "$FORK_URL"

git add -A
git commit -m "feat: 3-stage Lip-Sync fallback, auto gender multi-voice (3+ speakers), and 24h+ hourly segmented translation" || true
git push -u origin master --force

echo "Усі файли успішно завантажено у https://github.com/Bunnyx1x456/voice-over-translation"
