'use strict';
/* もじもじロワイヤル — UI（インコモチーフ） */
(function () {
  var Core = window.MojiRoyaleCore;
  var Topics = window.MojiRoyaleTopics;
  var Cpu = window.MojiRoyaleCpu;
  var Protocol = window.MojiRoyaleProtocol;
  var Transport = window.MojiRoyaleTransport;

  var BUILD = '2026-12-19.1';

  // プレイヤー6色（インコの色）
  var PARROT_COLORS = [
    { name: 'そらいろ', body: '#7ec8e3', wing: '#4aa3c7', belly: '#eaf7fd', cheek: '#5b7fb8' },
    { name: 'きいろ', body: '#f7d154', wing: '#eab543', belly: '#fff6d8', cheek: '#f0a35e' },
    { name: 'みどり', body: '#8fd18b', wing: '#5da85a', belly: '#eef8e6', cheek: '#4e9e8f' },
    { name: 'ぴんく', body: '#f6a8c1', wing: '#ec7fa5', belly: '#fdeef4', cheek: '#e56b8c' },
    { name: 'むらさき', body: '#b39ddb', wing: '#8e6cc8', belly: '#f1eafb', cheek: '#7e57c2' },
    { name: 'おれんじ', body: '#f6b26b', wing: '#ed8f3a', belly: '#fdf0e0', cheek: '#e5734d' }
  ];

  /* オリジナルのインコSVG。sad=true でしょんぼり顔（脱落時）。 */
  function parrotSvg(colorIndex, opts) {
    opts = opts || {};
    var c = PARROT_COLORS[((colorIndex || 0) % 6 + 6) % 6];
    var eyes = opts.sad
      ? '<path d="M38 34 Q43 30 48 34" stroke="#333" stroke-width="2.6" fill="none" stroke-linecap="round"/>' +
        '<path d="M52 34 Q57 30 62 34" stroke="#333" stroke-width="2.6" fill="none" stroke-linecap="round"/>'
      : '<circle cx="43" cy="32" r="3.4" fill="#333"/>' +
        '<circle cx="57" cy="32" r="3.4" fill="#333"/>' +
        '<circle cx="44.2" cy="30.8" r="1.1" fill="#fff"/>' +
        '<circle cx="58.2" cy="30.8" r="1.1" fill="#fff"/>';
    var crest = opts.sad
      ? '<path d="M44 15 Q42 8 47 12" stroke="' + c.wing + '" stroke-width="4" fill="none" stroke-linecap="round"/>'
      : '<path d="M42 16 Q46 6 52 13 Q56 5 60 14" stroke="' + c.wing + '" stroke-width="4" fill="none" stroke-linecap="round"/>';
    var tilt = opts.sad ? ' transform="rotate(-7 50 55)"' : '';
    return '<svg viewBox="0 0 100 100" role="img" aria-label="' + c.name + 'のインコ">' +
      '<g' + tilt + '>' +
      '<path d="M38 78 L30 96 L44 88 L50 97 L54 84 Z" fill="' + c.wing + '"/>' +
      '<ellipse cx="50" cy="56" rx="26" ry="30" fill="' + c.body + '"/>' +
      '<ellipse cx="50" cy="66" rx="16" ry="19" fill="' + c.belly + '"/>' +
      '<path d="M28 48 Q14 62 26 78 Q34 66 34 52 Z" fill="' + c.wing + '"/>' +
      '<path d="M72 48 Q86 62 74 78 Q66 66 66 52 Z" fill="' + c.wing + '"/>' +
      '<circle cx="50" cy="34" r="21" fill="' + c.body + '"/>' +
      crest +
      '<circle cx="36" cy="40" r="6" fill="' + c.cheek + '" opacity="0.55"/>' +
      '<circle cx="64" cy="40" r="6" fill="' + c.cheek + '" opacity="0.55"/>' +
      eyes +
      '<path d="M44 38 Q50 34 56 38 Q53 46 50 46 Q47 46 44 38Z" fill="#f2a65a"/>' +
      '</g></svg>';
  }

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* ---- 診断ログ ---- */
  var diagLines = [];
  function diag(msg) {
    var time = new Date().toTimeString().slice(0, 8);
    diagLines.push('[' + time + '] ' + msg);
    if (diagLines.length > 300) diagLines.shift();
    var el = $('diag-text');
    if (el) el.value = diagLines.join('\n');
  }
  window.addEventListener('error', function (e) {
    diag('window error: ' + e.message);
  });

  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 3200);
  }

  /* ---- 状態 ---- */
  var state = {
    mode: null,           // 'practice' | 'host' | 'guest'
    room: null,           // HostRoom（practice/host のとき）
    transport: null,      // PeerJS ハンドル
    client: null,         // ClientSession
    myId: null,
    roomCode: '',
    players: [],
    settings: { topicId: 'animal', customTopic: '', cpuStrength: 'normal' },
    topic: '',
    committedIds: [],
    snapshot: null,
    awaitingResult: false,
    lastHitPositions: {}, // playerId -> [pos]（直近の攻撃で当たった位置）
    practiceSetup: null   // 練習開始時の自動セットアップ内容
  };

  function showScreen(name) {
    ['lobby', 'room', 'word', 'battle', 'result'].forEach(function (s) {
      $('screen-' + s).classList.toggle('hidden', s !== name);
    });
    window.scrollTo(0, 0);
  }

  function isHost() { return state.mode === 'host' || state.mode === 'practice'; }
  function myName() {
    var v = $('name-input').value.trim();
    return v || 'ゲスト';
  }
  function playerName(id) {
    var p = state.players.find(function (x) { return x.id === id; });
    if (p) return p.name;
    if (state.snapshot) {
      var sp = state.snapshot.players.find(function (x) { return x.id === id; });
      if (sp) return sp.name;
    }
    return id;
  }

  /* ---- 部屋の開始・終了 ---- */
  function makeClient(endpoint) {
    var client = new Protocol.ClientSession(endpoint, {
      name: myName(),
      onMessage: onServerMessage,
      onClose: function () {
        diag('connection closed');
        if (state.mode === 'guest') {
          toast('接続が切れました');
          resetToLobby();
        }
      },
      onLog: diag
    });
    state.client = client;
    client.start();
    return client;
  }

  function startPractice() {
    cleanupSession();
    state.mode = 'practice';
    state.roomCode = '';
    var cpuCount = parseInt($('practice-cpu-count').value, 10) || 2;
    state.practiceSetup = {
      cpuCount: cpuCount,
      settings: {
        topicId: $('practice-topic').value,
        customTopic: '',
        cpuStrength: $('practice-strength').value
      }
    };
    localStorage.setItem('moji-royale-strength', state.practiceSetup.settings.cpuStrength);
    state.room = new Protocol.HostRoom({
      roomCode: '', cpuDelayMs: 800, onLog: diag
    });
    var pair = Protocol.createLocalPair();
    state.room.attach(pair.b, { isHost: true });
    diag('practice start: cpu x' + cpuCount);
    makeClient(pair.a);
  }

  function createRoom() {
    cleanupSession();
    state.mode = 'host';
    state.roomCode = Transport.generateRoomCode();
    state.room = new Protocol.HostRoom({
      roomCode: state.roomCode, cpuDelayMs: 800, onLog: diag
    });
    var pair = Protocol.createLocalPair();
    state.room.attach(pair.b, { isHost: true });
    try {
      state.transport = Transport.hostRoom({
        code: state.roomCode,
        onLog: diag,
        onConnection: function (endpoint) {
          if (state.room) state.room.attach(endpoint, { isHost: false });
        },
        onError: function (err) {
          diag('host peer error: ' + (err && err.type ? err.type : err));
          if (err && err.type === 'unavailable-id') {
            toast('コードが重なったみたい。もう一度部屋を作ってね');
            resetToLobby();
          }
        }
      });
    } catch (e) {
      toast('接続の準備に失敗しました: ' + e.message);
      return;
    }
    diag('room created: ' + state.roomCode);
    makeClient(pair.a);
    showScreen('room');
    renderRoom();
  }

  function joinRoom() {
    var code = Transport.normalizeCode($('code-input').value);
    if (code.length < 4) {
      $('lobby-status').textContent = 'ルームコードを入力してね';
      return;
    }
    cleanupSession();
    state.mode = 'guest';
    state.roomCode = code;
    $('lobby-status').textContent = '接続中…';
    $('btn-join').disabled = true;
    try {
      state.transport = Transport.joinRoom({
        code: code,
        onLog: diag,
        onOpen: function (endpoint) {
          $('btn-join').disabled = false;
          $('lobby-status').textContent = '';
          makeClient(endpoint);
        },
        onError: function (err) {
          $('btn-join').disabled = false;
          diag('join error: ' + (err && err.type ? err.type : err));
          $('lobby-status').textContent =
            'つながりませんでした。コードと、ホストが部屋を開いているか確認してね';
          cleanupSession();
        }
      });
    } catch (e) {
      $('btn-join').disabled = false;
      $('lobby-status').textContent = '接続の準備に失敗しました: ' + e.message;
    }
  }

  function cleanupSession() {
    if (state.room) {
      try { state.room.closeRoom('closed'); } catch (e) { /* noop */ }
      state.room = null;
    }
    if (state.transport) {
      try { state.transport.destroy(); } catch (e) { /* noop */ }
      state.transport = null;
    }
    state.client = null;
    state.myId = null;
    state.players = [];
    state.snapshot = null;
    state.committedIds = [];
    state.awaitingResult = false;
    state.practiceSetup = null;
  }

  function leaveAndReset() {
    if (state.mode === 'guest' && state.client) {
      try { state.client.leave(); } catch (e) { /* noop */ }
    }
    cleanupSession();
    state.mode = null;
    showScreen('lobby');
  }
  function resetToLobby() {
    cleanupSession();
    state.mode = null;
    showScreen('lobby');
  }

  /* ---- サーバー（ホスト）からのメッセージ ---- */
  function onServerMessage(msg) {
    diag('recv: ' + msg.type);
    switch (msg.type) {
      case 'welcome':
        state.myId = msg.playerId;
        state.players = msg.players;
        state.settings = msg.settings;
        state.topic = msg.topic;
        if (state.mode === 'practice' && state.practiceSetup) {
          var setup = state.practiceSetup;
          state.practiceSetup = null;
          state.client.hostSettings(setup.settings);
          for (var i = 0; i < setup.cpuCount; i++) state.client.hostAddCpu();
          state.client.hostStart();
        } else {
          showScreen('room');
          renderRoom();
        }
        break;
      case 'room-state':
        state.players = msg.players;
        state.settings = msg.settings;
        state.topic = msg.topic;
        if (!$('screen-room').classList.contains('hidden')) renderRoom();
        break;
      case 'phase':
        state.topic = msg.topic;
        if (msg.settings) state.settings = msg.settings;
        if (msg.players) state.players = msg.players;
        if (msg.phase === 'word-input') {
          state.committedIds = [];
          $('word-topic').textContent = state.topic;
          $('word-input').value = '';
          updateWordPreview();
          $('btn-commit').disabled = false;
          renderCommitList();
          showScreen('word');
        } else if (msg.phase === 'lobby') {
          showScreen('room');
          renderRoom();
        }
        break;
      case 'commit-state':
        state.committedIds = msg.committedIds;
        if (msg.players) state.players = msg.players;
        renderCommitList();
        break;
      case 'battle-start':
        state.snapshot = msg.snapshot;
        state.awaitingResult = false;
        state.lastHitPositions = {};
        $('battle-topic').textContent = msg.snapshot.topic;
        $('battle-log').innerHTML = '';
        addLog('バトルスタート！ 先手は ' + playerName(msg.snapshot.currentPlayerId) + ' さん');
        showScreen('battle');
        renderBattle();
        break;
      case 'attack-declared':
        state.awaitingResult = true;
        renderBattle();
        break;
      case 'attack-result':
        state.snapshot = msg.snapshot;
        state.awaitingResult = false;
        state.lastHitPositions = msg.hits || {};
        addAttackLog(msg);
        renderBattle();
        break;
      case 'player-left':
        if (msg.snapshot) state.snapshot = msg.snapshot;
        addLog(playerName(msg.playerId) + ' さんが退出しました（脱落扱い）');
        renderBattle();
        break;
      case 'reveal-request':
        if (msg.snapshot) state.snapshot = msg.snapshot;
        renderBattle();
        break;
      case 'game-over':
        state.snapshot = msg.snapshot;
        if (msg.players) state.players = msg.players;
        renderResult(msg);
        showScreen('result');
        break;
      case 'room-closed':
        toast('部屋が終了しました');
        resetToLobby();
        break;
      case 'error':
        toast(msg.message || 'エラーが発生しました');
        if (state.mode === 'guest') resetToLobby();
        break;
    }
  }

  function addLog(text) {
    var ul = $('battle-log');
    var li = document.createElement('li');
    li.textContent = text;
    ul.appendChild(li);
    ul.scrollTop = ul.scrollHeight;
  }

  function addAttackLog(msg) {
    var attacker = playerName(msg.attackerId);
    var hitNames = Object.keys(msg.hits || {}).map(function (pid) {
      return playerName(pid) + (pid === msg.attackerId ? '（自爆！）' : '');
    });
    var text = attacker + ' の攻撃「' + msg.char + '」→ ' +
      (hitNames.length ? hitNames.join('、') + ' に命中！' : '全員はずれ');
    addLog(text);
    (msg.eliminatedIds || []).forEach(function (pid) {
      addLog(playerName(pid) + ' さんが脱落…');
    });
    (msg.timedOutIds || []).forEach(function (pid) {
      addLog('（' + playerName(pid) + ' さんの応答がなかったため外れ扱い）');
    });
    if (msg.canAttackAgain) addLog(attacker + ' さんはもう1回攻撃できます');
  }

  /* ---- 部屋画面 ---- */
  function renderRoom() {
    var practice = state.mode === 'practice';
    $('room-code-card').classList.toggle('hidden', practice);
    $('room-code').textContent = state.roomCode || '------';
    $('player-count').textContent = '(' + state.players.length + ' / 6)';
    var ul = $('player-list');
    ul.innerHTML = state.players.map(function (p) {
      var badges = '';
      if (p.isHost) badges += '<span class="badge">ホスト</span>';
      if (p.isCpu) badges += '<span class="badge cpu">CPU</span>';
      if (p.id === state.myId) badges += '<span class="badge">あなた</span>';
      var remove = (isHost() && p.isCpu)
        ? '<button class="remove-cpu" data-remove-cpu="' + p.id + '">はずす</button>' : '';
      return '<li>' + parrotSvg(p.colorIndex) +
        '<span>' + esc(p.name) + '</span>' + badges + remove + '</li>';
    }).join('');
    ul.querySelectorAll('[data-remove-cpu]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.client.hostRemoveCpu(btn.getAttribute('data-remove-cpu'));
      });
    });
    $('host-controls').classList.toggle('hidden', !isHost());
    $('room-waiting').classList.toggle('hidden', isHost());
    if (isHost()) {
      $('room-topic').value = state.settings.topicId;
      $('room-strength').value = state.settings.cpuStrength;
      if (document.activeElement !== $('room-custom-topic')) {
        $('room-custom-topic').value = state.settings.customTopic || '';
      }
      $('btn-start').disabled = state.players.length < 2;
      $('btn-add-cpu').disabled = state.players.length >= 6;
    }
  }

  function pushRoomSettings() {
    if (!isHost() || !state.client) return;
    state.client.hostSettings({
      topicId: $('room-topic').value,
      customTopic: $('room-custom-topic').value.trim(),
      cpuStrength: $('room-strength').value
    });
    localStorage.setItem('moji-royale-strength', $('room-strength').value);
  }

  /* ---- 言葉入力 ---- */
  function updateWordPreview() {
    var raw = $('word-input').value;
    var preview = $('word-preview');
    if (!raw.trim()) {
      preview.innerHTML = '';
      $('btn-commit').disabled = true;
      return;
    }
    var v = Core.validateWord(raw);
    if (v.ok) {
      preview.innerHTML = '「<span class="normalized">' + esc(v.normalized) +
        '</span>」として登録されます（' + v.length + '文字）';
      $('btn-commit').disabled = false;
    } else {
      var reason = v.errors.indexOf('invalid-char') !== -1
        ? 'ひらがな・カタカナ・「ー」だけ使えます'
        : '2〜7文字で入力してね（いま ' + v.length + ' 文字）';
      preview.innerHTML = '<span class="error">' + esc(reason) + '</span>';
      $('btn-commit').disabled = true;
    }
  }

  function renderCommitList() {
    var ul = $('commit-list');
    ul.innerHTML = state.players.map(function (p) {
      var done = state.committedIds.indexOf(p.id) !== -1;
      return '<li>' + parrotSvg(p.colorIndex) + '<span>' + esc(p.name) + '</span>' +
        (done ? '<span class="badge done">決定！</span>'
              : '<span class="badge">考え中…</span>') + '</li>';
    }).join('');
  }

  /* ---- 対戦画面 ---- */
  var BOARD_ROWS = [
    ['あ', 'い', 'う', 'え', 'お'],
    ['か', 'き', 'く', 'け', 'こ'],
    ['さ', 'し', 'す', 'せ', 'そ'],
    ['た', 'ち', 'つ', 'て', 'と'],
    ['な', 'に', 'ぬ', 'ね', 'の'],
    ['は', 'ひ', 'ふ', 'へ', 'ほ'],
    ['ま', 'み', 'む', 'め', 'も'],
    ['や', null, 'ゆ', null, 'よ'],
    ['ら', 'り', 'る', 'れ', 'ろ'],
    ['わ', 'を', 'ん', 'ー', null]
  ];

  function renderBattle() {
    var snap = state.snapshot;
    if (!snap) return;
    var myTurn = snap.currentPlayerId === state.myId && snap.phase === 'playing';
    var banner = $('turn-banner');
    if (snap.phase === 'finished') {
      banner.textContent = '勝負あり！';
      banner.classList.remove('my-turn');
    } else if (myTurn) {
      banner.textContent = snap.attacksThisTurn > 0
        ? 'あなたの番！ もう1回攻撃できます'
        : 'あなたの番！ 1文字選んで攻撃';
      banner.classList.add('my-turn');
    } else {
      banner.textContent = playerName(snap.currentPlayerId) + ' さんの番です';
      banner.classList.remove('my-turn');
    }

    var myWord = state.client ? state.client.myWord : null;
    $('battle-players').innerHTML = snap.players.map(function (p) {
      var tiles = p.revealedChars.map(function (ch, i) {
        var cls = 'tile';
        var text = '';
        if (ch) {
          cls += ' revealed';
          text = ch;
          if ((state.lastHitPositions[p.id] || []).indexOf(i) !== -1) cls += ' just-hit';
        } else if (p.id === state.myId && myWord) {
          cls += ' own-hidden';
          text = Array.from(myWord)[i] || '';
        }
        return '<span class="' + cls + '">' + esc(text) + '</span>';
      }).join('');
      var stateLabel = !p.alive
        ? (p.disconnected ? '退出' : '脱落')
        : (snap.currentPlayerId === p.id && snap.phase === 'playing' ? '攻撃中' : '');
      return '<div class="player-panel' +
        (snap.currentPlayerId === p.id && snap.phase === 'playing' ? ' current' : '') +
        (!p.alive ? ' eliminated' : '') + '">' +
        '<div class="panel-head">' + parrotSvg(p.colorIndex, { sad: !p.alive }) +
        '<div><div class="panel-name">' + esc(p.name) +
        (p.id === state.myId ? '（あなた）' : '') + '</div>' +
        '<div class="panel-state">' + esc(stateLabel) + '</div></div></div>' +
        '<div class="tiles">' + tiles + '</div></div>';
    }).join('');

    var hitChars = new Set();
    snap.players.forEach(function (p) {
      p.revealedChars.forEach(function (ch) { if (ch) hitChars.add(ch); });
    });
    var canAttack = myTurn && !state.awaitingResult;
    $('attack-board').innerHTML = BOARD_ROWS.map(function (row) {
      return row.map(function (ch) {
        if (!ch) return '<span class="spacer"></span>';
        var used = snap.usedChars.indexOf(ch) !== -1;
        var cls = 'char-btn' + (used ? ' used' : '') +
          (used && hitChars.has(ch) ? ' hit' : '') +
          (canAttack && !used ? ' ready' : '');
        return '<button class="' + cls + '" data-char="' + ch + '"' +
          (used || !canAttack ? ' disabled' : '') + '>' + ch + '</button>';
      }).join('');
    }).join('');
    $('attack-board').querySelectorAll('[data-char]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!state.client) return;
        state.awaitingResult = true;
        renderBattle();
        state.client.attack(btn.getAttribute('data-char'));
      });
    });
  }

  /* ---- 結果画面 ---- */
  function renderResult(msg) {
    var winner = state.players.find(function (p) { return p.id === msg.winnerId; });
    var snapWinner = msg.snapshot
      ? msg.snapshot.players.find(function (p) { return p.id === msg.winnerId; }) : null;
    var winnerColor = snapWinner ? snapWinner.colorIndex
      : (winner ? winner.colorIndex : 0);
    $('result-mascot').innerHTML = parrotSvg(winnerColor);
    $('result-title').textContent = msg.winnerId
      ? playerName(msg.winnerId) + ' さんの勝ち！'
      : '勝負あり！';
    var snapPlayers = msg.snapshot ? msg.snapshot.players : [];
    $('result-list').innerHTML = snapPlayers.map(function (p) {
      var reveal = (msg.reveals || {})[p.id] || {};
      var wordHtml;
      if (reveal.word) {
        wordHtml = '<span class="result-word">' + esc(reveal.word) + '</span>';
      } else if (reveal.status === 'disconnected') {
        wordHtml = '<span>（退出）</span>';
      } else {
        wordHtml = '<span>（開示なし）</span>';
      }
      var verify = '';
      if (reveal.ok === true) verify = '<span class="verify-ok">✓</span>';
      else if (reveal.ok === false) {
        verify = '<span class="verify-ng">⚠ 申告と一致しません</span>';
      }
      var mark = p.id === msg.winnerId ? '<span class="winner-mark">👑</span>' : '';
      return '<li>' + parrotSvg(p.colorIndex, { sad: p.id !== msg.winnerId }) +
        '<span>' + esc(p.name) + '</span>' + mark + wordHtml + verify + '</li>';
    }).join('');
    $('btn-rematch').classList.toggle('hidden', !isHost());
    $('result-waiting').classList.toggle('hidden', isHost());
  }

  /* ---- 初期化・イベント ---- */
  function fillTopicSelect(select) {
    select.innerHTML = Topics.TOPICS.map(function (t) {
      return '<option value="' + t.id + '">' + esc(t.label) + '</option>';
    }).join('');
  }

  function init() {
    $('build-label').textContent = 'build ' + BUILD;
    $('title-mascots').innerHTML =
      parrotSvg(2) +
      '<span class="main-wrap">' + parrotSvg(0) + '</span>' +
      parrotSvg(3);
    var mainSvg = $('title-mascots').querySelector('.main-wrap svg');
    if (mainSvg) mainSvg.classList.add('main');

    fillTopicSelect($('practice-topic'));
    fillTopicSelect($('room-topic'));

    var savedName = localStorage.getItem('moji-royale-name');
    if (savedName) $('name-input').value = savedName;
    var savedStrength = localStorage.getItem('moji-royale-strength');
    if (savedStrength && Cpu.STRENGTHS.indexOf(savedStrength) !== -1) {
      $('practice-strength').value = savedStrength;
      $('room-strength').value = savedStrength;
    }

    // 招待URL (?room=CODE) からコードを取り込む
    var params = new URLSearchParams(window.location.search);
    var roomParam = params.get('room');
    if (roomParam) {
      $('code-input').value = Transport.normalizeCode(roomParam);
      $('lobby-status').textContent = '招待コードを受け取りました。名前を入れて「部屋に入る」を押してね';
    }

    $('name-input').addEventListener('change', function () {
      localStorage.setItem('moji-royale-name', $('name-input').value.trim());
    });
    $('btn-create').addEventListener('click', function () {
      localStorage.setItem('moji-royale-name', myName());
      createRoom();
    });
    $('btn-join').addEventListener('click', function () {
      localStorage.setItem('moji-royale-name', myName());
      joinRoom();
    });
    $('btn-practice').addEventListener('click', function () {
      localStorage.setItem('moji-royale-name', myName());
      startPractice();
    });

    $('btn-copy-invite').addEventListener('click', function () {
      var url = window.location.origin + window.location.pathname +
        '?room=' + encodeURIComponent(state.roomCode);
      function done() { toast('招待URLをコピーしました'); }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done, function () {
          toast('コードは ' + state.roomCode + ' です');
        });
      } else {
        toast('コードは ' + state.roomCode + ' です');
      }
    });
    $('btn-add-cpu').addEventListener('click', function () {
      if (state.client) state.client.hostAddCpu();
    });
    $('btn-start').addEventListener('click', function () {
      if (state.client) state.client.hostStart();
    });
    $('room-topic').addEventListener('change', pushRoomSettings);
    $('room-strength').addEventListener('change', pushRoomSettings);
    $('room-custom-topic').addEventListener('change', pushRoomSettings);
    $('btn-leave-room').addEventListener('click', leaveAndReset);
    $('btn-leave-battle').addEventListener('click', leaveAndReset);
    $('btn-back-lobby').addEventListener('click', leaveAndReset);
    $('btn-rematch').addEventListener('click', function () {
      if (state.mode === 'practice') {
        // 練習は同じ条件で即再開
        startPractice();
      } else if (state.client) {
        state.client.hostRematch();
      }
    });

    $('word-input').addEventListener('input', updateWordPreview);
    $('btn-commit').addEventListener('click', function () {
      if (!state.client) return;
      $('btn-commit').disabled = true;
      state.client.commitWord($('word-input').value).then(function () {
        toast('言葉を決定しました。全員そろうのを待ってね');
      }).catch(function (e) {
        toast(e.message);
        updateWordPreview();
      });
    });

    $('btn-diag').addEventListener('click', function () {
      $('diag-panel').classList.toggle('hidden');
      $('diag-text').value = diagLines.join('\n');
    });
    $('btn-diag-copy').addEventListener('click', function () {
      var text = diagLines.join('\n');
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          toast('診断ログをコピーしました');
        });
      }
    });

    diag('ui init build ' + BUILD);
    showScreen('lobby');

    if ('serviceWorker' in navigator &&
        (window.location.protocol === 'https:' ||
         window.location.hostname === 'localhost' ||
         window.location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('sw.js').then(function () {
        diag('service worker registered');
      }).catch(function (e) {
        diag('service worker failed: ' + e.message);
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
