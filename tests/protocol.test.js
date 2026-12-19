'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Core = require('../js/game-core.js');
const Protocol = require('../js/protocol.js');

function waitFor(fn, timeoutMs) {
  const limit = timeoutMs || 5000;
  return new Promise((resolve, reject) => {
    const started = Date.now();
    (function poll() {
      let v;
      try { v = fn(); } catch (e) { reject(e); return; }
      if (v) { resolve(v); return; }
      if (Date.now() - started > limit) { reject(new Error('waitFor timeout')); return; }
      setTimeout(poll, 5);
    })();
  });
}

// ホスト＋参加者をつないだ部屋を作る。参加者は ClientSession 経由。
function makeRoom(opts) {
  opts = opts || {};
  const room = new Protocol.HostRoom(Object.assign({
    roomCode: 'TEST01',
    hitReportTimeoutMs: 200,
    revealTimeoutMs: 200,
    cpuDelayMs: 0
  }, opts.roomOpts || {}));
  const clients = [];
  function addClient(name, isHost) {
    const pair = Protocol.createLocalPair();
    room.attach(pair.b, { isHost: !!isHost });
    const received = [];
    const client = new Protocol.ClientSession(pair.a, {
      name,
      onMessage: (msg) => received.push(msg)
    });
    client.received = received;
    client.lastOf = (type) => received.filter((m) => m.type === type).pop();
    client.start();
    clients.push(client);
    return client;
  }
  return { room, clients, addClient };
}

// 手番の人間が頻度順に攻撃し続けてゲームを終わらせるドライバ。
// snapshot はホストクライアントの受信メッセージから取る。
async function driveToFinish(hostClient, humanClients) {
  const order = 'いうんかしたつてとおきくこさすせそなにぬねのはひふへほまりるれろやゆよわをあえもむめみらー'.split('');
  const byId = {};
  humanClients.forEach((c) => { byId[c.myId] = c; });
  let lastSeq = -1;
  for (let guard = 0; guard < 300; guard++) {
    const over = hostClient.lastOf('game-over');
    if (over) return over;
    const snapMsg = hostClient.received.filter(
      (m) => m.snapshot && (m.type === 'battle-start' || m.type === 'attack-result' || m.type === 'player-left')
    ).pop();
    if (snapMsg) {
      const snap = snapMsg.snapshot;
      const seq = snapMsg.attackSeq || 0;
      if (snap.phase === 'playing' && seq !== lastSeq) {
        const attacker = byId[snap.currentPlayerId];
        if (attacker) {
          const char = order.find((c) => !snap.usedChars.includes(c));
          if (char) {
            lastSeq = seq;
            attacker.attack(char);
          }
        }
      }
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('game did not finish');
}

test('部屋作成〜参加〜CPU追加〜開始〜対戦〜終了〜検証まで通る', async () => {
  const { room, addClient } = makeRoom();
  const host = addClient('ホスト', true);
  const guest = addClient('ゲスト', false);
  await waitFor(() => host.myId && guest.myId);
  assert.notStrictEqual(host.myId, guest.myId);

  host.hostAddCpu();
  await waitFor(() => {
    const s = host.lastOf('room-state');
    return s && s.players.length === 3 && s.players.some((p) => p.isCpu);
  });

  host.hostSettings({ topicId: 'animal', customTopic: '', cpuStrength: 'normal' });
  host.hostStart();
  await waitFor(() => host.lastOf('phase') && host.lastOf('phase').phase === 'word-input');

  await host.commitWord('ぱんだ'); // 正規化されて「はんた」
  await guest.commitWord('ねこ');
  const start = await waitFor(() => host.lastOf('battle-start'));
  assert.strictEqual(start.snapshot.players.length, 3);
  const hostSnap = start.snapshot.players.find((p) => p.id === host.myId);
  assert.strictEqual(hostSnap.wordLength, 3);
  // 言葉そのものは snapshot に含まれない
  assert.ok(!JSON.stringify(start.snapshot).includes('はんた'));

  const over = await driveToFinish(host, [host, guest]);
  assert.ok(over.winnerId);
  assert.strictEqual(over.reveals[host.myId].word, 'はんた');
  assert.strictEqual(over.reveals[guest.myId].word, 'ねこ');
  for (const pid of Object.keys(over.reveals)) {
    assert.strictEqual(over.reveals[pid].ok, true, `${pid} の検証が通る`);
  }
  assert.strictEqual(room.phase, 'result');

  // 再戦: 部屋画面に戻る
  host.hostRematch();
  await waitFor(() => room.phase === 'lobby');
  const state = host.lastOf('room-state');
  assert.strictEqual(state.players.length, 3);
});

test('虚偽申告（命中を隠す）は終了時検証で検出される', async () => {
  const { room, addClient } = makeRoom();
  const host = addClient('ホスト', true);
  await waitFor(() => host.myId);

  // 生の endpoint で参加する不正クライアント:
  // 言葉「ねこ」のハッシュを登録するが、命中申告は常に空を返す。
  const pair = Protocol.createLocalPair();
  room.attach(pair.b, { isHost: false });
  const cheatReceived = [];
  let cheatId = null;
  const cheatWord = 'ねこ';
  const cheatSalt = 'cheat-salt';
  pair.a.onMessage((msg) => {
    cheatReceived.push(msg);
    if (msg.type === 'welcome') cheatId = msg.playerId;
    if (msg.type === 'attack-declared') {
      pair.a.send({ type: 'hit-report', attackSeq: msg.attackSeq, positions: [] });
    }
    if (msg.type === 'reveal-request') {
      pair.a.send({ type: 'reveal', word: cheatWord, salt: cheatSalt });
    }
  });
  pair.a.send({ type: 'join', name: 'ずるい人' });
  await waitFor(() => cheatId);

  host.hostStart();
  await waitFor(() => host.lastOf('phase'));
  const hash = await Core.commitmentHash(cheatWord, cheatSalt);
  pair.a.send({ type: 'commit', wordLength: 2, hash });
  await host.commitWord('いぬ');
  await waitFor(() => host.lastOf('battle-start'));

  // 不正クライアントの手番では適当に攻撃させる
  const order = 'ねこいうんかしたつてとおきくこさすせそなにぬの'.split('');
  let lastSeq = -1;
  let over = null;
  for (let guard = 0; guard < 300 && !over; guard++) {
    over = host.lastOf('game-over');
    if (over) break;
    const snapMsg = host.received.filter(
      (m) => m.snapshot && (m.type === 'battle-start' || m.type === 'attack-result')
    ).pop();
    if (snapMsg && snapMsg.snapshot.phase === 'playing') {
      const seq = snapMsg.attackSeq || 0;
      if (seq !== lastSeq) {
        const snap = snapMsg.snapshot;
        const char = order.find((c) => !snap.usedChars.includes(c));
        if (char) {
          lastSeq = seq;
          if (snap.currentPlayerId === host.myId) host.attack(char);
          else if (snap.currentPlayerId === cheatId) {
            pair.a.send({ type: 'attack', char });
          }
        }
      }
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.ok(over, 'ゲームが終了する');
  // 「ね」「こ」は攻撃されたはずなので、空申告は履歴と整合しない
  assert.strictEqual(over.reveals[cheatId].historyOk, false);
  assert.strictEqual(over.reveals[cheatId].ok, false);
  assert.strictEqual(over.reveals[host.myId].ok, true);
});

test('hit-report 未返信はタイムアウトで外れ扱いになり進行が止まらない', async () => {
  const { room, addClient } = makeRoom({ roomOpts: { hitReportTimeoutMs: 50 } });
  const host = addClient('ホスト', true);
  await waitFor(() => host.myId);

  const pair = Protocol.createLocalPair();
  room.attach(pair.b, { isHost: false });
  let silentId = null;
  pair.a.onMessage((msg) => {
    if (msg.type === 'welcome') silentId = msg.playerId;
    // hit-report は返さない。reveal だけ返す。
    if (msg.type === 'reveal-request') {
      pair.a.send({ type: 'reveal', word: 'ねこ', salt: 's1' });
    }
  });
  pair.a.send({ type: 'join', name: '無言' });
  await waitFor(() => silentId);

  host.hostStart();
  await waitFor(() => host.lastOf('phase'));
  const hash = await Core.commitmentHash('ねこ', 's1');
  pair.a.send({ type: 'commit', wordLength: 2, hash });
  await host.commitWord('いぬ');
  const start = await waitFor(() => host.lastOf('battle-start'));

  // 先手がどちらでも、攻撃を1回起こして結果が返ることを確認
  const firstId = start.snapshot.currentPlayerId;
  if (firstId === host.myId) {
    host.attack('ね');
  } else {
    pair.a.send({ type: 'attack', char: 'ね' });
  }
  const result = await waitFor(() => host.lastOf('attack-result'), 3000);
  assert.ok(result.timedOutIds.includes(silentId), '無言プレイヤーがタイムアウト扱い');
});

test('対戦中の切断は脱落扱いで、残り1人になれば勝ち', async () => {
  const { addClient } = makeRoom();
  const host = addClient('ホスト', true);
  const guest = addClient('ゲスト', false);
  await waitFor(() => host.myId && guest.myId);
  host.hostStart();
  await waitFor(() => host.lastOf('phase'));
  await host.commitWord('いぬ');
  await guest.commitWord('ねこ');
  await waitFor(() => host.lastOf('battle-start'));

  guest.leave();
  const over = await waitFor(() => host.lastOf('game-over'));
  assert.strictEqual(over.winnerId, host.myId);
  assert.strictEqual(over.reveals[guest.myId].status, 'disconnected');
  assert.strictEqual(over.reveals[host.myId].ok, true);
});

test('満員・対戦中の参加は拒否される', async () => {
  const { room, addClient } = makeRoom();
  const host = addClient('ホスト', true);
  await waitFor(() => host.myId);
  for (let i = 0; i < 5; i++) host.hostAddCpu();
  await waitFor(() => {
    const s = host.lastOf('room-state');
    return s && s.players.length === 6;
  });
  const late = addClient('入れない人', false);
  await waitFor(() => late.lastOf('error'));
  assert.strictEqual(late.lastOf('error').code, 'room-full');
  assert.strictEqual(room.players.length, 6);
});

test('1人練習相当: ホスト＋CPUのみで最後まで遊べる', async () => {
  const { addClient } = makeRoom();
  const host = addClient('ひとり', true);
  await waitFor(() => host.myId);
  host.hostAddCpu();
  host.hostAddCpu();
  host.hostSettings({ topicId: 'food', customTopic: '', cpuStrength: 'weak' });
  await waitFor(() => {
    const s = host.lastOf('room-state');
    return s && s.players.length === 3;
  });
  host.hostStart();
  await waitFor(() => host.lastOf('phase'));
  await host.commitWord('らーめん');
  await waitFor(() => host.lastOf('battle-start'));
  const over = await driveToFinish(host, [host]);
  assert.ok(over.winnerId);
  for (const pid of Object.keys(over.reveals)) {
    assert.strictEqual(over.reveals[pid].ok, true);
  }
});
