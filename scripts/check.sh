#!/usr/bin/env bash
# もじもじロワイヤル — リリース前チェック
# JS構文チェック + テスト実行 + ワークフローファイル/バイナリ混入チェック。
# 赤いまま push しないこと（github_pages_webapp スキル準拠）。
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== JS syntax check =="
find . -name '*.js' -not -path './node_modules/*' -print0 |
  while IFS= read -r -d '' f; do
    node --check "$f"
    echo "ok: $f"
  done

echo "== workflow files must not exist =="
if [ -d .github/workflows ]; then
  echo "ERROR: .github/workflows が存在します（GitHub Appではpushできません）" >&2
  exit 1
fi
echo "ok: no .github/workflows"

echo "== binary files must not exist =="
# NULバイトを含むファイルをバイナリとみなす（画像はdata URI埋め込みが方針）
found_binary=0
while IFS= read -r -d '' f; do
  # grep -I はバイナリを無視するので、非空なのにマッチしない＝バイナリ
  if [ -s "$f" ] && ! LC_ALL=C grep -Iq . "$f" 2>/dev/null; then
    echo "ERROR: バイナリファイルが混入しています: $f" >&2
    found_binary=1
  fi
done < <(find . -type f -not -path './node_modules/*' -not -path './.git/*' -print0)
if [ "$found_binary" -ne 0 ]; then
  exit 1
fi
echo "ok: no binary files"

echo "== build label consistency (index.html / ui.js / sw.js) =="
build_html="$(grep -o 'build [0-9][0-9-]*\.[0-9]*' index.html | head -1)"
build_ui="build $(grep -o "BUILD = '[0-9][0-9-]*\.[0-9]*'" js/ui.js | head -1 | sed "s/BUILD = '//;s/'//")"
build_sw="build $(grep -o 'moji-moji-royale-[0-9][0-9-]*\.[0-9]*' sw.js | head -1 | sed 's/moji-moji-royale-//')"
echo "index.html: $build_html / ui.js: $build_ui / sw.js: $build_sw"
if [ "$build_html" != "$build_ui" ] || [ "$build_html" != "$build_sw" ]; then
  echo "ERROR: build表記が3か所で一致していません" >&2
  exit 1
fi
echo "ok: build labels match"

echo "== tests =="
node --test tests/*.test.js

echo "ALL CHECKS PASSED"
