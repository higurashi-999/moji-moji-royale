'use strict';
/*
 * もじもじロワイヤル — プロトコル層（ホスト権威の部屋進行＋クライアント）
 * DOM・PeerJS非依存。通信は endpoint 抽象（send / onMessage / onClose / close）越しに行う。
 * - オンライン: transport.js が PeerJS DataChannel を endpoint に包む。
 * - 1人練習・ホスト自身: createLocalPair() のローカル接続で同じ HostRoom につなぐ。
 *   ホストの言葉も他の参加者と同じくホストのクライアント側だけに保持され、
 *   HostRoom（進行管理）は人間の言葉を知らない。
 *
 * メッセージ種別は SPEC §5 準拠。追加分:
 * - 参加者→ホスト: host-add-cpu / host-remove-cpu / host-settings / host-start /
 *   host-rematch（ホスト接続からのみ有効な操作指示）
 * - ホスト→全員: commit-state（言葉入力の進捗）、reveal-request（終了時開示の要求）、
 *   error（本人宛て）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    var core = null, cpu = null, topics = null;
    try { core = require('./game-core.js'); } catch (e) { /* noop */ }
    try { cpu = require('./cpu.js'); } catch (e) { /* noop */ }
    try { topics = require('./topics.js'); } catch (e) { /* noop */ }
    module.exports = factory(core, cpu, topics);
  } else {
    root.MojiRoyaleProtocol = factory(root.MojiRoyaleCore, root.MojiRoyaleCpu, root.MojiRoyaleTopics);
  }
})(typeof self !== 'undefined' ? self : this, function (Core, Cpu, Topics) {

  var MAX_PLAYERS = 6;
  var CPU_NAMES = ['ぴよこCPU', 'そらCPU', 'ひまわりCPU', 'さくらCPU', 'すみれCPU', 'みかんCPU'];

  // タイマーは素の関数呼び出しで使う（Safariで this 付き呼び出しが例外になるため）
  function makeTimers(opts) {
    var rawSet = (opts && opts.setTimeoutFn) || setTimeout;
    var rawClear = (opts && opts.clearTimeoutFn) || clearTimeout;
    return {
      set: function (fn, ms) { return rawSet(fn, ms); },
      clear: function (id) { if (id != null) rawClear(id); }
    };
  }

  function randomSalt() {
    try {
      var arr = new Uint8Array(16);
      crypto.getRandomValues(arr);
      return Array.from(arr).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    } catch (e) {
      return 'salt-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
  }

  /* ローカル接続ペア（練習モード・ホスト自身・テスト用） */
  function createLocalPair() {
    function makeEndpoint(getOther) {
      var ep = {
        _onMessage: null,
        _onClose: null,
        _closed: false,
        send: function (msg) {
          if (ep._closed) return;
          var other = getOther();
          var copy = JSON.parse(JSON.stringify(msg));
          queueMicrotask(function () {
            if (!other._closed && other._onMessage) other._onMessage(copy);
          });
        },
        onMessage: function (fn) { ep._onMessage = fn; },
        onClose: function (fn) { ep._onClose = fn; },
        close: function () {
          if (ep._closed) return;
          ep._closed = true;
          var other = getOther();
          queueMicrotask(function () {
            if (other._onClose) other._onClose();
          });
        }
      };
      return ep;
    }
    var a = makeEndpoint(function () { return b; });
    var b = makeEndpoint(function () { return a; });
    return { a: a, b: b };
  }

  /* ================= ホスト側: 部屋の進行管理 ================= */
  function HostRoom(opts) {
    opts = opts || {};
    this.core = opts.core || Core;
    this.cpu = opts.cpu || Cpu;
    this.topics = opts.topics || Topics;
    this.roomCode = opts.roomCode || '';
    this.hitReportTimeoutMs = opts.hitReportTimeoutMs != null ? opts.hitReportTimeoutMs : 10000;
    this.revealTimeoutMs = opts.revealTimeoutMs != null ? opts.revealTimeoutMs : 10000;
    this.cpuDelayMs = opts.cpuDelayMs != null ? opts.cpuDelayMs : 900;
    this.random = opts.random || Math.random;
    this.onLog = opts.onLog || function () {};
    this.timers = makeTimers(opts);

    this.phase = 'lobby'; // lobby | word-input | battle | reveal | result
    this.players = [];    // {id,name,isCpu,isHost,colorIndex,conn,connected,commit,cpuWord,cpuSalt}
    this.settings = { topicId: 'animal', customTopic: '', cpuStrength: 'normal' };
    this.game = null;
    this.attackSeq = 0;
    this.pendingAttack = null;
    this.pendingReveal = null;
    this.cpuTimer = null;
    this.closed = false;
    this._nextId = 1;
  }

  HostRoom.prototype.log = function (msg) { this.onLog('[host] ' + msg); };

  HostRoom.prototype.topicLabel = function () {
    if (this.settings.customTopic) return this.settings.customTopic;
    var t = this.topics && this.topics.getTopic(this.settings.topicId);
    return t ? t.label : this.settings.topicId;
  };

  HostRoom.prototype.attach = function (conn, attachOpts) {
    var self = this;
    var isHost = !!(attachOpts && attachOpts.isHost);
    conn.onMessage(function (msg) { self._onMessage(conn, isHost, msg); });
    conn.onClose(function () { self._onDisconnect(conn); });
  };

  HostRoom.prototype._playerByConn = function (conn) {
    return this.players.find(function (p) { return p.conn === conn; }) || null;
  };
  HostRoom.prototype._playerById = function (id) {
    return this.players.find(function (p) { return p.id === id; }) || null;
  };

  HostRoom.prototype._freeColor = function () {
    var used = new Set(this.players.map(function (p) { return p.colorIndex; }));
    for (var i = 0; i < MAX_PLAYERS; i++) if (!used.has(i)) return i;
    return 0;
  };

  HostRoom.prototype.publicPlayers = function () {
    return this.players.map(function (p) {
      return {
        id: p.id, name: p.name, isCpu: p.isCpu, isHost: p.isHost,
        colorIndex: p.colorIndex, connected: p.connected,
        committed: !!p.commit
      };
    });
  };

  HostRoom.prototype._send = function (player, msg) {
    if (player && player.conn && player.connected) {
      try { player.conn.send(msg); } catch (e) { this.log('send error: ' + e.message); }
    }
  };

  HostRoom.prototype._broadcast = function (msg) {
    var self = this;
    this.players.forEach(function (p) { self._send(p, msg); });
  };

  HostRoom.prototype._broadcastRoomState = function () {
    this._broadcast({
      type: 'room-state',
      phase: this.phase,
      roomCode: this.roomCode,
      players: this.publicPlayers(),
      settings: this.settings,
      topic: this.topicLabel()
    });
  };

  HostRoom.prototype._onMessage = function (conn, isHostConn, msg) {
    if (this.closed || !msg || typeof msg.type !== 'string') return;
    var player = this._playerByConn(conn);
    switch (msg.type) {
      case 'join': this._onJoin(conn, isHostConn, msg); break;
      case 'commit': if (player) this._onCommit(player, msg); break;
      case 'attack': if (player) this._onAttack(player, msg); break;
      case 'hit-report': if (player) this._onHitReport(player, msg); break;
      case 'reveal': if (player) this._onReveal(player, msg); break;
      case 'leave': if (player) this._handleLeave(player); break;
      case 'host-add-cpu': if (player && player.isHost) this._addCpu(); break;
      case 'host-remove-cpu': if (player && player.isHost) this._removeCpu(msg.playerId); break;
      case 'host-settings': if (player && player.isHost) this._updateSettings(msg.settings); break;
      case 'host-start': if (player && player.isHost) this._startGame(); break;
      case 'host-rematch': if (player && player.isHost) this._rematch(); break;
      default: this.log('unknown message: ' + msg.type);
    }
  };

  HostRoom.prototype._onJoin = function (conn, isHost, msg) {
    if (this._playerByConn(conn)) return;
    if (this.phase !== 'lobby') {
      conn.send({ type: 'error', code: 'in-game', message: '対戦中のため参加できません' });
      conn.close();
      return;
    }
    if (this.players.length >= MAX_PLAYERS) {
      conn.send({ type: 'error', code: 'room-full', message: '部屋が満員です' });
      conn.close();
      return;
    }
    var name = String(msg.name || 'ゲスト').slice(0, 12) || 'ゲスト';
    var player = {
      id: 'p' + (this._nextId++),
      name: name, isCpu: false, isHost: isHost,
      colorIndex: this._freeColor(),
      conn: conn, connected: true,
      commit: null, cpuWord: null, cpuSalt: null
    };
    this.players.push(player);
    this.log(name + ' joined as ' + player.id);
    this._send(player, {
      type: 'welcome',
      playerId: player.id,
      roomCode: this.roomCode,
      phase: this.phase,
      players: this.publicPlayers(),
      settings: this.settings,
      topic: this.topicLabel()
    });
    this._broadcastRoomState();
  };

  HostRoom.prototype._addCpu = function () {
    if (this.phase !== 'lobby' || this.players.length >= MAX_PLAYERS) return;
    var color = this._freeColor();
    var cpu = {
      id: 'p' + (this._nextId++),
      name: CPU_NAMES[color] || 'CPU',
      isCpu: true, isHost: false, colorIndex: color,
      conn: null, connected: true,
      commit: null, cpuWord: null, cpuSalt: null
    };
    this.players.push(cpu);
    this._broadcastRoomState();
  };

  HostRoom.prototype._removeCpu = function (playerId) {
    if (this.phase !== 'lobby') return;
    this.players = this.players.filter(function (p) {
      return !(p.id === playerId && p.isCpu);
    });
    this._broadcastRoomState();
  };

  HostRoom.prototype._updateSettings = function (settings) {
    if (!settings) return;
    if (typeof settings.topicId === 'string') this.settings.topicId = settings.topicId;
    if (typeof settings.customTopic === 'string') {
      this.settings.customTopic = settings.customTopic.slice(0, 30);
    }
    if (typeof settings.cpuStrength === 'string') {
      this.settings.cpuStrength = this.cpu.normalizeStrength(settings.cpuStrength);
    }
    this._broadcastRoomState();
  };

  HostRoom.prototype._startGame = function () {
    var self = this;
    if (this.phase !== 'lobby') return;
    var active = this.players.filter(function (p) { return p.connected; });
    if (active.length < 2) return;
    this.players = active;
    this.phase = 'word-input';
    this.game = null;
    this.pendingAttack = null;
    this.pendingReveal = null;
    var usedCpuWords = [];
    this.players.forEach(function (p) {
      p.commit = null;
      p.cpuWord = null;
      p.cpuSalt = null;
      if (p.isCpu) {
        p.cpuWord = self.cpu.chooseWord({
          topicId: self.settings.customTopic ? null : self.settings.topicId,
          strength: self.settings.cpuStrength,
          random: self.random,
          excludeWords: usedCpuWords,
          topics: self.topics
        });
        usedCpuWords.push(p.cpuWord);
        p.cpuSalt = randomSalt();
        // CPUのコミットメントも人間と同じ形で登録する
        self.core.commitmentHash(p.cpuWord, p.cpuSalt).then(function (hash) {
          p.commit = { wordLength: Array.from(p.cpuWord).length, hash: hash };
          self._broadcastCommitState();
          self._maybeStartBattle();
        }).catch(function (e) {
          self.log('cpu commitment failed: ' + e.message);
        });
      }
    });
    this._broadcast({
      type: 'phase', phase: 'word-input',
      topic: this.topicLabel(), topicId: this.settings.topicId,
      settings: this.settings, players: this.publicPlayers()
    });
    this._broadcastCommitState();
  };

  HostRoom.prototype._broadcastCommitState = function () {
    this._broadcast({
      type: 'commit-state',
      committedIds: this.players.filter(function (p) { return !!p.commit; })
        .map(function (p) { return p.id; }),
      players: this.publicPlayers()
    });
  };

  HostRoom.prototype._onCommit = function (player, msg) {
    if (this.phase !== 'word-input' || player.isCpu) return;
    var len = msg.wordLength;
    if (!Number.isInteger(len) || len < 2 || len > 7 || typeof msg.hash !== 'string') {
      this._send(player, { type: 'error', code: 'invalid-commit', message: '言葉の登録が不正です' });
      return;
    }
    player.commit = { wordLength: len, hash: msg.hash };
    this._broadcastCommitState();
    this._maybeStartBattle();
  };

  HostRoom.prototype._maybeStartBattle = function () {
    if (this.phase !== 'word-input') return;
    var active = this.players.filter(function (p) { return p.connected; });
    if (active.length < 2) return;
    if (!active.every(function (p) { return !!p.commit; })) return;
    this.players = active;
    var firstIndex = Math.floor(this.random() * this.players.length);
    this.game = this.core.createGame(this.players.map(function (p) {
      return {
        id: p.id, name: p.name, isCpu: p.isCpu,
        word: p.isCpu ? p.cpuWord : undefined,
        wordLength: p.commit.wordLength
      };
    }), { topic: this.topicLabel(), firstPlayerIndex: firstIndex });
    this.phase = 'battle';
    this.attackSeq = 0;
    this._broadcast({ type: 'battle-start', snapshot: this.snapshot() });
    this._scheduleCpu();
  };

  HostRoom.prototype.snapshot = function () {
    var self = this;
    if (!this.game) return null;
    var revealedCharByPlayer = {};
    this.game.history.forEach(function (entry) {
      Object.keys(entry.hits).forEach(function (pid) {
        revealedCharByPlayer[pid] = revealedCharByPlayer[pid] || {};
        entry.hits[pid].forEach(function (pos) {
          revealedCharByPlayer[pid][pos] = entry.char;
        });
      });
    });
    return {
      topic: this.topicLabel(),
      topicId: this.settings.customTopic ? null : this.settings.topicId,
      players: this.game.players.map(function (gp) {
        var rp = self._playerById(gp.id);
        var chars = [];
        for (var i = 0; i < gp.wordLength; i++) {
          chars.push(gp.revealed[i]
            ? ((revealedCharByPlayer[gp.id] || {})[i] || '?')
            : null);
        }
        return {
          id: gp.id, name: gp.name, isCpu: gp.isCpu,
          isHost: rp ? rp.isHost : false,
          colorIndex: rp ? rp.colorIndex : 0,
          wordLength: gp.wordLength,
          revealedChars: chars,
          alive: gp.alive,
          disconnected: gp.disconnected
        };
      }),
      usedChars: this.game.usedChars.slice(),
      currentPlayerId: this.game.phase === 'playing'
        ? this.core.currentPlayer(this.game).id : null,
      attacksThisTurn: this.game.attacksThisTurn,
      phase: this.game.phase,
      winnerId: this.game.winnerId
    };
  };

  HostRoom.prototype._onAttack = function (player, msg) {
    if (this.phase !== 'battle' || !this.game || this.pendingAttack) return;
    var current = this.core.currentPlayer(this.game);
    if (!current || current.id !== player.id) return;
    this._declareAttack(player.id, msg.char);
  };

  HostRoom.prototype._declareAttack = function (attackerId, char) {
    var self = this;
    var c = this.core.normalizeWord(char || '');
    if (this.core.ATTACK_CHARS.indexOf(c) === -1) return;
    if (this.game.usedChars.indexOf(c) !== -1) return;
    this.attackSeq += 1;
    var seq = this.attackSeq;
    this.pendingAttack = {
      seq: seq, attackerId: attackerId, char: c,
      reports: {}, timer: null
    };
    this._broadcast({
      type: 'attack-declared', attackSeq: seq, attackerId: attackerId, char: c
    });
    // CPUと切断者はホスト側で即時申告
    this.players.forEach(function (p) {
      if (p.isCpu) {
        self.pendingAttack.reports[p.id] = self.core.hitPositions(p.cpuWord, c);
      } else if (!p.connected) {
        self.pendingAttack.reports[p.id] = [];
      }
    });
    if (this._allReportsIn()) {
      this._resolvePendingAttack([]);
      return;
    }
    // hit-report が返らない場合は10秒で「外れ」扱い（SPEC §5.3）
    this.pendingAttack.timer = this.timers.set(function () {
      if (!self.pendingAttack || self.pendingAttack.seq !== seq) return;
      var timedOut = [];
      self.players.forEach(function (p) {
        if (!(p.id in self.pendingAttack.reports)) {
          self.pendingAttack.reports[p.id] = [];
          timedOut.push(p.id);
        }
      });
      self.log('hit-report timeout: ' + timedOut.join(','));
      self._resolvePendingAttack(timedOut);
    }, this.hitReportTimeoutMs);
  };

  HostRoom.prototype._allReportsIn = function () {
    var reports = this.pendingAttack.reports;
    return this.players.every(function (p) { return p.id in reports; });
  };

  HostRoom.prototype._onHitReport = function (player, msg) {
    if (!this.pendingAttack || msg.attackSeq !== this.pendingAttack.seq) return;
    if (player.id in this.pendingAttack.reports) return;
    var positions = Array.isArray(msg.positions)
      ? msg.positions.filter(function (n) { return Number.isInteger(n); })
      : [];
    this.pendingAttack.reports[player.id] = positions;
    if (this._allReportsIn()) this._resolvePendingAttack([]);
  };

  HostRoom.prototype._resolvePendingAttack = function (timedOutIds) {
    var pending = this.pendingAttack;
    if (!pending) return;
    this.timers.clear(pending.timer);
    this.pendingAttack = null;
    var outcome;
    try {
      outcome = this.core.applyAttackResult(
        this.game, pending.attackerId, pending.char, pending.reports);
    } catch (e) {
      // 不正な命中申告（範囲外・公開済み位置など）は外れ扱いにして進行を止めない。
      // 虚偽は終了時検証で検出される。
      this.log('invalid hit-report, treating as miss: ' + e.message);
      var sanitized = {};
      var game = this.game;
      Object.keys(pending.reports).forEach(function (pid) {
        var gp = game.players.find(function (p) { return p.id === pid; });
        sanitized[pid] = (pending.reports[pid] || []).filter(function (pos) {
          return gp && pos >= 0 && pos < gp.wordLength && !gp.revealed[pos];
        });
      });
      outcome = this.core.applyAttackResult(
        this.game, pending.attackerId, pending.char, sanitized);
    }
    this.game = outcome.state;
    var r = outcome.result;
    this._broadcast({
      type: 'attack-result',
      attackSeq: pending.seq,
      attackerId: r.attackerId, char: r.char, hits: r.hits,
      eliminatedIds: r.eliminatedIds,
      canAttackAgain: r.canAttackAgain,
      nextPlayerId: r.nextPlayerId,
      winnerId: r.winnerId,
      timedOutIds: timedOutIds || [],
      snapshot: this.snapshot()
    });
    if (this.game.phase === 'finished') {
      this._startReveal();
    } else {
      this._scheduleCpu();
    }
  };

  HostRoom.prototype._scheduleCpu = function () {
    var self = this;
    this.timers.clear(this.cpuTimer);
    if (this.phase !== 'battle' || !this.game || this.game.phase !== 'playing') return;
    var current = this.core.currentPlayer(this.game);
    if (!current || !current.isCpu || !current.alive) return;
    this.cpuTimer = this.timers.set(function () {
      if (self.phase !== 'battle' || !self.game || self.game.phase !== 'playing') return;
      if (self.pendingAttack) return;
      var cur = self.core.currentPlayer(self.game);
      if (!cur || cur.id !== current.id) return;
      var roomPlayer = self._playerById(cur.id);
      var char = self.cpu.chooseAttack({
        view: Object.assign({}, self.snapshot(), { selfId: cur.id }),
        myWord: roomPlayer ? roomPlayer.cpuWord : '',
        strength: self.settings.cpuStrength,
        random: self.random,
        topics: self.topics
      });
      if (char) self._declareAttack(cur.id, char);
    }, this.cpuDelayMs);
  };

  HostRoom.prototype._startReveal = function () {
    var self = this;
    this.phase = 'reveal';
    this.pendingReveal = { reveals: {}, timer: null };
    this.players.forEach(function (p) {
      if (p.isCpu) {
        self.pendingReveal.reveals[p.id] = { word: p.cpuWord, salt: p.cpuSalt };
      }
    });
    this._broadcast({
      type: 'reveal-request',
      winnerId: this.game ? this.game.winnerId : null,
      snapshot: this.snapshot()
    });
    if (this._allRevealsIn()) { this._finishGame(); return; }
    this.pendingReveal.timer = this.timers.set(function () {
      self._finishGame();
    }, this.revealTimeoutMs);
  };

  HostRoom.prototype._allRevealsIn = function () {
    if (!this.pendingReveal) return true;
    var reveals = this.pendingReveal.reveals;
    return this.players.every(function (p) {
      return !p.connected || (p.id in reveals);
    });
  };

  HostRoom.prototype._onReveal = function (player, msg) {
    if (this.phase !== 'reveal' || !this.pendingReveal) return;
    this.pendingReveal.reveals[player.id] = {
      word: String(msg.word || ''), salt: String(msg.salt || '')
    };
    if (this._allRevealsIn()) this._finishGame();
  };

  HostRoom.prototype._finishGame = function () {
    var self = this;
    if (this.phase === 'result') return;
    if (this.pendingReveal) this.timers.clear(this.pendingReveal.timer);
    var revealsIn = this.pendingReveal ? this.pendingReveal.reveals : {};
    this.pendingReveal = null;
    this.phase = 'result';
    var history = this.game ? this.game.history : [];
    var jobs = this.players.map(function (p) {
      if (!p.connected && !p.isCpu) {
        return Promise.resolve([p.id, { word: null, status: 'disconnected', ok: null }]);
      }
      var reveal = revealsIn[p.id];
      if (!reveal) {
        return Promise.resolve([p.id, { word: null, status: 'no-reveal', ok: false }]);
      }
      var word = self.core.normalizeWord(reveal.word);
      return self.core.commitmentHash(word, reveal.salt).then(function (hash) {
        var hashOk = !!(p.commit && hash === p.commit.hash);
        var historyOk = self.core.verifyWordAgainstHistory(word, p.id, history);
        return [p.id, {
          word: word, status: 'revealed',
          hashOk: hashOk, historyOk: historyOk, ok: hashOk && historyOk
        }];
      });
    });
    Promise.all(jobs).then(function (entries) {
      var reveals = {};
      entries.forEach(function (e) { reveals[e[0]] = e[1]; });
      self._broadcast({
        type: 'game-over',
        winnerId: self.game ? self.game.winnerId : null,
        reveals: reveals,
        snapshot: self.snapshot(),
        players: self.publicPlayers()
      });
    });
  };

  HostRoom.prototype._rematch = function () {
    if (this.phase !== 'result') return;
    // 切断した席は空席に戻し、部屋画面でお題を変えて再開できる形にする
    this.players = this.players.filter(function (p) { return p.connected; });
    this.players.forEach(function (p) { p.commit = null; p.cpuWord = null; });
    this.game = null;
    this.phase = 'lobby';
    this._broadcast({ type: 'phase', phase: 'lobby', topic: this.topicLabel() });
    this._broadcastRoomState();
  };

  HostRoom.prototype._handleLeave = function (player) {
    this._disconnectPlayer(player);
    if (player.conn) player.conn.close();
  };

  HostRoom.prototype._onDisconnect = function (conn) {
    var player = this._playerByConn(conn);
    if (player) this._disconnectPlayer(player);
  };

  HostRoom.prototype._disconnectPlayer = function (player) {
    if (this.closed) return;
    if (player.isHost) {
      this.closeRoom('host-left');
      return;
    }
    if (!player.connected && this.phase !== 'lobby') return;
    player.connected = false;
    this.log(player.name + ' disconnected in phase ' + this.phase);

    if (this.phase === 'lobby') {
      this.players = this.players.filter(function (p) { return p.id !== player.id; });
      this._broadcastRoomState();
      return;
    }
    if (this.phase === 'word-input') {
      var active = this.players.filter(function (p) { return p.connected; });
      if (active.length < 2) {
        this.players = active;
        this.phase = 'lobby';
        this._broadcast({ type: 'phase', phase: 'lobby', topic: this.topicLabel() });
        this._broadcastRoomState();
      } else {
        this._broadcastCommitState();
        this._maybeStartBattle();
      }
      return;
    }
    if (this.phase === 'battle' && this.game) {
      var gp = this.core.findPlayer(this.game, player.id);
      if (gp && gp.alive) {
        this.game = this.core.disconnectPlayer(this.game, player.id);
      }
      this._broadcast({
        type: 'player-left', playerId: player.id, reason: 'disconnect',
        snapshot: this.snapshot()
      });
      if (this.pendingAttack && !(player.id in this.pendingAttack.reports)) {
        this.pendingAttack.reports[player.id] = [];
        if (this._allReportsIn()) this._resolvePendingAttack([]);
        return;
      }
      if (this.game.phase === 'finished') {
        this._startReveal();
      } else {
        this._scheduleCpu();
      }
      return;
    }
    if (this.phase === 'reveal') {
      if (this._allRevealsIn()) this._finishGame();
    }
  };

  HostRoom.prototype.closeRoom = function (reason) {
    if (this.closed) return;
    this.closed = true;
    this.timers.clear(this.cpuTimer);
    if (this.pendingAttack) this.timers.clear(this.pendingAttack.timer);
    if (this.pendingReveal) this.timers.clear(this.pendingReveal.timer);
    this._broadcast({ type: 'room-closed', reason: reason || 'closed' });
    this.players.forEach(function (p) {
      if (p.conn) { try { p.conn.close(); } catch (e) { /* noop */ } }
    });
  };

  /* ================= クライアント側 ================= */
  function ClientSession(conn, opts) {
    opts = opts || {};
    this.conn = conn;
    this.core = opts.core || Core;
    this.name = opts.name || 'ゲスト';
    this.onMessage = opts.onMessage || function () {};
    this.onClose = opts.onClose || function () {};
    this.onLog = opts.onLog || function () {};
    this.myId = null;
    this.myWord = null;
    this.mySalt = null;
    var self = this;
    conn.onMessage(function (msg) { self._handle(msg); });
    conn.onClose(function () { self.onClose(); });
  }

  ClientSession.prototype.start = function () {
    this.conn.send({ type: 'join', name: this.name });
  };

  ClientSession.prototype._handle = function (msg) {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'welcome') this.myId = msg.playerId;
    if (msg.type === 'attack-declared') {
      var positions = this.myWord
        ? this.core.hitPositions(this.myWord, msg.char) : [];
      this.conn.send({
        type: 'hit-report', attackSeq: msg.attackSeq, positions: positions
      });
    }
    if (msg.type === 'reveal-request' && this.myWord) {
      this.conn.send({ type: 'reveal', word: this.myWord, salt: this.mySalt });
    }
    this.onMessage(msg);
  };

  /* 言葉を登録する。言葉自体はこの端末にだけ保持し、長さとハッシュだけ送る。 */
  ClientSession.prototype.commitWord = function (word) {
    var self = this;
    var v = this.core.validateWord(word);
    if (!v.ok) return Promise.reject(new Error('使えない言葉です'));
    this.myWord = v.normalized;
    this.mySalt = randomSalt();
    return this.core.commitmentHash(this.myWord, this.mySalt).then(function (hash) {
      self.conn.send({ type: 'commit', wordLength: v.length, hash: hash });
      return v.normalized;
    });
  };

  ClientSession.prototype.attack = function (char) {
    this.conn.send({ type: 'attack', char: char });
  };
  ClientSession.prototype.leave = function () {
    try { this.conn.send({ type: 'leave' }); } catch (e) { /* noop */ }
    this.conn.close();
  };
  // ホスト操作（ホスト接続のときだけ有効）
  ClientSession.prototype.hostAddCpu = function () { this.conn.send({ type: 'host-add-cpu' }); };
  ClientSession.prototype.hostRemoveCpu = function (playerId) {
    this.conn.send({ type: 'host-remove-cpu', playerId: playerId });
  };
  ClientSession.prototype.hostSettings = function (settings) {
    this.conn.send({ type: 'host-settings', settings: settings });
  };
  ClientSession.prototype.hostStart = function () { this.conn.send({ type: 'host-start' }); };
  ClientSession.prototype.hostRematch = function () { this.conn.send({ type: 'host-rematch' }); };

  return {
    HostRoom: HostRoom,
    ClientSession: ClientSession,
    createLocalPair: createLocalPair,
    randomSalt: randomSalt
  };
});
