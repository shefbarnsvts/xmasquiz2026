/* Christmas Cracker Quiz: network transport.
   Phones and the host talk through free public MQTT relays over secure WebSockets (outbound web traffic only),
   so it works on wifi that blocks device-to-device connections. It exposes the small subset of the PeerJS
   API that host.js and play.js use: new Peer(id), peer.connect(id), peer.on('open'|'connection'|'error'|'disconnected'),
   conn.on('open'|'data'|'close'), conn.send(), conn.close().
   The host and every phone connect to ALL relays at once and send each message to all of them. Receivers drop
   duplicates, so the quiz keeps working if one relay or port is blocked. */
(function () {
  'use strict';
  var NS = 'gpxmas26';
  var BROKERS = [
    { id: 'eclipse', url: 'wss://mqtt.eclipseprojects.io:443/mqtt' },
    { id: 'emqx', url: 'wss://broker.emqx.io:8084/mqtt' },
    { id: 'hivemq', url: 'wss://broker.hivemq.com:8884/mqtt' }
  ];
  var LIBS = [
    'https://cdn.jsdelivr.net/npm/mqtt@5.10.1/dist/mqtt.min.js',
    'https://unpkg.com/mqtt@5.10.1/dist/mqtt.min.js'
  ];
  var PING_MS = 4000, DEAD_MS = 14000, CONNECT_RETRY_MS = 3000, CONNECT_TRIES = 10;

  var brokerState = {};
  var Net = window.CQNet = {
    text: function () {
      return 'Relays: ' + BROKERS.map(function (b) { return b.id + ' ' + (brokerState[b.id] || 'connecting'); }).join(' · ');
    }
  };
  function showRelay() {
    var el = document.getElementById('relay');
    if (el) el.textContent = Net.text();
  }
  function setBroker(id, s) { brokerState[id] = s; showRelay(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showRelay); else showRelay();

  function rand(n) {
    var s = '';
    while (s.length < n) s += Math.random().toString(36).slice(2);
    return s.slice(0, n);
  }
  function loadMqtt(cb) {
    if (window.mqtt) return cb(null);
    var i = 0;
    (function next() {
      if (i >= LIBS.length) return cb(new Error('Could not load the MQTT library'));
      var s = document.createElement('script');
      s.src = LIBS[i++];
      s.onload = function () { if (window.mqtt) cb(null); else next(); };
      s.onerror = next;
      document.head.appendChild(s);
    })();
  }

  /* ---------- connection ---------- */
  function Conn(peer, cid, remote, open) {
    this.peer = peer; this.cid = cid; this.remote = remote; this.open = open;
    this.h = {}; this.seq = 0; this.seen = {}; this.lastRx = Date.now(); this.lastPing = 0;
    this.tries = 0; this.nextTry = 0; this.dropped = false;
  }
  Conn.prototype.on = function (e, f) { this.h[e] = f; return this; };
  Conn.prototype.emit = function (e, a) { if (this.h[e]) { try { this.h[e](a); } catch (x) { console.error(x); } } };
  Conn.prototype.send = function (d) {
    if (!this.open) return;
    this.peer.pub(this.remote, { k: 'data', cid: this.cid, from: this.peer.id, seq: ++this.seq, data: d });
  };
  Conn.prototype.close = function () {
    if (this.dropped) return;
    this.peer.pub(this.remote, { k: 'close', cid: this.cid, from: this.peer.id });
    this.drop();
  };
  Conn.prototype.drop = function () {
    if (this.dropped) return;
    this.dropped = true;
    var was = this.open; this.open = false;
    delete this.peer.conns[this.cid];
    if (was) this.emit('close');
  };

  /* ---------- peer ---------- */
  function Peer(id) {
    var self = this;
    this.id = id || ('c' + rand(10));
    this.topic = NS + '/' + this.id + '/in';
    this.h = {}; this.conns = {}; this.entries = [];
    this.isUp = false; this.everOpen = false; this.destroyed = false; this.disconnected = true;
    this.timer = setInterval(function () { self.tick(); }, 1000);
    this.openTimer = setTimeout(function () { if (!self.everOpen && !self.destroyed) self.emit('error', { type: 'network', message: 'No relay reachable yet' }); }, 12000);
    loadMqtt(function (err) {
      if (self.destroyed) return;
      if (err) { self.emit('error', { type: 'network', message: err.message }); return; }
      self.start();
    });
  }
  Peer.prototype.on = function (e, f) { this.h[e] = f; return this; };
  Peer.prototype.emit = function (e, a) { if (this.h[e]) { try { this.h[e](a); } catch (x) { console.error(x); } } };
  Peer.prototype.start = function () {
    var self = this;
    BROKERS.forEach(function (b) {
      var entry = { b: b, ok: false, client: null };
      self.entries.push(entry);
      var client;
      try {
        client = window.mqtt.connect(b.url, { clientId: 'cq' + rand(14), clean: true, reconnectPeriod: 2000, connectTimeout: 8000, keepalive: 30, protocolVersion: 4 });
      } catch (e) { setBroker(b.id, 'blocked'); return; }
      entry.client = client;
      client.on('connect', function () {
        client.subscribe(self.topic, { qos: 1 }, function (err) {
          if (err) { setBroker(b.id, 'blocked'); return; }
          entry.ok = true; setBroker(b.id, 'ok'); self.recount();
        });
      });
      client.on('message', function (t, payload) { self.onRaw(String(payload)); });
      function down() { entry.ok = false; setBroker(b.id, 'blocked'); self.recount(); }
      client.on('close', down); client.on('offline', down); client.on('error', down);
    });
  };
  Peer.prototype.recount = function () {
    var up = this.entries.some(function (e) { return e.ok; });
    if (up && !this.isUp) { this.isUp = true; this.disconnected = false; this.everOpen = true; this.emit('open', this.id); }
    else if (!up && this.isUp) { this.isUp = false; this.disconnected = true; this.emit('disconnected', this.id); }
  };
  Peer.prototype.pub = function (toId, msg) {
    var s = JSON.stringify(msg), t = NS + '/' + toId + '/in';
    this.entries.forEach(function (e) { if (e.ok && e.client) { try { e.client.publish(t, s, { qos: 1 }); } catch (x) { /* relay will reconnect */ } } });
  };
  Peer.prototype.connect = function (toId) {
    var c = new Conn(this, 'c' + rand(10), toId, false);
    this.conns[c.cid] = c;
    return c;
  };
  Peer.prototype.reconnect = function () { /* relays reconnect on their own */ };
  Peer.prototype.destroy = function () {
    this.destroyed = true;
    clearInterval(this.timer); clearTimeout(this.openTimer);
    Object.keys(this.conns).forEach(function (k) { try { this.conns[k].close(); } catch (e) { /* ignore */ } }, this);
    this.entries.forEach(function (e) { try { if (e.client) e.client.end(true); } catch (x) { /* ignore */ } });
  };
  Peer.prototype.onRaw = function (str) {
    var m; try { m = JSON.parse(str); } catch (e) { return; }
    if (!m || typeof m !== 'object' || !m.cid) return;
    var c = this.conns[m.cid], now = Date.now();
    if (m.k === 'connect') {
      if (!m.from) return;
      if (!c) {
        c = new Conn(this, m.cid, m.from, true);
        this.conns[m.cid] = c;
        this.emit('connection', c);
      }
      c.lastRx = now;
      this.pub(m.from, { k: 'accept', cid: m.cid, from: this.id });
    } else if (m.k === 'accept') {
      if (c) { c.lastRx = now; if (!c.open) { c.open = true; c.emit('open'); } }
    } else if (m.k === 'data') {
      if (!c) { if (m.from) this.pub(m.from, { k: 'reset', cid: m.cid, from: this.id }); return; }
      c.lastRx = now;
      if (c.seen[m.seq]) return;
      c.seen[m.seq] = 1;
      c.emit('data', m.data);
    } else if (m.k === 'ping') {
      if (c) c.lastRx = now; else if (m.from) this.pub(m.from, { k: 'reset', cid: m.cid, from: this.id });
    } else if (m.k === 'reset' || m.k === 'close') {
      if (c) c.drop();
    }
  };
  Peer.prototype.tick = function () {
    var now = Date.now(), self = this;
    Object.keys(this.conns).forEach(function (k) {
      var c = self.conns[k];
      if (!c) return;
      if (c.open) {
        if (now - c.lastRx > DEAD_MS) { c.drop(); return; }
        if (now - c.lastPing > PING_MS) { c.lastPing = now; self.pub(c.remote, { k: 'ping', cid: c.cid, from: self.id }); }
      } else if (self.isUp && now >= c.nextTry) {
        if (c.tries >= CONNECT_TRIES) {
          delete self.conns[k]; c.dropped = true;
          self.emit('error', { type: 'peer-unavailable', message: 'Could not find ' + c.remote });
          return;
        }
        c.tries++; c.nextTry = now + CONNECT_RETRY_MS;
        self.pub(c.remote, { k: 'connect', cid: c.cid, from: self.id });
      }
    });
  };

  window.Peer = Peer;
})();
