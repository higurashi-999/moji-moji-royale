'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Core = require('../js/game-core.js');
const Topics = require('../js/topics.js');
const Cpu = require('../js/cpu.js');

// 決定的な疑似乱数（テスト用）
function seededRandom(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test('chooseWord: 全お題・全強さで有効な言葉を返す', () => {
  for (const topic of Topics.TOPICS) {
    for (const strength of Cpu.STRENGTHS) {
      for (let i = 0; i < 20; i++) {
        const w = Cpu.chooseWord({
          topicId: topic.id, strength, random: seededRandom(i * 7 + 1)
        });
        assert.ok(Core.validateWord(w).ok, `${topic.id}/${strength}: ${w}`);
        assert.strictEqual(w, Core.normalizeWord(w));
      }
    }
  }
});

test('chooseWord: 自由お題（topicId null）でも有効', () => {
  const w = Cpu.chooseWord({ topicId: null, strength: 'normal', random: seededRandom(3) });
  assert.ok(Core.validateWord(w).ok);
});

test('chooseWord: excludeWords を避ける', () => {
  const pool = Cpu.wordPool('animal');
  const exclude = pool.slice(0, pool.length - 1).map((w) => Core.normalizeWord(w));
  const w = Cpu.chooseWord({
    topicId: 'animal', strength: 'normal',
    random: seededRandom(5), excludeWords: exclude
  });
  assert.ok(!exclude.includes(w));
});

test('chooseWord: つよいはよわいより長め・頻出文字少なめの傾向', () => {
  const common = new Set('いうかしたつてとおんー'.split(''));
  function avg(strength) {
    let len = 0, com = 0;
    const N = 200;
    for (let i = 0; i < N; i++) {
      const w = Cpu.chooseWord({ topicId: null, strength, random: seededRandom(1000 + i) });
      len += Array.from(w).length;
      com += Array.from(w).filter((c) => common.has(c)).length;
    }
    return { len: len / N, com: com / N };
  }
  const weak = avg('weak');
  const strong = avg('strong');
  assert.ok(strong.len > weak.len, `len strong=${strong.len} weak=${weak.len}`);
  assert.ok(strong.com < weak.com, `common strong=${strong.com} weak=${weak.com}`);
});

function view(overrides) {
  return Object.assign({
    selfId: 'me',
    topicId: 'animal',
    usedChars: [],
    players: [
      { id: 'me', wordLength: 3, alive: true, revealedChars: [null, null, null] },
      { id: 'opp', wordLength: 3, alive: true, revealedChars: [null, null, null] }
    ]
  }, overrides || {});
}

test('chooseAttack: 全強さで未使用文字のみを返す', () => {
  const used = Core.ATTACK_CHARS.slice(0, 30);
  for (const strength of Cpu.STRENGTHS) {
    for (let i = 0; i < 50; i++) {
      const c = Cpu.chooseAttack({
        view: view({ usedChars: used }), myWord: 'ねこ',
        strength, random: seededRandom(i + 11)
      });
      assert.ok(Core.ATTACK_CHARS.includes(c));
      assert.ok(!used.includes(c), `${strength}: ${c} は使用済み`);
    }
  }
});

test('chooseAttack: 残り1文字ならそれを返す／なければ null', () => {
  const used = Core.ATTACK_CHARS.filter((c) => c !== 'ん');
  assert.strictEqual(Cpu.chooseAttack({
    view: view({ usedChars: used }), myWord: 'ねこ', strength: 'strong'
  }), 'ん');
  assert.strictEqual(Cpu.chooseAttack({
    view: view({ usedChars: Core.ATTACK_CHARS.slice() }), myWord: 'ねこ', strength: 'weak'
  }), null);
});

test('chooseAttack: ふつう・つよいは自分の未公開文字を避ける', () => {
  for (const strength of ['normal', 'strong']) {
    for (let i = 0; i < 50; i++) {
      const c = Cpu.chooseAttack({
        view: view(), myWord: 'いぬ', strength, random: seededRandom(i + 31)
      });
      assert.ok(c !== 'い' && c !== 'ぬ', `${strength}: 自爆文字 ${c}`);
    }
  }
});

test('chooseAttack: つよいは公開パターンから候補を絞って当てる', () => {
  // 相手は「ね○」2文字、'ね'公開済み。どうぶつで「ねこ」だけが候補になる状況。
  const v = view({
    usedChars: ['ね', 'い', 'う', 'か', 'し', 'た'],
    players: [
      { id: 'me', wordLength: 3, alive: true, revealedChars: [null, null, null] },
      { id: 'opp', wordLength: 2, alive: true, revealedChars: ['ね', null] }
    ]
  });
  const cands = Cpu.candidateWords(v.players[1], v.usedChars, Cpu.wordPool('animal'));
  assert.deepStrictEqual(cands, ['ねこ']);
  const c = Cpu.chooseAttack({
    view: v, myWord: 'さる', strength: 'strong', random: seededRandom(1)
  });
  assert.strictEqual(c, 'こ');
});

test('chooseAttack: つよいは同時脱落で勝てる自爆を選ぶ', () => {
  // 自分は残り「こ」だけ、相手も候補上「ねこ」で残り「こ」だけ確定。
  const v = view({
    usedChars: ['ね', 'さ', 'る'],
    players: [
      { id: 'me', wordLength: 2, alive: true, revealedChars: ['さ', null] },
      { id: 'opp', wordLength: 2, alive: true, revealedChars: ['ね', null] }
    ]
  });
  const c = Cpu.chooseAttack({
    view: v, myWord: 'さこ', strength: 'strong', random: seededRandom(2)
  });
  assert.strictEqual(c, 'こ');
});

test('candidateWords: 使用済み文字を含む候補を除外する', () => {
  const player = { id: 'opp', wordLength: 3, alive: true, revealedChars: [null, null, null] };
  const cands = Cpu.candidateWords(player, ['い'], Cpu.wordPool('animal'));
  assert.ok(cands.length > 0);
  assert.ok(cands.every((w) => !w.includes('い')));
  assert.ok(cands.every((w) => Array.from(w).length === 3));
});
