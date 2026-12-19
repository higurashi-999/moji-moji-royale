'use strict';
/*
 * もじもじロワイヤル — 通信層（PeerJS / WebRTC のラッパー）
 * DataChannel を protocol.js の endpoint 抽象（send / onMessage / onClose / close）に包む。
 * PeerJS 本体は vendor/peerjs.min.js を同梱（CDN依存なし）。
 *
 * ICE: STUN に加えて無料の公開 TURN（Open Relay Project）も使う。
 * モバイル回線同士（対称型NAT）では STUN だけだと直接接続できないことが多く、
 * その場合は TURN が暗号化済みデータを中継する（中身は読めず、保存もされない）。
 * 前作『みやぶれ！てんしとあくま』の net.js と同じ構成。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root);
  } else {
    root.MojiRoyaleTransport = factory(root);
  }
})(typeof self !== 'undefined' ? self : this, function (root) {

  var ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
    {
      urls: [
        'turn:openrelay.metered.ca:80',
        'turn:openrelay.metered.ca:80?transport=tcp',
        'turn:openrelay.metered.ca:443',
        'turn:openrelay.metered.ca:443?transport=tcp',
        'turns:openrelay.metered.ca:443?transport=tcp'
      ],
      username: 'openrelayproject',
      credential: 'openrelayproject'
    }
  ];

  var CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 紛らわしい I/L/O/0/1 を除く

  function generateRoomCode(random) {
    var rnd = random || Math.random;
    var code = '';
    for (var i = 0; i < 6; i++) {
      code += CODE_CHARS[Math.floor(rnd() * CODE_CHARS.length)];
    }
    return code;
  }

  function normalizeCode(raw) {
    // 全角英数→半角（日本語キーボード入力対策）
    var half = String(raw || '').replace(/[！-～]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0xfee0);
    });
    return half.toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function peerIdFor(code) {
    return 'moji-moji-royale-' + normalizeCode(code).toLowerCase();
  }

  // PeerJS DataConnection を endpoint に包む
  function wrapConnection(conn, onLog) {
    var log = onLog || function () {};
    var messageHandler = null;
    var closeHandler = null;
    var closed = false;
    var queued = [];
    function fireClose() {
      if (closed) return;
      closed = true;
      if (closeHandler) closeHandler();
    }
    conn.on('data', function (data) {
      if (messageHandler) messageHandler(data);
      else queued.push(data);
    });
    conn.on('close', fireClose);
    conn.on('error', function (err) {
      log('connection error: ' + (err && err.message ? err.message : err));
      fireClose();
    });
    // ICE切断は即 close にならないことがある。disconnected が続いたら切断扱い。
    var graceTimer = null;
    var pc = conn.peerConnection;
    if (pc && typeof pc.addEventListener === 'function') {
      pc.addEventListener('iceconnectionstatechange', function () {
        var state = pc.iceConnectionState;
        log('ice state: ' + state);
        if (state === 'disconnected' || state === 'failed') {
          if (!graceTimer) {
            graceTimer = setTimeout(fireClose, state === 'failed' ? 1000 : 6000);
          }
        } else if (state === 'connected' || state === 'completed') {
          if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
        }
      });
    }
    return {
      send: function (msg) {
        if (closed) return;
        try { conn.send(msg); } catch (e) { log('send error: ' + e.message); }
      },
      onMessage: function (fn) {
        messageHandler = fn;
        queued.splice(0).forEach(function (m) { fn(m); });
      },
      onClose: function (fn) { closeHandler = fn; },
      close: function () {
        try { conn.close(); } catch (e) { /* noop */ }
        fireClose();
      }
    };
  }

  function peerOptions() {
    return { debug: 0, config: { iceServers: ICE_SERVERS } };
  }

  /*
   * ホストとして部屋を開く。
   * opts: { code, onConnection(endpoint), onLog, onError, PeerCtor? }
   * 戻り値: { code, destroy() }
   */
  function hostRoom(opts) {
    var PeerCtor = opts.PeerCtor || root.Peer;
    if (!PeerCtor) throw new Error('PeerJS が読み込まれていません');
    var log = opts.onLog || function () {};
    var peer = new PeerCtor(peerIdFor(opts.code), peerOptions());
    var destroyed = false;
    peer.on('open', function (id) { log('host peer open: ' + id); });
    peer.on('connection', function (conn) {
      log('guest connecting...');
      var endpoint = wrapConnection(conn, log);
      var delivered = false;
      conn.on('open', function () {
        if (delivered) return;
        delivered = true;
        log('guest connected');
        opts.onConnection(endpoint);
      });
    });
    peer.on('error', function (err) {
      log('peer error: ' + (err && err.type ? err.type : err));
      if (opts.onError) opts.onError(err);
    });
    peer.on('disconnected', function () {
      log('signaling disconnected, reconnecting...');
      if (!destroyed) { try { peer.reconnect(); } catch (e) { /* noop */ } }
    });
    return {
      code: opts.code,
      destroy: function () {
        destroyed = true;
        try { peer.destroy(); } catch (e) { /* noop */ }
      }
    };
  }

  /*
   * ゲストとして部屋へ接続する。endpoint を返す（接続完了前に send しても
   * PeerJS 側でバッファされる想定だが、join は open 後に送るため
   * opts.onOpen を待ってから ClientSession.start() すること）。
   * opts: { code, onOpen(endpoint), onLog, onError, PeerCtor?, timeoutMs? }
   */
  function joinRoom(opts) {
    var PeerCtor = opts.PeerCtor || root.Peer;
    if (!PeerCtor) throw new Error('PeerJS が読み込まれていません');
    var log = opts.onLog || function () {};
    var peer = new PeerCtor(undefined, peerOptions());
    var destroyed = false;
    var opened = false;
    var timeout = setTimeout(function () {
      if (!opened && !destroyed) {
        log('join timeout');
        if (opts.onError) opts.onError(new Error('接続がタイムアウトしました'));
      }
    }, opts.timeoutMs || 20000);
    peer.on('open', function () {
      log('guest peer open, connecting to host...');
      var conn = peer.connect(peerIdFor(opts.code), { reliable: true });
      var endpoint = wrapConnection(conn, log);
      conn.on('open', function () {
        opened = true;
        clearTimeout(timeout);
        log('connected to host');
        opts.onOpen(endpoint);
      });
    });
    peer.on('error', function (err) {
      log('peer error: ' + (err && err.type ? err.type : err));
      clearTimeout(timeout);
      if (opts.onError) opts.onError(err);
    });
    return {
      destroy: function () {
        destroyed = true;
        clearTimeout(timeout);
        try { peer.destroy(); } catch (e) { /* noop */ }
      }
    };
  }

  return {
    ICE_SERVERS: ICE_SERVERS,
    generateRoomCode: generateRoomCode,
    normalizeCode: normalizeCode,
    peerIdFor: peerIdFor,
    wrapConnection: wrapConnection,
    hostRoom: hostRoom,
    joinRoom: joinRoom
  };
});
