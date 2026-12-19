'use strict';
/*
 * もじもじロワイヤル — CPU（単語選択・攻撃AI）
 * DOM非依存。ブラウザ（window.MojiRoyaleCpu）と Node（require）の両方で読める UMD 形式。
 * 強さ3段階: 'weak'（よわい）/ 'normal'（ふつう）/ 'strong'（つよい）。SPEC §8 準拠。
 *
 * chooseAttack() が受け取る view は公開情報のみ:
 *   {
 *     selfId, topicId (プリセットID。自由お題なら null),
 *     usedChars: [攻撃済み文字...],
 *     players: [{ id, wordLength, alive, revealedChars: [null | 'あ', ...] }]
 *   }
 * 自分の言葉だけ myWord として別に渡す（自爆回避のため）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    var core = null;
    var topics = null;
    try { core = require('./game-core.js'); } catch (e) { /* ブラウザ相当 */ }
    try { topics = require('./topics.js'); } catch (e) { /* ブラウザ相当 */ }
    module.exports = factory(core, topics);
  } else {
    root.MojiRoyaleCpu = factory(root.MojiRoyaleCore, root.MojiRoyaleTopics);
  }
})(typeof self !== 'undefined' ? self : this, function (Core, Topics) {

  // 日本語でよく使われる文字の頻度順（攻撃の基本優先度）
  var FREQUENCY = 'いうんかしたつてとおきくこさすせそなにぬねのはひふへほまりるれろやゆよわをあえもむめみらー'.split('');
  var FREQ_RANK = {};
  FREQUENCY.forEach(function (c, i) { FREQ_RANK[c] = i; });
  // 当てられやすい頻出文字（つよいCPUは単語選択で避ける）
  var COMMON_CHARS = new Set('いうかしたつてとおんー'.split(''));

  var STRENGTHS = ['weak', 'normal', 'strong'];
  var STRENGTH_LABELS = { weak: 'よわい', normal: 'ふつう', strong: 'つよい' };

  function normalizeStrength(s) {
    return STRENGTHS.indexOf(s) !== -1 ? s : 'normal';
  }

  function wordPool(topicId, topics) {
    var t = topics || Topics;
    if (!t) return [];
    if (topicId) {
      var found = t.TOPICS.find(function (x) { return x.id === topicId; });
      if (found) return found.words.slice();
    }
    var all = [];
    t.TOPICS.forEach(function (x) { all = all.concat(x.words); });
    return all;
  }

  function commonCharCount(word) {
    return Array.from(Core.normalizeWord(word)).filter(function (c) { return COMMON_CHARS.has(c); }).length;
  }

  /*
   * CPUの言葉を選ぶ。
   * options: { topicId, strength, random?, excludeWords?, topics? }
   * 戻り値: 正規化済みの言葉
   */
  function chooseWord(options) {
    options = options || {};
    var strength = normalizeStrength(options.strength);
    var random = options.random || Math.random;
    var exclude = new Set((options.excludeWords || []).map(function (w) { return Core.normalizeWord(w); }));
    var pool = wordPool(options.topicId, options.topics)
      .map(function (w) { return Core.normalizeWord(w); })
      .filter(function (w) { return Core.validateWord(w).ok && !exclude.has(w); });
    if (pool.length === 0) pool = ['いんこ'];
    if (strength === 'normal') {
      return pool[Math.floor(random() * pool.length)];
    }
    // よわい: 短い＋頻出文字多め（当てられやすい）。つよい: 長い＋頻出文字少なめ。
    var scored = pool.map(function (w) {
      var len = Array.from(w).length;
      var common = commonCharCount(w);
      var score = strength === 'weak'
        ? (7 - len) * 2 + common * 2 + random() * 3
        : len * 2 - common * 2.5 + random() * 3;
      return { word: w, score: score };
    }).sort(function (a, b) { return b.score - a.score; });
    var top = scored.slice(0, Math.max(1, Math.floor(scored.length / 4)));
    return top[Math.floor(random() * top.length)].word;
  }

  // 公開パターンと矛盾しない候補単語を絞る（つよい用）。
  // 条件: 文字数が一致、公開位置の文字が一致、使用済み文字は公開位置以外に現れない。
  function candidateWords(player, usedChars, pool) {
    var revealed = player.revealedChars || [];
    return pool.filter(function (raw) {
      var w = Core.normalizeWord(raw);
      var chars = Array.from(w);
      if (chars.length !== player.wordLength) return false;
      for (var i = 0; i < chars.length; i++) {
        if (revealed[i] && revealed[i] !== chars[i]) return false;
      }
      for (var u = 0; u < usedChars.length; u++) {
        var c = usedChars[u];
        for (var j = 0; j < chars.length; j++) {
          var inWord = chars[j] === c;
          var isRevealed = revealed[j] === c;
          if (inWord !== isRevealed) return false;
        }
      }
      return true;
    }).map(function (w) { return Core.normalizeWord(w); });
  }

  /*
   * CPUの攻撃文字を選ぶ。必ず未使用文字を返す（候補がなければ null）。
   * options: { view, myWord, strength, random?, topics? }
   */
  function chooseAttack(options) {
    options = options || {};
    var view = options.view || {};
    var strength = normalizeStrength(options.strength);
    var random = options.random || Math.random;
    var used = new Set(view.usedChars || []);
    var unused = Core.ATTACK_CHARS.filter(function (c) { return !used.has(c); });
    if (unused.length === 0) return null;

    var myChars = new Set(Array.from(Core.normalizeWord(options.myWord || '')));
    var myUnrevealed = new Set(Array.from(myChars).filter(function (c) { return !used.has(c); }));
    var opponents = (view.players || []).filter(function (p) {
      return p.alive && p.id !== view.selfId;
    });

    if (strength === 'weak') {
      // ほぼランダム。頻出文字を少しだけ優先し、自爆も気にしない。
      var weighted = [];
      unused.forEach(function (c) {
        weighted.push(c);
        if (COMMON_CHARS.has(c)) weighted.push(c);
      });
      return weighted[Math.floor(random() * weighted.length)];
    }

    // 候補単語の絞り込み（つよいは本気、ふつうは軽い優先付けのみ）
    var pool = wordPool(view.topicId, options.topics);
    var candidateScore = {}; // char -> 候補に含まれる度合い
    var candidatesByOpponent = opponents.map(function (p) {
      var cands = candidateWords(p, view.usedChars || [], pool);
      return { player: p, candidates: cands };
    });
    candidatesByOpponent.forEach(function (entry) {
      if (entry.candidates.length === 0) return;
      var seenInOpponent = {};
      entry.candidates.forEach(function (w) {
        Array.from(new Set(Array.from(w))).forEach(function (c) {
          if (!used.has(c)) seenInOpponent[c] = (seenInOpponent[c] || 0) + 1;
        });
      });
      Object.keys(seenInOpponent).forEach(function (c) {
        // その相手の候補のうち何割に含まれるか、を相手ごとに加算
        candidateScore[c] = (candidateScore[c] || 0) + seenInOpponent[c] / entry.candidates.length;
      });
    });

    // つよい: 同時脱落で自分が勝てる自爆攻撃を探す。
    // 全生存相手の未公開位置がすべて同じ文字 c で確定していて、
    // 自分の未公開文字も c だけなら、c を攻撃して全員同時脱落＝攻撃者の勝ち。
    if (strength === 'strong' && opponents.length > 0 && myUnrevealed.size === 1) {
      var selfChar = Array.from(myUnrevealed)[0];
      var self = (view.players || []).find(function (p) { return p.id === view.selfId; });
      var selfRemaining = self
        ? (self.revealedChars || []).filter(function (c) { return !c; }).length
        : 0;
      if (selfRemaining > 0) {
        var allCertain = candidatesByOpponent.every(function (entry) {
          if (entry.candidates.length === 0) return false;
          return entry.candidates.every(function (w) {
            var chars = Array.from(w);
            return chars.every(function (c, i) {
              return entry.player.revealedChars[i] ? true : c === selfChar;
            });
          });
        });
        if (allCertain) return selfChar;
      }
    }

    var scored = unused.map(function (c) {
      var freqScore = 1 - (FREQ_RANK[c] != null ? FREQ_RANK[c] : FREQUENCY.length) / (FREQUENCY.length + 1);
      var cand = candidateScore[c] || 0;
      var score;
      if (strength === 'strong') {
        // 候補推論を主軸に、頻度は同点崩し。候補ゼロの文字は強く避ける。
        score = cand * 10 + freqScore + random() * 0.05;
        if (opponents.length > 0 && cand === 0) score -= 5;
      } else {
        // ふつう: 頻度が主軸、候補は少しだけ優先。
        score = freqScore * 2 + Math.min(cand, 1) * 0.8 + random() * 0.15;
      }
      // 自分の未公開文字は回避（自爆防止）。他に手がなければ最後に選ばれる。
      if (myUnrevealed.has(c)) score -= 100;
      return { char: c, score: score };
    }).sort(function (a, b) { return b.score - a.score; });

    return scored[0].char;
  }

  return {
    STRENGTHS: STRENGTHS,
    STRENGTH_LABELS: STRENGTH_LABELS,
    FREQUENCY: FREQUENCY,
    normalizeStrength: normalizeStrength,
    wordPool: wordPool,
    candidateWords: candidateWords,
    chooseWord: chooseWord,
    chooseAttack: chooseAttack
  };
});
