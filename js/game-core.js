'use strict';
/*
 * もじもじロワイヤル — 純粋ゲームロジック（DOM非依存）
 * ブラウザ（window.MojiRoyaleCore）と Node（require）の両方で読める UMD 形式。
 *
 * 設計メモ:
 * - resolveAttack() は言葉を保持している側（CPU保持のホスト、テスト、1台対戦用）。
 * - applyAttackResult() はネット対戦用。各クライアントが自己申告した命中位置
 *   （hitsByPlayer）をホストが集約して渡す。ホストは人間の言葉を知らない。
 * - 状態はイミュータブルに扱い、攻撃のたびに新しい state を返す。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MojiRoyaleCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {

  // 攻撃に使える文字（50音＋長音）。順序はUIの五十音表の並び。
  var ATTACK_CHARS = [
    'あ', 'い', 'う', 'え', 'お',
    'か', 'き', 'く', 'け', 'こ',
    'さ', 'し', 'す', 'せ', 'そ',
    'た', 'ち', 'つ', 'て', 'と',
    'な', 'に', 'ぬ', 'ね', 'の',
    'は', 'ひ', 'ふ', 'へ', 'ほ',
    'ま', 'み', 'む', 'め', 'も',
    'や', 'ゆ', 'よ',
    'ら', 'り', 'る', 'れ', 'ろ',
    'わ', 'を', 'ん', 'ー'
  ];
  var ATTACK_CHAR_SET = new Set(ATTACK_CHARS);

  var MIN_WORD_LENGTH = 2;
  var MAX_WORD_LENGTH = 7;
  var MIN_PLAYERS = 2;
  var MAX_PLAYERS = 6;
  var MAX_ATTACKS_PER_TURN = 2;

  // 濁点・半濁点 → 清音、小書き → 大文字
  var NORMALIZE_MAP = {
    'が': 'か', 'ぎ': 'き', 'ぐ': 'く', 'げ': 'け', 'ご': 'こ',
    'ざ': 'さ', 'じ': 'し', 'ず': 'す', 'ぜ': 'せ', 'ぞ': 'そ',
    'だ': 'た', 'ぢ': 'ち', 'づ': 'つ', 'で': 'て', 'ど': 'と',
    'ば': 'は', 'び': 'ひ', 'ぶ': 'ふ', 'べ': 'へ', 'ぼ': 'ほ',
    'ぱ': 'は', 'ぴ': 'ひ', 'ぷ': 'ふ', 'ぺ': 'へ', 'ぽ': 'ほ',
    'ぁ': 'あ', 'ぃ': 'い', 'ぅ': 'う', 'ぇ': 'え', 'ぉ': 'お',
    'っ': 'つ', 'ゃ': 'や', 'ゅ': 'ゆ', 'ょ': 'よ', 'ゎ': 'わ',
    'ゖ': 'け', 'ゔ': 'う'
  };

  function katakanaToHiragana(str) {
    return str.replace(/[ァ-ヶ]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0x60);
    });
  }

  // 入力文字列をゲーム用の正規形にする（検証はしない）。
  // カタカナ→ひらがな、濁点・半濁点→清音、小書き→大文字、長音「ー」はそのまま。
  function normalizeWord(input) {
    if (typeof input !== 'string') return '';
    var s = katakanaToHiragana(input.trim());
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      out += NORMALIZE_MAP[ch] || ch;
    }
    return out;
  }

  // 単語として使えるか検証する。お題に合うかどうかは自己申告で、ここでは見ない。
  function validateWord(input) {
    var normalized = normalizeWord(input);
    var errors = [];
    var chars = Array.from(normalized);
    if (chars.length < MIN_WORD_LENGTH) errors.push('too-short');
    if (chars.length > MAX_WORD_LENGTH) errors.push('too-long');
    var invalid = chars.filter(function (ch) { return !ATTACK_CHAR_SET.has(ch); });
    if (invalid.length > 0) errors.push('invalid-char');
    return {
      ok: errors.length === 0,
      normalized: normalized,
      length: chars.length,
      invalidChars: invalid,
      errors: errors
    };
  }

  function gameError(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  function cloneState(state) {
    return JSON.parse(JSON.stringify(state));
  }

  /*
   * ゲーム状態を生成する。
   * players: [{ id, name, isCpu?, word? , wordLength? }]
   *   word を渡すと正規化して保持する（CPU・テスト・1台対戦用）。
   *   ネット対戦の人間プレイヤーは word を渡さず wordLength だけ渡す
   *   （言葉は本人の端末にのみ存在する）。
   * options: { topic?, firstPlayerIndex? }
   */
  function createGame(players, options) {
    options = options || {};
    if (!Array.isArray(players) || players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
      throw gameError('invalid-player-count', 'プレイヤーは2〜6人です');
    }
    var seen = new Set();
    var ps = players.map(function (p) {
      if (!p || typeof p.id !== 'string' || p.id === '') {
        throw gameError('invalid-player', 'プレイヤーIDが必要です');
      }
      if (seen.has(p.id)) throw gameError('duplicate-player', 'プレイヤーIDが重複しています: ' + p.id);
      seen.add(p.id);
      var word = null;
      var length;
      if (typeof p.word === 'string') {
        var v = validateWord(p.word);
        if (!v.ok) throw gameError('invalid-word', '使えない言葉です: ' + p.word);
        word = v.normalized;
        length = v.length;
      } else {
        length = p.wordLength;
        if (!Number.isInteger(length) || length < MIN_WORD_LENGTH || length > MAX_WORD_LENGTH) {
          throw gameError('invalid-word-length', '言葉の長さは2〜7です');
        }
      }
      return {
        id: p.id,
        name: typeof p.name === 'string' && p.name !== '' ? p.name : p.id,
        isCpu: !!p.isCpu,
        word: word,
        wordLength: length,
        revealed: new Array(length).fill(false),
        alive: true,
        disconnected: false
      };
    });
    var first = Number.isInteger(options.firstPlayerIndex) ? options.firstPlayerIndex : 0;
    if (first < 0 || first >= ps.length) {
      throw gameError('invalid-first-player', '先手プレイヤーが不正です');
    }
    return {
      topic: typeof options.topic === 'string' ? options.topic : '',
      players: ps,
      usedChars: [],
      currentPlayerIndex: first,
      attacksThisTurn: 0,
      phase: 'playing', // 'playing' | 'finished'
      winnerId: null,
      history: [] // { attackerId, char, hits: {playerId: [pos...]}, eliminatedIds: [] }
    };
  }

  function findPlayer(state, playerId) {
    return state.players.find(function (p) { return p.id === playerId; }) || null;
  }

  function alivePlayers(state) {
    return state.players.filter(function (p) { return p.alive; });
  }

  function currentPlayer(state) {
    return state.players[state.currentPlayerIndex] || null;
  }

  // word の中で char が現れる位置（0始まり）すべて。同じ文字が複数あれば全位置。
  function hitPositions(word, char) {
    var normalized = normalizeWord(word);
    var c = normalizeWord(char);
    var positions = [];
    Array.from(normalized).forEach(function (ch, i) {
      if (ch === c) positions.push(i);
    });
    return positions;
  }

  function nextAliveIndex(state, fromIndex) {
    var n = state.players.length;
    for (var step = 1; step <= n; step++) {
      var idx = (fromIndex + step) % n;
      if (state.players[idx].alive) return idx;
    }
    return fromIndex;
  }

  /*
   * 攻撃結果を状態へ適用する（ネット対戦のホスト側・共通処理）。
   * hitsByPlayer: { playerId: [命中位置...] }（当たらなかった人は省略可）
   * 戻り値: { state: 新しい状態, result: {...} }
   */
  function applyAttackResult(state, attackerId, char, hitsByPlayer) {
    if (state.phase !== 'playing') {
      throw gameError('game-finished', 'ゲームは終了しています');
    }
    var attacker = currentPlayer(state);
    if (!attacker || attacker.id !== attackerId) {
      throw gameError('not-your-turn', '手番プレイヤーではありません');
    }
    if (!attacker.alive) {
      throw gameError('attacker-eliminated', '脱落したプレイヤーは攻撃できません');
    }
    var c = normalizeWord(char);
    if (!ATTACK_CHAR_SET.has(c)) {
      throw gameError('invalid-char', '攻撃に使えない文字です: ' + char);
    }
    if (state.usedChars.indexOf(c) !== -1) {
      throw gameError('char-already-used', 'すでに使われた文字です: ' + c);
    }
    hitsByPlayer = hitsByPlayer || {};

    var next = cloneState(state);
    var hits = {};
    var anyHit = false;

    next.players.forEach(function (p) {
      var positions = hitsByPlayer[p.id];
      if (!positions) return;
      if (!Array.isArray(positions)) {
        throw gameError('invalid-hits', '命中位置は配列で渡してください');
      }
      var unique = Array.from(new Set(positions)).sort(function (a, b) { return a - b; });
      unique.forEach(function (pos) {
        if (!Number.isInteger(pos) || pos < 0 || pos >= p.wordLength) {
          throw gameError('invalid-hit-position', '命中位置が範囲外です: ' + pos);
        }
        if (p.revealed[pos]) {
          throw gameError('already-revealed', 'すでに公開済みの位置です: ' + pos);
        }
      });
      if (unique.length > 0) {
        hits[p.id] = unique;
        anyHit = true;
        unique.forEach(function (pos) { p.revealed[pos] = true; });
      }
    });

    next.usedChars.push(c);
    next.attacksThisTurn += 1;

    // 脱落判定（全文字公開）
    var eliminatedIds = [];
    next.players.forEach(function (p) {
      if (p.alive && p.revealed.every(Boolean)) {
        p.alive = false;
        eliminatedIds.push(p.id);
      }
    });

    next.history.push({
      attackerId: attackerId,
      char: c,
      hits: hits,
      eliminatedIds: eliminatedIds.slice()
    });

    var alive = alivePlayers(next);
    var attackerAfter = findPlayer(next, attackerId);
    var turnEnded = false;
    var canAttackAgain = false;

    if (alive.length === 1) {
      next.phase = 'finished';
      next.winnerId = alive[0].id;
      turnEnded = true;
    } else if (alive.length === 0) {
      // 残り全員が同時脱落したら、攻撃したプレイヤーの勝ち（引き分けなし）
      next.phase = 'finished';
      next.winnerId = attackerId;
      turnEnded = true;
    } else if (anyHit && next.attacksThisTurn < MAX_ATTACKS_PER_TURN && attackerAfter.alive) {
      // 誰か（自分含む）に当たれば、もう1回だけ連続攻撃できる。
      // 自爆しても脱落していなければ連続攻撃可。脱落したら攻撃不可で手番終了。
      canAttackAgain = true;
    } else {
      turnEnded = true;
      next.currentPlayerIndex = nextAliveIndex(next, next.currentPlayerIndex);
      next.attacksThisTurn = 0;
    }

    return {
      state: next,
      result: {
        attackerId: attackerId,
        char: c,
        hits: hits,
        anyHit: anyHit,
        selfHit: !!(hits[attackerId] && hits[attackerId].length > 0),
        eliminatedIds: eliminatedIds,
        canAttackAgain: canAttackAgain,
        turnEnded: turnEnded,
        phase: next.phase,
        winnerId: next.winnerId,
        nextPlayerId: next.phase === 'playing' ? currentPlayer(next).id : null,
        attacksThisTurn: next.attacksThisTurn
      }
    };
  }

  /*
   * 言葉を保持している場合の攻撃解決（CPU・テスト・1台対戦用）。
   * 全プレイヤー（攻撃者含む）の命中位置を言葉から計算して適用する。
   * 言葉を持たないプレイヤーがいる状態では使えない（applyAttackResult を使う）。
   */
  function resolveAttack(state, attackerId, char) {
    var c = normalizeWord(char);
    var hitsByPlayer = {};
    state.players.forEach(function (p) {
      if (typeof p.word !== 'string') {
        throw gameError('word-not-held', '言葉を保持していないプレイヤーがいます: ' + p.id);
      }
      var positions = hitPositions(p.word, c);
      if (positions.length > 0) hitsByPlayer[p.id] = positions;
    });
    return applyAttackResult(state, attackerId, c, hitsByPlayer);
  }

  /*
   * 切断した参加者を脱落扱いにする。
   * 残り1人になればその人の勝ち。手番だった場合は次の生存者へ。
   */
  function disconnectPlayer(state, playerId) {
    var next = cloneState(state);
    var p = findPlayer(next, playerId);
    if (!p) throw gameError('unknown-player', '不明なプレイヤーです: ' + playerId);
    var wasCurrent = currentPlayer(next) && currentPlayer(next).id === playerId;
    p.alive = false;
    p.disconnected = true;
    if (next.phase === 'playing') {
      var alive = alivePlayers(next);
      if (alive.length === 1) {
        next.phase = 'finished';
        next.winnerId = alive[0].id;
      } else if (alive.length === 0) {
        next.phase = 'finished';
        next.winnerId = null; // 全員切断は部屋終了として扱う
      } else if (wasCurrent) {
        next.currentPlayerIndex = nextAliveIndex(next, next.currentPlayerIndex);
        next.attacksThisTurn = 0;
      }
    }
    return next;
  }

  // ---- ハッシュコミットメント（秘密保持） ----
  // コミットメント文字列の正規形。実際の SHA-256 化は sha256Hex() を使う。
  function commitmentString(word, salt) {
    return 'moji-moji-royale:v1:' + String(salt) + ':' + normalizeWord(word);
  }

  // SHA-256 の16進文字列。ブラウザ・Node 19+ の WebCrypto を使う（DOM非依存）。
  function sha256Hex(text) {
    var subtle = (typeof crypto !== 'undefined' && crypto.subtle) ? crypto.subtle : null;
    if (!subtle) return Promise.reject(new Error('WebCrypto が使えません'));
    var data = new TextEncoder().encode(text);
    return subtle.digest('SHA-256', data).then(function (buf) {
      return Array.from(new Uint8Array(buf))
        .map(function (b) { return b.toString(16).padStart(2, '0'); })
        .join('');
    });
  }

  function commitmentHash(word, salt) {
    return sha256Hex(commitmentString(word, salt));
  }

  /*
   * 終了時検証: 開示された言葉が、攻撃履歴の命中申告と整合するか。
   * history は state.history（またはその一部）。虚偽申告があれば false。
   */
  function verifyWordAgainstHistory(word, playerId, history) {
    var normalized = normalizeWord(word);
    for (var i = 0; i < history.length; i++) {
      var entry = history[i];
      var expected = hitPositions(normalized, entry.char);
      var declared = (entry.hits && entry.hits[playerId]) || [];
      var a = expected.slice().sort(function (x, y) { return x - y; }).join(',');
      var b = declared.slice().sort(function (x, y) { return x - y; }).join(',');
      if (a !== b) return false;
    }
    return true;
  }

  return {
    ATTACK_CHARS: ATTACK_CHARS,
    MIN_WORD_LENGTH: MIN_WORD_LENGTH,
    MAX_WORD_LENGTH: MAX_WORD_LENGTH,
    MIN_PLAYERS: MIN_PLAYERS,
    MAX_PLAYERS: MAX_PLAYERS,
    MAX_ATTACKS_PER_TURN: MAX_ATTACKS_PER_TURN,
    normalizeWord: normalizeWord,
    validateWord: validateWord,
    createGame: createGame,
    resolveAttack: resolveAttack,
    applyAttackResult: applyAttackResult,
    disconnectPlayer: disconnectPlayer,
    hitPositions: hitPositions,
    findPlayer: findPlayer,
    alivePlayers: alivePlayers,
    currentPlayer: currentPlayer,
    commitmentString: commitmentString,
    sha256Hex: sha256Hex,
    commitmentHash: commitmentHash,
    verifyWordAgainstHistory: verifyWordAgainstHistory
  };
});
