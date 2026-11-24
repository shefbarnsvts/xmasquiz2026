/* Christmas Cracker Quiz: host. Runs the game on the presenter's laptop.
   Phones connect straight to this page over WebRTC (PeerJS). The host holds the answers and the scores,
   so phones never receive the correct answer until the reveal. */
(function () {
  'use strict';
  var LIMIT = 25;
  var LET = ['A', 'B', 'C', 'D'];
  var PREFIX = 'gpxmas-';
  var CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  var Q = window.QUIZ.Q, ROUNDS = window.QUIZ.ROUNDS;

  function $(s) { return document.querySelector(s); }
  function h(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function fmt(n) { return Number(n || 0).toLocaleString('en-GB'); }
  function lim(i) { return Q[i].t || LIMIT; }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } return null; }

  /* Scoring: a correct answer earns 1000 down to 500 as the clock runs out.
     The last question of each round is a Golden Bauble worth double. */
  function pts(i, a) {
    if (!a || a.c !== Q[i].a) return 0;
    var f = Math.max(0, Math.min(1, a.ms / (lim(i) * 1000)));
    var b = Math.round(1000 - 500 * f);
    return (i % 10 === 9) ? b * 2 : b;
  }

  var app = $('#app');
  var state = { phase: 'lobby', qi: 0, ts: 0 };
  var players = {};          /* pid -> { name, conn, connected, a: {qi: {c, ms}}, joinedAt } */
  var peer = null, code = '', joinUrl = '', netNote = 'Starting...';
  var lastKey = '', allDoneAt = 0, revealBoard = null;

  /* ---------- scoring helpers ---------- */
  function pids() { return Object.keys(players); }
  function connectedCount() { return pids().filter(function (id) { return players[id].connected; }).length; }
  function answeredCount(i) { var n = 0; pids().forEach(function (id) { if (players[id].connected && players[id].a[i]) n++; }); return n; }
  function distFor(i) {
    var c = [0, 0, 0, 0];
    pids().forEach(function (id) { var a = players[id].a[i]; if (a && a.c >= 0 && a.c < 4) c[a.c]++; });
    return c;
  }
  function calcBoard(upTo) {
    var rows = pids().map(function (id) {
      var p = players[id], t = 0, g = 0, ms = 0;
      for (var i = 0; i <= upTo; i++) {
        var a = p.a[i], v = pts(i, a);
        t += v; if (i === upTo) g = v; if (v > 0) ms += a.ms;
      }
      return { id: id, n: p.name, t: t, g: g, ms: ms };
    });
    rows.sort(function (a, b) { return (b.t - a.t) || (a.ms - b.ms) || a.n.localeCompare(b.n); });
    var ranks = {};
    rows.forEach(function (r, i) { ranks[r.id] = { rank: i + 1, t: r.t, g: r.g }; });
    return { rows: rows, ranks: ranks, n: rows.length };
  }

  /* ---------- networking ---------- */
  function newCode() {
    var s = '';
    for (var i = 0; i < 5; i++) s += CODE_CHARS.charAt(Math.floor(Math.random() * CODE_CHARS.length));
    return s;
  }
  function setStatus(msg) {
    var s = $('#status');
    s.hidden = !msg; s.textContent = msg || '';
  }
  function startPeer(forceNew) {
    if (peer) { try { peer.destroy(); } catch (e) { /* ignore */ } peer = null; }
    code = (!forceNew && store('cq-host-code')) || newCode();
    store('cq-host-code', code);
    joinUrl = new URL('play.html#' + code, location.href).href;
    netNote = 'Connecting to the matchmaking server...';
    lastKey = ''; render();
    try {
      peer = new window.Peer(PREFIX + code);
    } catch (e) { setStatus('Could not start networking: ' + e.message); return; }
    peer.on('open', function () { netNote = ''; setStatus(''); lastKey = ''; render(); });
    peer.on('connection', setupConn);
    peer.on('disconnected', function () { setStatus('Lost the matchmaking server. Reconnecting...'); try { peer.reconnect(); } catch (e) { /* ignore */ } });
    peer.on('error', function (e) {
      if (e.type === 'unavailable-id') { setTimeout(function () { startPeer(true); }, 400); return; }
      if (e.type === 'network' || e.type === 'server-error' || e.type === 'socket-error') setStatus('Network problem (' + e.type + '). Check the laptop is online.');
      else console.warn('peer error', e);
    });
  }
  function setupConn(conn) {
    conn.on('data', function (m) { onMsg(conn, m); });
    conn.on('close', function () {
      pids().forEach(function (id) { if (players[id].conn === conn) { players[id].connected = false; } });
      dyn();
    });
    conn.on('error', function () { /* the close handler covers it */ });
  }
  function send(p, msg) { try { if (p.conn && p.conn.open) p.conn.send(msg); } catch (e) { /* ignore */ } }

  function onMsg(conn, m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'join') {
      var pid = String(m.pid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
      if (!pid) return;
      var name = String(m.name || '').replace(/\s+/g, ' ').trim().slice(0, 24) || 'Player';
      var p = players[pid];
      if (!p) { p = players[pid] = { name: name, a: {}, joinedAt: Date.now() }; }
      else if (m.name) { p.name = name; }
      p.conn = conn; p.connected = true;
      sendView(p); dyn();
      return;
    }
    var q = null;
    pids().forEach(function (id) { if (players[id].conn === conn) q = players[id]; });
    if (!q) return;
    if (m.t === 'ans') {
      var i = m.qi, c = m.c;
      if (state.phase !== 'question' || i !== state.qi || q.a[i]) return;
      if (typeof c !== 'number' || c < 0 || c > 3) return;
      var hostMs = Date.now() - state.ts;
      if (hostMs > lim(i) * 1000 + 1500) return;
      var ms = Math.max(0, Math.min(Number(m.ms) || 0, hostMs));
      q.a[i] = { c: c, ms: Math.round(ms) };
      send(q, { t: 'ack', qi: i, c: c });
      dyn();
    }
  }

  /* ---------- what each phone sees ---------- */
  function viewFor(id) {
    var p = players[id], i = state.qi, rd = ROUNDS[Q[i].r];
    var base = { t: 'view', phase: state.phase, qi: i, total: Q.length, name: p.name };
    if (state.phase === 'lobby') return base;
    if (state.phase === 'intro') { base.roundTitle = rd.t; base.roundNo = Q[i].r + 1; return base; }
    if (state.phase === 'question') {
      var left = Math.max(0, lim(i) * 1000 - (Date.now() - state.ts));
      base.stem = Q[i].q; base.opts = Q[i].o; base.leftMs = left; base.limitMs = lim(i) * 1000;
      base.golden = (i % 10 === 9); base.picked = p.a[i] ? p.a[i].c : null;
      return base;
    }
    var b = revealBoard || calcBoard(i), rk = b.ranks[id] || { rank: b.n, t: 0, g: 0 };
    base.rank = rk.rank; base.score = rk.t; base.n = b.n;
    if (state.phase === 'reveal') {
      base.stem = Q[i].q; base.opts = Q[i].o; base.correct = Q[i].a;
      base.picked = p.a[i] ? p.a[i].c : null; base.gain = rk.g; base.expl = Q[i].e; base.cur = Q[i].c;
      base.golden = (i % 10 === 9);
      return base;
    }
    base.top = b.rows.slice(0, 5).map(function (r) { return { n: r.n, t: r.t }; });
    base.joke = rd.j;
    return base;
  }
  function sendView(p) {
    var id = pids().filter(function (k) { return players[k] === p; })[0];
    send(p, viewFor(id));
  }
  function broadcast() { pids().forEach(function (id) { if (players[id].connected) send(players[id], viewFor(id)); }); }

  /* ---------- flow ---------- */
  function setPhase(patch) {
    Object.assign(state, patch);
    if (state.phase === 'reveal' || state.phase === 'board' || state.phase === 'final') revealBoard = calcBoard(state.qi);
    allDoneAt = 0;
    broadcast(); render();
  }
  function nextPatch() {
    var p = state.phase, i = state.qi;
    if (p === 'lobby') return { phase: 'intro', qi: 0 };
    if (p === 'intro') return { phase: 'question', qi: i, ts: Date.now() };
    if (p === 'question') return { phase: 'reveal' };
    if (p === 'reveal') return (i % 10 === 9) ? { phase: 'board' } : { phase: 'question', qi: i + 1, ts: Date.now() };
    if (p === 'board') return (i >= Q.length - 1) ? { phase: 'final' } : { phase: 'intro', qi: i + 1 };
    return null;
  }
  function nextLabel() {
    var p = state.phase, i = state.qi;
    if (p === 'lobby') return 'Start quiz';
    if (p === 'intro') return 'Start round';
    if (p === 'question') return 'Reveal answer';
    if (p === 'reveal') return (i % 10 === 9) ? 'Show leaderboard' : 'Next question';
    if (p === 'board') return (i >= Q.length - 1) ? 'Final results' : 'Next round';
    return 'Finished';
  }
  function advance() { var p = nextPatch(); if (p) setPhase(p); }
  function resetGame() {
    pids().forEach(function (id) { var c = players[id].conn; try { if (c) c.close(); } catch (e) { /* ignore */ } });
    players = {}; revealBoard = null;
    state = { phase: 'lobby', qi: 0, ts: 0 };
    lastKey = ''; render();
  }

  /* ---------- views ---------- */
  function bauble() {
    var NS = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    var c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', '12'); c.setAttribute('cy', '14'); c.setAttribute('r', '8'); c.setAttribute('fill', '#e2465c');
    var t = document.createElementNS(NS, 'rect');
    t.setAttribute('x', '9.5'); t.setAttribute('y', '2'); t.setAttribute('width', '5'); t.setAttribute('height', '4'); t.setAttribute('rx', '1'); t.setAttribute('fill', '#f4be4f');
    var b = document.createElementNS(NS, 'path');
    b.setAttribute('d', 'M5 14h14'); b.setAttribute('stroke', '#f4be4f'); b.setAttribute('stroke-width', '1.6'); b.setAttribute('fill', 'none');
    s.appendChild(c); s.appendChild(t); s.appendChild(b);
    return s;
  }
  function topbar(showQ) {
    var t = h('div', 'top');
    var b = h('span', 'brand'); b.appendChild(bauble()); b.appendChild(document.createTextNode('Sheffield and Barnsley GP training'));
    t.appendChild(b);
    var r = h('span');
    if (showQ) {
      var rd = ROUNDS[Q[state.qi].r];
      r.appendChild(h('span', 'chip', 'Round ' + (Q[state.qi].r + 1) + ': ' + rd.s));
      r.appendChild(document.createTextNode(' '));
      r.appendChild(h('span', 'chip', 'Question ' + (state.qi + 1) + ' of ' + Q.length));
    } else {
      r.appendChild(h('span', 'chip', 'Christmas Cracker 2026'));
    }
    t.appendChild(r);
    return t;
  }
  function qrSvg(text) {
    if (!window.qrcode) return null;
    try {
      var qr = window.qrcode(0, 'M'); qr.addData(text); qr.make();
      var n = qr.getModuleCount(), s = n + 8, NS = 'http://www.w3.org/2000/svg';
      var svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 ' + s + ' ' + s);
      svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'QR code to join the quiz');
      var bg = document.createElementNS(NS, 'rect');
      bg.setAttribute('width', s); bg.setAttribute('height', s); bg.setAttribute('fill', '#ecf4f1');
      svg.appendChild(bg);
      var d = '';
      for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (qr.isDark(r, c)) d += 'M' + (c + 4) + ' ' + (r + 4) + 'h1v1h-1z';
      var p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d); p.setAttribute('fill', '#0c2420');
      svg.appendChild(p);
      return svg;
    } catch (e) { return null; }
  }
  function viewLobby() {
    var st = h('div', 'stage');
    st.appendChild(topbar(false));
    var m = h('div', 'lobby');
    var l = h('div', 'lcol');
    l.appendChild(h('p', 'eyebrow', 'GP trainees: CKD, diabetes, lipids, BP and heart failure'));
    l.appendChild(h('h1', 'hero', 'Christmas Cracker Quiz'));
    l.appendChild(h('p', 'lede', '50 questions in 5 rounds. The faster you answer, the more you score.'));
    var ol = h('ol', 'howto');
    ['Scan the code or open the link on your phone', 'Enter a name for the leaderboard', 'Answer on your phone as each question appears'].forEach(function (t) { ol.appendChild(h('li', null, t)); });
    l.appendChild(ol);
    m.appendChild(l);
    var r = h('div', 'rcol');
    var card = h('div', 'qrcard');
    var svg = netNote ? null : qrSvg(joinUrl);
    if (svg) card.appendChild(svg); else card.appendChild(h('div', 'hint', netNote || 'QR code unavailable. Use the link below.'));
    card.appendChild(h('div', 'code', code));
    card.appendChild(h('div', 'url', joinUrl));
    r.appendChild(card);
    var pc = h('div', 'pcount'); pc.id = 'pcount';
    r.appendChild(pc);
    var chips = h('div', 'players'); chips.id = 'chips';
    r.appendChild(chips);
    m.appendChild(r);
    st.appendChild(m);
    st.appendChild(h('p', 'fine', 'Educational quiz. Content reflects UK NICE guidance checked in November 2026, including the February 2026 update to NG28. Check current NICE and BNF guidance before applying anything to patient care.'));
    return st;
  }
  function updChips() {
    var c = $('#chips'), pc = $('#pcount');
    if (!c) return;
    var ids = pids();
    pc.textContent = ids.length + (ids.length === 1 ? ' player in' : ' players in');
    clear(c);
    ids.sort(function (a, b) { return players[a].joinedAt - players[b].joinedAt; });
    ids.forEach(function (id) {
      var chip = h('span', 'pchip');
      chip.appendChild(document.createTextNode(players[id].name));
      var x = h('button', null, '×'); x.type = 'button'; x.setAttribute('aria-label', 'Remove ' + players[id].name);
      x.addEventListener('click', function () {
        var cn = players[id].conn; delete players[id];
        try { if (cn) cn.close(); } catch (e) { /* ignore */ }
        dyn();
      });
      chip.appendChild(x); c.appendChild(chip);
    });
  }
  function viewIntro() {
    var rd = ROUNDS[Q[state.qi].r];
    var st = h('div', 'stage');
    st.appendChild(topbar(false));
    var b = h('div', 'intro');
    b.appendChild(h('p', 'eyebrow', 'Round ' + (Q[state.qi].r + 1) + ' of ' + ROUNDS.length));
    b.appendChild(h('div', 'roundnum', String(Q[state.qi].r + 1)));
    b.appendChild(h('h1', 'hero', rd.t));
    b.appendChild(h('p', 'lede', rd.s));
    var rules = h('div', 'rules');
    ['10 questions', LIMIT + ' seconds each', 'Faster answers score more', 'Last question is a Golden Bauble: double points'].forEach(function (t, i) {
      rules.appendChild(h('span', i === 3 ? 'chip gold' : 'chip', t));
    });
    b.appendChild(rules);
    st.appendChild(b);
    return st;
  }
  function viewQ(rev) {
    var i = state.qi, q = Q[i];
    var st = h('div', 'stage');
    st.appendChild(topbar(true));
    if (!rev) {
      var tm = h('div', 'tmrow'), tr = h('div', 'timer'), f = h('i'); f.id = 'tfill';
      tr.appendChild(f);
      var tn = h('div', 'tnum'); tn.id = 'tnum';
      tm.appendChild(tr); tm.appendChild(tn); st.appendChild(tm);
    }
    st.appendChild(h('h2', 'stem', q.q));
    var grid = h('div', 'opts');
    q.o.forEach(function (t, k) {
      var o = h('div', 'opt'); o.setAttribute('data-k', k);
      o.appendChild(h('span', 'badge', LET[k]));
      o.appendChild(h('span', 'otext', t));
      if (rev) {
        var pc = h('span', 'opct'); pc.id = 'pc' + k; o.appendChild(pc);
        var fl = h('i', 'fill'); fl.id = 'fl' + k; o.appendChild(fl);
        o.classList.add(k === q.a ? 'ok' : 'no');
      }
      grid.appendChild(o);
    });
    st.appendChild(grid);
    if (!rev) {
      var s = h('div', 'statusline');
      var a = h('span'); a.id = 'ans'; s.appendChild(a);
      if (i % 10 === 9) s.appendChild(h('span', 'chip gold', 'Golden Bauble: double points'));
      st.appendChild(s);
    } else {
      var ex = h('div', 'explain');
      ex.appendChild(h('span', 'tag', 'Curriculum link: ' + q.c));
      ex.appendChild(h('span', null, q.e));
      st.appendChild(ex);
    }
    return st;
  }
  function rowsView(list, max, offset) {
    var wrap = h('div', 'rows');
    list.forEach(function (r, i) {
      var row = h('div', 'row');
      var bar = h('span', 'bar'); bar.style.width = Math.max(4, Math.round(100 * r.t / Math.max(1, max))) + '%';
      row.appendChild(bar);
      row.appendChild(h('span', 'rk', String(i + 1 + offset)));
      row.appendChild(h('span', 'nm', r.n));
      row.appendChild(h('span', 'sc', fmt(r.t)));
      row.appendChild(h('span', 'gn', r.g > 0 ? '+' + fmt(r.g) : ''));
      wrap.appendChild(row);
    });
    return wrap;
  }
  function viewBoard(final) {
    var b = revealBoard || calcBoard(state.qi);
    var st = h('div', 'stage');
    st.appendChild(topbar(false));
    var w = h('div', 'bd');
    if (final) {
      w.appendChild(h('p', 'eyebrow', 'Final results'));
      w.appendChild(h('h2', null, 'Merry Christmas from Sheffield and Barnsley'));
      var top = b.rows.slice(0, 3);
      if (top.length) {
        var pod = h('div', 'podium');
        [1, 0, 2].forEach(function (ix) {
          var r = top[ix];
          var p = h('div', 'pod p' + (ix + 1));
          if (r) {
            p.appendChild(h('span', 'pl', String(ix + 1)));
            p.appendChild(h('span', 'nm', r.n));
            p.appendChild(h('span', 'sc', fmt(r.t) + ' pts'));
          }
          pod.appendChild(p);
        });
        w.appendChild(pod);
      }
      w.appendChild(rowsView(b.rows.slice(3, 10), b.rows[0] ? b.rows[0].t : 1, 3));
    } else {
      w.appendChild(h('p', 'eyebrow', 'After round ' + (Q[state.qi].r + 1) + ' of ' + ROUNDS.length));
      w.appendChild(h('h2', null, 'Leaderboard'));
      w.appendChild(rowsView(b.rows.slice(0, 10), b.rows[0] ? b.rows[0].t : 1, 0));
      w.appendChild(h('p', 'joke', ROUNDS[Q[state.qi].r].j));
    }
    if (!b.rows.length) w.appendChild(h('p', 'lede', 'No scores yet.'));
    st.appendChild(w);
    return st;
  }
  function updReveal() {
    var d = distFor(state.qi), sum = d.reduce(function (a, b) { return a + b; }, 0);
    for (var k = 0; k < 4; k++) {
      var pc = $('#pc' + k), fl = $('#fl' + k);
      if (pc) pc.textContent = sum ? Math.round(100 * d[k] / sum) + '%' : '';
      if (fl) fl.style.width = sum ? Math.round(100 * d[k] / sum) + '%' : '0';
    }
  }
  function dyn() {
    if (state.phase === 'lobby') updChips();
    if (state.phase === 'reveal') updReveal();
    if (state.phase === 'question') {
      var a = $('#ans');
      if (a) a.textContent = answeredCount(state.qi) + ' of ' + connectedCount() + ' answered';
    }
  }
  function render() {
    var p = state.phase, key = p + '|' + state.qi + '|' + (p === 'lobby' ? code + '|' + netNote : '');
    if (key !== lastKey) {
      lastKey = key;
      var v = p === 'lobby' ? viewLobby() : p === 'intro' ? viewIntro() : p === 'question' ? viewQ(false) : p === 'reveal' ? viewQ(true) : viewBoard(p === 'final');
      clear(app); app.appendChild(v);
    }
    dyn();
    var nb = $('#btnNext');
    nb.textContent = nextLabel();
    nb.disabled = p === 'final' || (p === 'lobby' && !!netNote);
  }
  function tick() {
    if (state.phase !== 'question') return;
    var l = lim(state.qi), el = (Date.now() - state.ts) / 1000, left = Math.max(0, l - el);
    var f = $('#tfill'), tn = $('#tnum');
    if (f) f.style.width = (100 * left / l) + '%';
    if (tn) tn.textContent = Math.ceil(left);
    var total = connectedCount(), n = answeredCount(state.qi);
    if (total > 0 && n >= total && el > 1.5) {
      if (!allDoneAt) allDoneAt = Date.now();
      if (Date.now() - allDoneAt > 1500) advance();
    } else { allDoneAt = 0; }
    if (el >= l + 1.5) advance();
  }

  /* ---------- wiring ---------- */
  $('#btnNext').addEventListener('click', advance);
  $('#btnNewCode').addEventListener('click', function () { if (state.phase === 'lobby') startPeer(true); });
  var resetTimer = null;
  $('#btnReset').addEventListener('click', function () {
    var b = $('#btnReset');
    if (b.getAttribute('data-arm') === '1') {
      b.removeAttribute('data-arm'); b.textContent = 'Reset game'; clearTimeout(resetTimer); resetGame();
    } else {
      b.setAttribute('data-arm', '1'); b.textContent = 'Really reset? Click again';
      resetTimer = setTimeout(function () { b.removeAttribute('data-arm'); b.textContent = 'Reset game'; }, 4000);
    }
  });
  document.addEventListener('keydown', function (e) {
    var tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SUMMARY' || tag === 'BUTTON') return;
    if (e.key === ' ' || e.key === 'ArrowRight') { e.preventDefault(); if (!$('#btnNext').disabled) advance(); }
  });
  setInterval(tick, 250);
  render();
  if (!window.Peer) setStatus('Could not load the networking library (PeerJS). Check the laptop is online.');
  else startPeer(false);
})();
