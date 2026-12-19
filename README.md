# もじもじロワイヤル（仮題）

お題に沿った言葉を各自隠し、50音から1文字ずつ攻撃して当て合う、2〜6人のネット対戦ワードゲーム。
インコモチーフのパステルデザイン。友達にURLを渡して、スマホのブラウザからそのまま遊べる想定。

- 技術方式: GitHub Pages + PeerJS の¥0 P2P構成（ホスト権威、ルームコード参加、招待URL対応）
- CPU空席補充あり（強さ3段階: よわい／ふつう／つよい）。1人練習モード（CPU1〜5体）もあり
- お題はプリセット8種＋ホスト自由入力。言葉がお題に合うかは自己申告
- 各自の言葉は自分の端末だけに保持し、開始時にSHA-256ハッシュ登録、終了時に開示して検証する

詳しい仕様は [SPEC.md](SPEC.md) を参照。

## 現在の状態（2026-12-19、build 2026-12-19.1）

UI＋オンライン対戦＋1人練習まで実装済み。ただし**まだローカルのみで未公開**
（リポジトリ作成とPages有効化がユーザー作業のため）。

- `index.html` / `css/style.css` / `js/ui.js` — UI（ロビー／部屋／言葉入力／対戦／結果、診断ログ付き）
- `js/game-core.js` — DOM非依存の純粋ロジック（正規化・検証・攻撃解決・手番/脱落/勝敗・ハッシュコミットメント）
- `js/topics.js` — プリセットお題8種とCPU用単語リスト（各30語以上）
- `js/cpu.js` — CPUの単語選択・攻撃AI（3段階）
- `js/protocol.js` — ホスト権威の部屋進行＋クライアント（練習モードも同じ進行ロジックをローカル接続で使用）
- `js/transport.js` — PeerJSラッパー（STUN＋無料TURN、ルームコード）
- `vendor/peerjs.min.js` — PeerJS 1.5.5 同梱（MIT、`vendor/README.md` にハッシュ記録）
- `sw.js` — Service Worker（ネットワーク優先＋版数付きキャッシュ）
- `tests/` — node:test 計45件（純粋ロジック／CPU／プロトコル統合）
- `scripts/check.sh` — 構文チェック＋テスト＋ワークフロー/バイナリ混入チェック

ローカルで試す場合: `python3 -m http.server` 等で配信してブラウザで開く
（1人練習はそのまま遊べる。オンラインは公開URL同士、または同一LAN内の2台で）。

## 開発メモ

- チェック実行: `bash scripts/check.sh`（push前に必ず緑にすること）
- テストだけ: `node --test tests/*.test.js`
- コード構成は純粋ロジック／CPU／プロトコル／通信／UIに分離（`github_pages_webapp` スキル準拠）。
  PeerJSは `vendor/` に同梱しCDNに依存しない。画像はオリジナルSVGのみ。
- build表記はフッター・`js/ui.js` の `BUILD`・`sw.js` のキャッシュ名の3か所をそろえて上げる。
- `.github/workflows/` は絶対に含めない（GitHub AppにWorkflows権限がなく、push全体が403になる）。

## 公開までの手順（ユーザー作業を含む）

1. ユーザーが github.com で空の公開リポジトリを作成する（候補名: `moji-moji-royale`）。
   Muse GitHub App ではリポジトリ新規作成が403になるため、ここはユーザー作業。
2. Muse GitHub App の対象リポジトリにそのリポジトリが含まれているか確認する。
3. リポジトリの Settings → Pages で Source を「Deploy from a branch」、Branch を `main` / `(root)` にして有効化する（ユーザー作業）。
4. `scripts/check.sh` が緑の状態で一括pushし、公開URLのbuild表記が更新されたことを確認する。
5. 実機2台でオンライン接続（ルームコード参加・対戦・再戦）を確認する。
