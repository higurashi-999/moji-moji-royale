'use strict';
/* もじもじロワイヤル Service Worker: ネットワーク優先＋版数付きキャッシュ。
   新しいbuildを配ったら CACHE_NAME の版数を上げること。 */
var CACHE_NAME = 'moji-moji-royale-2026-12-19.1';
var ASSETS = [
  './',
  './index.html',
  './css/style.css',
  './icon.svg',
  './vendor/peerjs.min.js',
  './js/game-core.js',
  './js/topics.js',
  './js/cpu.js',
  './js/protocol.js',
  './js/transport.js',
  './js/ui.js'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(ASSETS);
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        return key === CACHE_NAME ? null : caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request).then(function (response) {
      var copy = response.clone();
      caches.open(CACHE_NAME).then(function (cache) {
        cache.put(event.request, copy);
      });
      return response;
    }).catch(function () {
      return caches.match(event.request);
    })
  );
});
