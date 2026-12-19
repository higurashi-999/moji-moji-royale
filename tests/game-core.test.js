'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../js/game-core.js');
const topics = require('../js/topics.js');

function twoPlayerGame(wordA, wordB) {
  return core.createGame([
    { id: 'a', name: 'A', word: wordA },
    { id: 'b', name: 'B', word: wordB }
  ], { topic: 'てすと' });
}

// ---------- 正規化 ----------
test('正規化: 濁点・半濁点は清音化する', () => {
  assert.equal(core.normalizeWord('ぱんだ'), 'はんた');
  assert.equal(core.normalizeWord('がっこう'), 'かつこう');
  assert.equal(core.normalizeWord('ぢづ'), 'ちつ');
});

test('正規化: 小書きは大文字化する', () => {
  assert.equal(core.normalizeWord('きゃべつ'), 'きやへつ');
  assert.equal(core.normalizeWord('ちょっと'), 'ちよつと');
});

test('正規化: カタカナはひらがな化し、長音はそのまま', () => {
  assert.equal(core.normalizeWord('ラーメン'), 'らーめん');
  assert.equal(core.normalizeWord('パンダ'), 'はんた');
  assert.equal(core.normalizeWord('ケーキ'), 'けーき');
});

test('正規化: 前後の空白を取り除く', () => {
  assert.equal(core.normalizeWord('  ねこ '), 'ねこ');
});

// ---------- 単語検証 ----------
test('検証: 2〜7文字のひらがなは有効', () => {
  assert.equal(core.validateWord('ねこ').ok, true);
  assert.equal(core.validateWord('らーめん').ok, true);
  assert.equal(core.validateWord('しょうぼうしゃ').ok, true); // 正規化後7文字
});

test('検証: 1文字・8文字以上は無効', () => {
  assert.equal(core.validateWord('ね').ok, false);
  assert.ok(core.validateWord('ね').errors.includes('too-short'));
  assert.equal(core.validateWord('あいうえおかきく').ok, false);
  assert.ok(core.validateWord('あいうえおかきく').errors.includes('too-long'));
});

test('検証: 漢字・英字・記号・空白入りは無効', () => {
  assert.equal(core.validateWord('猫').ok, false);
  assert.equal(core.validateWord('cat').ok, false);
  assert.equal(core.validateWord('ねこ!').ok, false);
  assert.equal(core.validateWord('ね こ').ok, false);
  assert.ok(core.validateWord('猫').errors.includes('invalid-char'));
});

// ---------- ゲーム生成 ----------
test('生成: プレイヤー数は2〜6人', () => {
  assert.throws(
    () => core.createGame([{ id: 'a', word: 'ねこ' }]),
    (e) => e.code === 'invalid-player-count'
  );
  const seven = Array.from({ length: 7 }, (_, i) => ({ id: 'p' + i, word: 'ねこ' }));
  assert.throws(() => core.createGame(seven), (e) => e.code === 'invalid-player-count');
});

test('生成: 言葉を持たず長さだけでも作れる（ネット対戦の人間）', () => {
  const state = core.createGame([
    { id: 'a', wordLength: 3 },
    { id: 'b', word: 'いぬ', isCpu: true }
  ]);
  assert.equal(core.findPlayer(state, 'a').word, null);
  assert.equal(core.findPlayer(state, 'a').revealed.length, 3);
  assert.equal(core.currentPlayer(state).id, 'a');
});

test('生成: 不正な言葉・重複IDはエラー', () => {
  assert.throws(
    () => core.createGame([{ id: 'a', word: '猫' }, { id: 'b', word: 'いぬ' }]),
    (e) => e.code === 'invalid-word'
  );
  assert.throws(
    () => core.createGame([{ id: 'a', word: 'ねこ' }, { id: 'a', word: 'いぬ' }]),
    (e) => e.code === 'duplicate-player'
  );
});

// ---------- 攻撃解決 ----------
test('攻撃: 命中すると位置が公開され、もう1回攻撃できる', () => {
  const state = twoPlayerGame('ねこ', 'いぬ');
  const { state: next, result } = core.resolveAttack(state, 'a', 'い');
  assert.equal(result.anyHit, true);
  assert.deepEqual(result.hits, { b: [0] });
  assert.equal(result.canAttackAgain, true);
  assert.equal(result.turnEnded, false);
  assert.equal(core.currentPlayer(next).id, 'a');
  assert.deepEqual(core.findPlayer(next, 'b').revealed, [true, false]);
  // 元の状態は変わらない（イミュータブル）
  assert.deepEqual(core.findPlayer(state, 'b').revealed, [false, false]);
});

test('攻撃: 全員外れると手番が次へ移る', () => {
  const state = twoPlayerGame('ねこ', 'いぬ');
  const { state: next, result } = core.resolveAttack(state, 'a', 'さ');
  assert.equal(result.anyHit, false);
  assert.equal(result.turnEnded, true);
  assert.equal(result.nextPlayerId, 'b');
  assert.equal(next.attacksThisTurn, 0);
});

test('攻撃: 連続攻撃は1手番最大2回まで', () => {
  let state = core.createGame([
    { id: 'a', word: 'ねこ' },
    { id: 'b', word: 'いぬた' },
    { id: 'c', word: 'さるき' }
  ]);
  ({ state } = core.resolveAttack(state, 'a', 'い')); // bに命中 → 連続攻撃
  const second = core.resolveAttack(state, 'a', 'さ'); // cに命中しても2回目で手番終了
  assert.equal(second.result.anyHit, true);
  assert.equal(second.result.canAttackAgain, false);
  assert.equal(second.result.turnEnded, true);
  assert.equal(second.result.nextPlayerId, 'b');
});

test('攻撃: 同じ文字が複数位置にある場合は全位置が同時に公開される', () => {
  const state = twoPlayerGame('ねこ', 'ばなな'); // 正規化後は「はなな」
  const { state: next, result } = core.resolveAttack(state, 'a', 'な');
  assert.deepEqual(result.hits, { b: [1, 2] });
  assert.deepEqual(core.findPlayer(next, 'b').revealed, [false, true, true]);
});

test('攻撃: 攻撃者自身にも当たる（自爆）し、脱落していなければ連続攻撃できる', () => {
  const state = core.createGame([
    { id: 'a', word: 'ねこた' },
    { id: 'b', word: 'いぬ' }
  ]);
  const { result } = core.resolveAttack(state, 'a', 'ね'); // 自分だけに命中
  assert.equal(result.selfHit, true);
  assert.equal(result.anyHit, true);
  assert.equal(result.canAttackAgain, true);
});

test('攻撃: 自爆で脱落したら連続攻撃できず手番が移る', () => {
  let state = core.createGame([
    { id: 'a', word: 'ねこ' },
    { id: 'b', word: 'いぬた' },
    { id: 'c', word: 'さるき' }
  ]);
  ({ state } = core.resolveAttack(state, 'a', 'ね')); // 自分に命中、連続攻撃
  const second = core.resolveAttack(state, 'a', 'こ'); // 自分の最後の文字＋誰にも当たらない
  assert.deepEqual(second.result.eliminatedIds, ['a']);
  assert.equal(second.result.canAttackAgain, false);
  assert.equal(second.result.nextPlayerId, 'b');
  assert.equal(second.state.phase, 'playing');
});

test('攻撃: 全文字公開で脱落し、最後の生存者が勝つ', () => {
  let state = twoPlayerGame('ねこ', 'いぬ');
  ({ state } = core.resolveAttack(state, 'a', 'い')); // b: い公開、連続攻撃
  const fin = core.resolveAttack(state, 'a', 'ぬ'); // b: 全公開で脱落
  assert.deepEqual(fin.result.eliminatedIds, ['b']);
  assert.equal(fin.state.phase, 'finished');
  assert.equal(fin.state.winnerId, 'a');
});

test('攻撃: 残り全員が同時脱落したら攻撃したプレイヤーの勝ち', () => {
  // a「ねこ」b「ねこ」: aが「ね」「こ」と攻撃すると両者とも全公開になる
  let state = twoPlayerGame('ねこ', 'ねこ');
  ({ state } = core.resolveAttack(state, 'a', 'ね'));
  const fin = core.resolveAttack(state, 'a', 'こ');
  assert.deepEqual(fin.result.eliminatedIds.slice().sort(), ['a', 'b']);
  assert.equal(fin.state.phase, 'finished');
  assert.equal(fin.state.winnerId, 'a'); // 引き分けではなく攻撃者の勝ち
});

test('攻撃: 脱落者は手番を飛ばされる', () => {
  let state = core.createGame([
    { id: 'a', word: 'ねこ' },
    { id: 'b', word: 'いぬ' },
    { id: 'c', word: 'さるた' }
  ]);
  ({ state } = core.resolveAttack(state, 'a', 'い'));
  ({ state } = core.resolveAttack(state, 'a', 'ぬ')); // b脱落、手番はcへ（bを飛ばす）
  assert.equal(core.currentPlayer(state).id, 'c');
});

test('攻撃: 使用済み文字・手番外・不正文字はエラー', () => {
  let state = twoPlayerGame('ねこ', 'いぬ');
  ({ state } = core.resolveAttack(state, 'a', 'さ')); // 外れて手番はbへ
  assert.throws(() => core.resolveAttack(state, 'b', 'さ'),
    (e) => e.code === 'char-already-used');
  assert.throws(() => core.resolveAttack(state, 'a', 'た'),
    (e) => e.code === 'not-your-turn');
  assert.throws(() => core.resolveAttack(state, 'b', '漢'),
    (e) => e.code === 'invalid-char');
});

test('攻撃: 終了後の攻撃はエラー', () => {
  let state = twoPlayerGame('ねこ', 'いぬ');
  ({ state } = core.resolveAttack(state, 'a', 'い'));
  ({ state } = core.resolveAttack(state, 'a', 'ぬ'));
  assert.equal(state.phase, 'finished');
  assert.throws(() => core.resolveAttack(state, 'a', 'さ'),
    (e) => e.code === 'game-finished');
});

// ---------- ネット対戦用（自己申告の集約） ----------
test('集約: applyAttackResult は言葉なしでも命中申告で進行できる', () => {
  const state = core.createGame([
    { id: 'a', wordLength: 2 },
    { id: 'b', wordLength: 3 }
  ]);
  const { state: next, result } = core.applyAttackResult(state, 'a', 'か', { b: [0, 2] });
  assert.deepEqual(result.hits, { b: [0, 2] });
  assert.deepEqual(core.findPlayer(next, 'b').revealed, [true, false, true]);
  assert.equal(result.canAttackAgain, true);
});

test('集約: 範囲外・公開済み位置の申告はエラー', () => {
  const state = core.createGame([
    { id: 'a', wordLength: 2 },
    { id: 'b', wordLength: 3 }
  ]);
  assert.throws(() => core.applyAttackResult(state, 'a', 'か', { b: [3] }),
    (e) => e.code === 'invalid-hit-position');
  const { state: next } = core.applyAttackResult(state, 'a', 'か', { b: [0] });
  assert.throws(() => core.applyAttackResult(next, 'a', 'き', { b: [0] }),
    (e) => e.code === 'already-revealed');
});

test('集約: 言葉を保持していない状態で resolveAttack は使えない', () => {
  const state = core.createGame([
    { id: 'a', wordLength: 2 },
    { id: 'b', wordLength: 3 }
  ]);
  assert.throws(() => core.resolveAttack(state, 'a', 'か'),
    (e) => e.code === 'word-not-held');
});

// ---------- 切断 ----------
test('切断: 参加者切断は脱落扱い、残り1人で勝敗が決まる', () => {
  const state = twoPlayerGame('ねこ', 'いぬ');
  const next = core.disconnectPlayer(state, 'b');
  assert.equal(core.findPlayer(next, 'b').disconnected, true);
  assert.equal(next.phase, 'finished');
  assert.equal(next.winnerId, 'a');
});

test('切断: 手番プレイヤーが切断したら次の生存者へ手番が移る', () => {
  const state = core.createGame([
    { id: 'a', word: 'ねこ' },
    { id: 'b', word: 'いぬ' },
    { id: 'c', word: 'さる' }
  ]);
  const next = core.disconnectPlayer(state, 'a');
  assert.equal(next.phase, 'playing');
  assert.equal(core.currentPlayer(next).id, 'b');
});

// ---------- ハッシュコミットメントと終了時検証 ----------
test('コミットメント: 同じ言葉＋ソルトで同じハッシュ、違えば変わる', async () => {
  const h1 = await core.commitmentHash('ぱんだ', 'salt-1');
  const h2 = await core.commitmentHash('はんた', 'salt-1'); // 正規化後は同じ
  const h3 = await core.commitmentHash('ぱんだ', 'salt-2');
  assert.match(h1, /^[0-9a-f]{64}$/);
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
});

test('終了時検証: 正直な命中履歴は整合し、虚偽申告は検出される', () => {
  let state = twoPlayerGame('ねこ', 'ばなな');
  ({ state } = core.resolveAttack(state, 'a', 'な'));
  ({ state } = core.resolveAttack(state, 'a', 'は'));
  assert.equal(core.verifyWordAgainstHistory('ばなな', 'b', state.history), true);
  // 「な」は当たっていないと嘘をついた履歴
  const lied = JSON.parse(JSON.stringify(state.history));
  lied[0].hits = {};
  assert.equal(core.verifyWordAgainstHistory('ばなな', 'b', lied), false);
});

// ---------- お題・CPU単語リスト ----------
test('お題: 8種以上あり、各お題30語以上で全単語が有効', () => {
  assert.ok(topics.TOPICS.length >= 8);
  for (const topic of topics.TOPICS) {
    assert.ok(topic.words.length >= 30, topic.label + ' は30語以上');
    const normalized = topic.words.map((w) => core.normalizeWord(w));
    assert.equal(new Set(normalized).size, normalized.length,
      topic.label + ' に正規化後の重複がある');
    for (const word of topic.words) {
      const v = core.validateWord(word);
      assert.equal(v.ok, true, topic.label + ' の「' + word + '」が無効: ' + v.errors);
    }
  }
});
