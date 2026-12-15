/* Christmas Cracker Quiz: delegate phone. Connects to the host page through public MQTT relays (see transport.js).
   This file never sees the answers: the host sends the correct option only at the reveal. */
(function () {
  'use strict';
  var LET = ['A', 'B', 'C', 'D'];
  var PREFIX = 'gpxmas-';
  var app = document.getElementById('app');

  function h(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function fmt(n) { return Number(n || 0).toLocaleString('en-GB'); }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } return null; }
  function setStatus(msg) { var s = document.getElementById('status'); s.hidden = !msg; s.textContent = msg || ''; }
  function mount(node) { clear(app); app.appendChild(node); }

  var code = (location.hash || '').replace('#', '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  var pid = store('cq-pid');
  if (!pid) { pid = 'p' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); store('cq-pid', pid); }
  var name = store('cq-name') || '';
  var peer = null, conn = null, connected = false, view = null, t0 = 0, pickedLocal = null, retryTimer = null, timerId = null, lastKey = '';

  /* ---------- views ---------- */
  function wrap() { return h('div', 'phone'); }
  function msg(title, text, isErr) {
    var v = wrap();
    v.appendChild(h('h1', 'hero', title));
    v.appendChild(h('p', isErr ? 'err' : 'note', text));
    return v;
  }
  function codeForm() {
    var v = wrap();
    v.appendChild(h('p', 'eyebrow', 'Sheffield and Barnsley GP training'));
    v.appendChild(h('h1', 'hero', 'Christmas Cracker Quiz'));
    v.appendChild(h('p', 'note', 'Enter the join code shown on the big screen.'));
    var f = h('form', 'pl-name');
    var lab = h('label', 'note', 'Join code'); lab.setAttribute('for', 'cd');
    var inp = h('input'); inp.type = 'text'; inp.id = 'cd'; inp.maxLength = 8; inp.autocomplete = 'off'; inp.setAttribute('autocapitalize', 'characters'); inp.required = true;
    var b = h('button', 'btn', 'Continue'); b.type = 'submit';
    f.appendChild(lab); f.appendChild(inp); f.appendChild(b);
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var c = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (c) { location.hash = c; location.reload(); }
    });
    v.appendChild(f);
    return v;
  }
  function nameForm() {
    var v = wrap();
    v.appendChild(h('p', 'eyebrow', 'Sheffield and Barnsley GP training'));
    v.appendChild(h('h1', 'hero', 'Christmas Cracker Quiz'));
    v.appendChild(h('p', 'note', 'Pick a name for the leaderboard.'));
    var f = h('form', 'pl-name');
    var lab = h('label', 'note', 'Your name'); lab.setAttribute('for', 'nm');
    var inp = h('input'); inp.type = 'text'; inp.id = 'nm'; inp.maxLength = 24; inp.autocomplete = 'nickname'; inp.required = true; inp.value = name;
    var b = h('button', 'btn', 'Join the quiz'); b.type = 'submit';
    f.appendChild(lab); f.appendChild(inp); f.appendChild(b);
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var n = inp.value.replace(/\s+/g, ' ').trim().slice(0, 24);
      if (!n) return;
      name = n; store('cq-name', n);
      sendJoin();
    });
    v.appendChild(f);
    return v;
  }
  function viewWait() {
    var v = wrap();
    v.appendChild(h('p', 'eyebrow', 'You are in'));
    v.appendChild(h('h1', 'hero', view.name));
    v.appendChild(h('p', 'note', view.phase === 'intro' ? 'Round ' + view.roundNo + ' is about to start: ' + view.roundTitle : 'Waiting for the host to start. Keep this page open.'));
    return v;
  }
  function viewQuestion() {
    var v = wrap();
    var hd = h('div', 'top');
    hd.appendChild(h('span', 'chip', 'Question ' + (view.qi + 1) + ' of ' + view.total));
    if (view.golden) hd.appendChild(h('span', 'chip gold', 'Double points'));
    v.appendChild(hd);
    var tm = h('div', 'tmrow'), tr = h('div', 'timer'), f = h('i'); f.id = 'pfill';
    tr.appendChild(f); tm.appendChild(tr); v.appendChild(tm);
    v.appendChild(h('h2', 'stem', view.stem));
    var up = remainingMs() <= 0, mine = pickedLocal != null ? pickedLocal : view.picked;
    var box = h('div', 'answers');
    view.opts.forEach(function (t, k) {
      var b = h('button', 'ans'); b.type = 'button'; b.setAttribute('data-k', k);
      b.appendChild(h('span', 'badge', LET[k]));
      b.appendChild(h('span', 'otext', t));
      if (mine != null) { b.disabled = true; if (mine === k) b.classList.add('pick'); }
      else if (up) { b.disabled = true; b.classList.add('no'); }
      else b.addEventListener('click', function () { answer(k); });
      box.appendChild(b);
    });
    v.appendChild(box);
    v.appendChild(h('p', 'note', mine != null ? 'Answer locked in. Waiting for the reveal.' : up ? 'Time is up for this question.' : 'Tap an answer. Faster is worth more.'));
    return v;
  }
  function viewReveal() {
    var v = wrap();
    var picked = view.picked, ok = picked === view.correct;
    var res = h('div', 'result ' + (ok ? 'good' : 'bad'));
    res.appendChild(h('div', 'big', ok ? 'Correct!' : picked != null ? 'Not this time' : 'No answer'));
    res.appendChild(h('div', 'sub', ok ? '+' + fmt(view.gain) + ' points' + (view.golden ? ' (double)' : '') : 'The answer was ' + LET[view.correct] + ': ' + view.opts[view.correct]));
    res.appendChild(h('div', 'rank', '#' + view.rank + ' of ' + view.n + '  ·  ' + fmt(view.score) + ' pts'));
    v.appendChild(res);
    var ex = h('div', 'explain');
    ex.appendChild(h('span', 'tag', 'Curriculum link: ' + view.cur));
    ex.appendChild(h('span', null, view.expl));
    v.appendChild(ex);
    return v;
  }
  function viewBoard() {
    var final = view.phase === 'final';
    var v = wrap();
    v.appendChild(h('p', 'eyebrow', final ? 'Final results' : 'Leaderboard'));
    v.appendChild(h('h1', 'hero', final ? 'Merry Christmas!' : 'How you are doing'));
    var res = h('div', 'result good');
    res.appendChild(h('div', 'big', '#' + view.rank + ' of ' + view.n));
    res.appendChild(h('div', 'sub', fmt(view.score) + ' points'));
    v.appendChild(res);
    var wrapRows = h('div', 'rows');
    var max = view.top && view.top[0] ? Math.max(1, view.top[0].t) : 1;
    (view.top || []).forEach(function (r, i) {
      var row = h('div', 'row');
      var bar = h('span', 'bar'); bar.style.width = Math.max(4, Math.round(100 * r.t / max)) + '%';
      row.appendChild(bar);
      row.appendChild(h('span', 'rk', String(i + 1)));
      row.appendChild(h('span', 'nm', r.n));
      row.appendChild(h('span', 'sc', fmt(r.t)));
      wrapRows.appendChild(row);
    });
    v.appendChild(wrapRows);
    if (!final && view.joke) v.appendChild(h('p', 'joke', view.joke));
    return v;
  }

  /* ---------- logic ---------- */
  function remainingMs() { return view && view.limitMs ? view.leftMs - (performance.now() - t0) : 0; }
  function answer(k) {
    if (!view || view.phase !== 'question' || pickedLocal != null || view.picked != null || remainingMs() <= -400) return;
    var ms = Math.round(performance.now() - t0 + (view.limitMs - view.leftMs));
    pickedLocal = k;
    try { if (conn && conn.open) conn.send({ t: 'ans', qi: view.qi, c: k, ms: ms }); } catch (e) { /* the host will show it as unanswered */ }
    lastKey = ''; render();
  }
  function sendJoin() { try { if (conn && conn.open) conn.send({ t: 'join', pid: pid, name: name }); } catch (e) { /* retry on reconnect */ } }
  function onData(m) {
    if (!m || m.t === 'ack') return;
    if (m.t !== 'view') return;
    var newQ = !view || view.phase !== 'question' || m.phase !== 'question' || view.qi !== m.qi;
    view = m;
    if (m.phase === 'question') {
      if (newQ) { pickedLocal = null; }
      t0 = performance.now();
    } else { pickedLocal = null; }
    lastKey = ''; render();
  }
  function render() {
    var key, node;
    if (!code) { key = 'code'; if (key === lastKey) return; node = codeForm(); }
    else if (!connected) { key = 'conn'; if (key === lastKey) return; node = msg('Connecting', 'Looking for the quiz. Make sure you are online and the code is ' + code + '.'); }
    else if (!view) { key = 'name'; if (key === lastKey) return; node = name ? msg('Joining', 'Joining as ' + name + '...') : nameForm(); }
    else {
      var up = view.phase === 'question' && remainingMs() <= 0 ? 1 : 0;
      key = view.phase + '|' + view.qi + '|' + (pickedLocal != null ? pickedLocal : view.picked) + '|' + up + '|' + (view.rank || '') + '|' + (view.score || '');
      if (key === lastKey) return;
      node = view.phase === 'question' ? viewQuestion() : view.phase === 'reveal' ? viewReveal() : (view.phase === 'board' || view.phase === 'final') ? viewBoard() : viewWait();
    }
    lastKey = key; mount(node);
  }
  function tickTimer() {
    if (!view || view.phase !== 'question') return;
    var f = document.getElementById('pfill');
    var left = view.leftMs - (performance.now() - t0);
    if (f) f.style.width = Math.max(0, 100 * left / view.limitMs) + '%';
    if (left <= 0 && pickedLocal == null && view.picked == null && lastKey.split('|')[3] !== '1') { lastKey = ''; render(); }
  }

  /* ---------- networking ---------- */
  function connectHost() {
    if (!peer || peer.destroyed || !code) return;
    if (conn) { try { conn.close(); } catch (e) { /* ignore */ } }
    conn = peer.connect(PREFIX + code, { reliable: true });
    conn.on('open', function () {
      connected = true; setStatus('');
      if (name) sendJoin();
      lastKey = ''; render();
    });
    conn.on('data', onData);
    conn.on('close', lost);
    conn.on('error', lost);
  }
  function lost() {
    connected = false; setStatus('Reconnecting to the quiz...');
    lastKey = ''; render();
    clearTimeout(retryTimer);
    retryTimer = setTimeout(function () { if (peer && !peer.destroyed && !peer.disconnected) connectHost(); else if (peer) { try { peer.reconnect(); } catch (e) { /* ignore */ } retryTimer = setTimeout(connectHost, 1500); } }, 2000);
  }
  function start() {
    if (!code) { render(); return; }
    render();
    if (!window.Peer) { setStatus('Could not load the networking library. Check you are online.'); return; }
    peer = new window.Peer();
    peer.on('open', connectHost);
    peer.on('disconnected', function () { try { peer.reconnect(); } catch (e) { /* ignore */ } });
    peer.on('error', function (e) {
      if (e.type === 'peer-unavailable') { setStatus('Quiz ' + code + ' not found. Check the code, or ask the host to start the quiz page.'); clearTimeout(retryTimer); retryTimer = setTimeout(connectHost, 3000); }
      else if (e.type === 'network' || e.type === 'server-error' || e.type === 'socket-error') setStatus('Network problem. Check your connection.');
      else console.warn('peer error', e);
    });
  }
  window.addEventListener('hashchange', function () { location.reload(); });
  setInterval(tickTimer, 250);
  start();
})();
