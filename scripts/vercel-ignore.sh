#!/usr/bin/env bash
# Vercel "Ignored Build Step" (vercel.json ignoreCommand), spec 02. Exit 0 = skip the build, exit 1 = build.
# A push that changes only docs, tests, skills, workflows or the Android sources builds nothing: none of it is served by the site
# (the tablet APK is built by tablet-app.yml and published into public/tablet/ by hand).
# NOT excluded on purpose: public/** (agent scripts and docs served from there, Markdown included), migrations/**, scripts/** code, package*.json.
# VERCEL_GIT_PREVIOUS_SHA = the commit of the last deployment of this branch. Unknown or unreachable -> build.
set -u
prev="${VERCEL_GIT_PREVIOUS_SHA:-}"
# Vercel clones shallow: after a release of several commits the last deployed commit may not be in the clone. Try to fetch it.
if [ -n "$prev" ] && ! git cat-file -e "$prev^{commit}" 2>/dev/null; then git fetch --depth=50 origin "$prev" 2>/dev/null || true; fi
if [ -z "$prev" ] || ! git cat-file -e "$prev^{commit}" 2>/dev/null; then exit 1; fi
# A redeploy of the very commit already deployed is on purpose (a new environment variable is read only by a new build): build.
if [ "$(git rev-parse "$prev^{commit}")" = "$(git rev-parse HEAD)" ]; then echo "redeploy of the same commit: building"; exit 1; fi
if git diff --quiet "$prev" HEAD -- . \
  ':(exclude)docs/**' ':(exclude)_test/**' ':(exclude,glob)*.md' ':(exclude,glob)src/**/*.md' ':(exclude,glob)scripts/**/*.md' \
  ':(exclude).claude/**' ':(exclude).github/**' ':(exclude)קרא-אותי.txt' ':(exclude)android/**' ':(exclude)site/**'; then
  echo "docs/tests-only change: skipping build"
  exit 0
fi
exit 1
