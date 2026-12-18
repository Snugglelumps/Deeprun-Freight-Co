/* Casting Call: a live, Jackbox-style game for picking who plays each role.
 * The host (dispatch login) steps everyone through the event. Players join from
 * their own screens with the room code, a name and a picture.
 *
 * Data:
 *   room                      current room code (host only)
 *   vote/step                 index into STEPS: the screen everyone is on
 *   vote/now { kind, role }   the same step spelled out, for the database rules
 *   vote/players/<uid>        { room, name, pic }
 *   vote/writes/<role>/<uid>  the name a player wrote in
 *   vote/votes/<role>/<uid>   the name a player voted for
 *   vote/doodles/<id>         { u, c, p }: one pen stroke on the stage background
 * database.rules.json lets a player in only while their room matches the code.
 */
(function () {
  'use strict';
  const SDK = 'https://www.gstatic.com/firebasejs/12.6.0/';
  const cfg = window.DFC_CONFIG;
  const $ = (id) => document.getElementById(id);

  // Casting order. Each role's picture is assets/lotr/<id>.jpg, cropped to 5:7.
  const ROLES = [
    { id: 'gandalf', name: 'Gandalf' },
    { id: 'frodo', name: 'Frodo' },
    { id: 'sam', name: 'Sam' },
    { id: 'merry', name: 'Merry' },
    { id: 'pippin', name: 'Pippin' },
    { id: 'aragorn', name: 'Aragorn' },
    { id: 'legolas', name: 'Legolas' },
    { id: 'gimli', name: 'Gimli' },
    { id: 'boromir', name: 'Boromir' },
    { id: 'elrond', name: 'Elrond' },
    { id: 'galadriel', name: 'Galadriel' },
    { id: 'celeborn', name: 'Celeborn' },
    { id: 'arwen', name: 'Arwen' },
    { id: 'gollum', name: 'Gollum' },
    { id: 'bilbo', name: 'Bilbo' },
    { id: 'saruman', name: 'Saruman' },
    { id: 'sauron', name: 'Eye of Sauron' },
    { id: 'peter-jackson', name: 'Peter Jackson' },
    { id: 'farmer-maggot', name: 'Farmer Maggot' },
    { id: 'balrog', name: 'Balrog' },
    { id: 'gwaihir', name: 'Gwaihir' },
  ];
  const PICS = ['🧙', '🧝', '🧔', '🧑‍🌾', '🐉', '🦅', '💍', '🍄']; // pic is an index; the rules allow 0-7
  const COLORS = ['#f8dd9c', '#6fe6ff', '#ff9f86', '#69dc97', '#d9a0ff', '#ffd166', '#ff7aa8', '#9db5ff'];
  const HOST_PEN = '#ffffff';
  const MAX_NAME = 40; // also in database.rules.json
  const MAX_PLAYER = 16; // also in database.rules.json
  const INTRO_MS = 6000; // a character's reveal plays this long, then write-ins open on their own
  const VOTE_MS = 10000; // voting lasts this long, then the result shows on its own

  // The whole event, in order. The host moves through it with Back and Next.
  const STEPS = [{ kind: 'lobby' }];
  for (const r of ROLES) for (const kind of ['intro', 'write', 'vote', 'result']) STEPS.push({ kind, role: r.id });
  STEPS.push({ kind: 'unanimous' }, { kind: 'divisive' }, { kind: 'cast' });
  const LABEL = { lobby: 'Lobby', intro: 'Character', write: 'Write-in round', vote: 'Voting round', result: 'Result',
    unanimous: 'Most unanimous', divisive: 'Most divisive', cast: 'The cast' };

  let A, D, auth, db;
  let uid = null;
  let host = false;
  let room = ''; // the host's view of the room code
  const d = { step: 0, players: {}, writes: {}, votes: {} };
  let shown = -1; // the step on screen, so its entrance plays once
  let stop = []; // unsubscribers for the live listeners
  let pic = 0; // picture picked on the join screen
  let voteEnds = 0; // when this screen's voting countdown hits zero (each screen counts from when it saw the round open)

  /* ---------- helpers ---------- */
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'disabled') n[k] = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    n.append(...kids.flat().filter((x) => x != null && x !== false));
    return n;
  }
  function toast(msg, bad) {
    const t = el('div', { class: 'toast' + (bad ? ' bad' : '') }, msg);
    $('toasts').append(t);
    setTimeout(() => t.remove(), 4500);
  }
  async function save(promise) {
    try { await promise; } catch (e) {
      console.error(e);
      toast(/permission/i.test(e.message || '') ? 'Not saved: that round is closed.' : 'Not saved: ' + e.message, true);
    }
  }
  const clean = (s, max) => s.trim().replace(/\s+/g, ' ').slice(0, max);
  const roleNo = (role) => `Role ${ROLES.indexOf(role) + 1} of ${ROLES.length}`;
  const of = (node, role) => (d[node] && d[node][role.id]) || {};

  /** [[name, count]], most first. */
  function tally(byPlayer) {
    const n = {};
    for (const name of Object.values(byPlayer || {})) n[name] = (n[name] || 0) + 1;
    return Object.entries(n).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }
  /** The names written in for a role, A to Z, so the order gives nothing away. */
  const names = (role) => [...new Set(Object.values(of('writes', role)))].sort((a, b) => a.localeCompare(b));
  function winner(role) {
    const t = tally(of('votes', role));
    return t.filter(([, v]) => v === t[0][1]).map(([n]) => n).join(' or ');
  }
  /** Roles with at least two votes, with how much of the vote the leader got. */
  function standings() {
    return ROLES.map((role) => {
      const t = tally(of('votes', role));
      const total = t.reduce((s, [, v]) => s + v, 0);
      return { role, t, total, share: total ? t[0][1] / total : 0 };
    }).filter((x) => x.total >= 2);
  }

  /* ---------- actions ---------- */
  function goTo(n) {
    const s = STEPS[n];
    const changes = { 'vote/step': n, 'vote/now': { kind: s.kind, role: s.role || null } };
    if (s.kind === 'intro' || s.kind === 'lobby') changes['vote/doodles'] = null; // fresh canvas per character
    save(D.update(D.ref(db), changes));
  }
  /** Next step. Arriving at a character's intro also opens its write-ins after INTRO_MS,
   * unless the host has moved on by then. */
  function next() {
    const n = d.step + 1;
    goTo(n);
    if (STEPS[n].kind === 'intro') setTimeout(() => { if (d.step === n) goTo(n + 1); }, INTRO_MS);
  }
  function newRoom() {
    if (!confirm('Open a new room? Everyone has to join again, and all write-ins and votes are cleared.')) return;
    const letters = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so no accidental words
    const code = Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * letters.length)]).join('');
    save(D.update(D.ref(db), { room: code, vote: { step: 0, now: { kind: 'lobby' } } }));
  }
  /** Saves a write-in or a vote. A write-in that differs only in case reuses the existing spelling. */
  function answer(node, role, typed) {
    let name = clean(typed, MAX_NAME);
    if (!name) return;
    // Also lands in a joined choice like "Bob / Bobby" when it matches either part.
    const same = names(role).find((n) => n.split(' / ').some((part) => part.toLowerCase() === name.toLowerCase()));
    if (same) name = same;
    save(D.set(D.ref(db, `vote/${node}/${role.id}/${uid}`), name));
  }
  /** Every write-in and vote for any of the names in `from` on this role now reads `to`;
   *  with to = null they are deleted. */
  function rename(role, from, to) {
    const changes = {};
    for (const node of ['writes', 'votes']) {
      for (const [p, n] of Object.entries(of(node, role))) if (from.includes(n)) changes[`vote/${node}/${role.id}/${p}`] = to;
    }
    save(D.update(D.ref(db), changes));
  }
  /** Makes two write-ins one choice that shows both, like "Bob / Bobby". Past MAX_NAME it is cut short. */
  function join(role, a, b) {
    if (confirm(`Join "${a}" and "${b}" into one choice?`)) rename(role, [a, b], clean(`${a} / ${b}`, MAX_NAME));
    else render(); // put the menu back to "Join with..."
  }

  /** One song per character, going round the playlist; the lobby opens it and the wrap-up gets the finale. */
  function song(role, step) {
    if (role) return Sound.PLAYLIST[(ROLES.indexOf(role) + 1) % Sound.PLAYLIST.length];
    return step.kind === 'lobby' ? Sound.PLAYLIST[0] : 'heroic-age';
  }

  /* ---------- views ---------- */
  const portrait = (role, cls) => el('img', { class: cls, src: `assets/lotr/${role.id}.jpg`, alt: '' });
  /** Everyone in the room. With byPlayer, those who have answered are lit. */
  function crowd(byPlayer) {
    return el('ul', { class: 'faces' }, Object.entries(d.players || {}).map(([id, p]) =>
      el('li', { class: !byPlayer || byPlayer[id] != null ? 'in' : '', style: `--c:${COLORS[p.pic]}` },
        el('span', { class: 'pic' }, PICS[p.pic]), el('span', { class: 'who' }, p.name))));
  }
  /** The character's picture, with its name, a line of text and anything else beside it. */
  function head(role, line, ...more) {
    return el('div', { class: 'head' }, portrait(role, 'art'),
      el('div', null, el('p', { class: 'step' }, roleNo(role)), el('h2', null, role.name), el('p', { class: 'line' }, line), more));
  }
  function bars(t) {
    const total = t.reduce((s, [, v]) => s + v, 0);
    return el('ul', { class: 'choices' }, t.map(([name, n]) => el('li', null,
      el('div', { class: 'choice' }, el('i', { style: `width:${(100 * n) / total}%` }), el('span', { class: 'nm' }, name), el('span', { class: 'ct' }, String(n))))));
  }
  function award(title, x) {
    if (!x) return el('div', { class: 'award' }, el('h1', null, title), el('p', { class: 'line' }, 'Not enough votes to say.'));
    return el('div', { class: 'award' }, el('h1', null, title),
      head(x.role, `${x.t[0][1]} of ${x.total} picked ${x.t[0][0]}`, bars(x.t)));
  }
  function castList(role) {
    return el('ul', { class: 'cast' }, ROLES.map((r) => el('li', { class: r === role ? 'now' : '' }, portrait(r, 'thumb'),
      el('div', null, el('b', null, r.name), el('span', null, r === role ? 'Casting now' : winner(r) || '-')))));
  }

  const VIEWS = {
    lobby: () => el('div', { class: 'lobby' },
      el('h1', null, 'Casting Call'),
      el('p', { class: 'line' }, 'Who plays who in the Fellowship?'),
      host && el('p', { class: 'code' }, room ? ['Room code ', el('b', null, room)] : 'Press New room to open the doors.'),
      host && room && el('p', null, `Join at ${location.host}${location.pathname}`),
      crowd()),
    intro: (role) => el('div', { class: 'intro' }, portrait(role, 'art'),
      el('div', null, el('p', { class: 'step' }, roleNo(role)), el('h2', null, role.name),
        el('p', { class: 'line' }, 'Write-ins open in a moment.'))),
    write: (role) => el('div', { class: 'round' },
      head(role, host ? 'Players are writing in names on their screens.' : `Who should play ${role.name}? Write in a name below.`),
      crowd(of('writes', role))),
    vote: (role) => {
      const mine = of('votes', role)[uid];
      return el('div', { class: 'round' },
        head(role, !names(role).length ? 'Nobody wrote in a name, so there is nothing to vote on.'
          : host ? 'Players are voting on their screens.'
            : mine ? `You voted ${mine}. Tap another to change it.` : `Vote: who plays ${role.name}?`,
          el('p', { class: 'countdown' }),
          el('ul', { class: 'choices' }, names(role).map((n) => el('li', { class: n === mine ? 'mine' : '' },
            el('button', { class: 'choice', disabled: host, onclick: () => answer('votes', role, n) }, el('span', { class: 'nm' }, n)))))),
        crowd(of('votes', role)));
    },
    result: (role) => el('div', { class: 'round' },
      head(role, winner(role) ? `Cast: ${winner(role)}` : 'No votes.', bars(tally(of('votes', role))))),
    unanimous: () => award('Most unanimous', standings().sort((a, b) => b.share - a.share || b.total - a.total)[0]),
    divisive: () => award('Most divisive', standings().sort((a, b) => a.share - b.share || b.t.length - a.t.length)[0]),
    cast: () => el('div', { class: 'award' }, el('h1', null, 'The cast'), castList()),
  };

  function render() {
    const step = STEPS[d.step] || STEPS[0];
    const role = ROLES.find((r) => r.id === step.role);
    const view = VIEWS[step.kind](role);
    view.classList.add('view');
    if (d.step !== shown) {
      shown = d.step;
      view.classList.add('enter');
      $('wipe').classList.remove('go');
      void $('wipe').offsetWidth; // restart the animation
      $('wipe').classList.add('go');
      Sound.play(song(role, step));
      if (step.kind === 'vote') {
        voteEnds = Date.now() + VOTE_MS;
        const s = d.step;
        if (host) setTimeout(() => { if (d.step === s) goTo(s + 1); }, VOTE_MS);
      }
    }
    $('stage-body').replaceChildren(view);
    tick();

    const mine = role && of('writes', role)[uid];
    $('write-in').hidden = host || step.kind !== 'write';
    $('write-in-mine').textContent = mine ? `You wrote in ${mine}. Send another name to change it.` : '';
    $('cast-wrap').hidden = step.kind === 'lobby' || step.kind === 'cast';
    $('cast-wrap').replaceChildren(el('h2', null, 'The cast so far'), castList(role));
    const me = d.players[uid];
    $('me').replaceChildren(...(me && !host ? [PICS[me.pic], ' ', me.name] : []));
    if (host) renderHost(step, role);
  }

  /** Shows the seconds left in the voting round. */
  function tick() {
    const c = document.querySelector('.countdown');
    if (!c) return;
    const left = Math.max(0, Math.ceil((voteEnds - Date.now()) / 1000));
    c.textContent = String(left);
    c.classList.toggle('low', left <= 3);
  }
  setInterval(tick, 200);

  function renderHost(step, role) {
    $('host-step').textContent = `${d.step + 1}/${STEPS.length} · ${role ? role.name + ' · ' : ''}${LABEL[step.kind]}`;
    $('host-back').disabled = d.step <= 0;
    $('host-next').disabled = d.step >= STEPS.length - 1;
    const tools = role && ['write', 'vote', 'result'].includes(step.kind);
    $('host-names').replaceChildren(...(!tools ? [] : names(role).map((n) => {
      const count = (node) => Object.values(of(node, role)).filter((x) => x === n).length;
      const others = names(role).filter((x) => x !== n);
      return el('li', null,
        el('span', { class: 'nm' }, n),
        el('span', { class: 'ct' }, `${count('writes')} wrote, ${count('votes')} voted`),
        others.length > 0 && el('select', { 'aria-label': `Join ${n} with`, onchange: (e) => join(role, n, e.target.value) },
          el('option', { value: '' }, 'Join with...'), others.map((o) => el('option', { value: o }, o))),
        el('button', { class: 'btn icon danger', 'aria-label': `Delete ${n}`,
          onclick: () => confirm(`Delete "${n}" and its votes?`) && rename(role, [n], null) }, '×'));
    })));
  }

  /* ---------- joining ---------- */
  function show(screen) {
    $('join').hidden = screen !== 'join';
    $('game').hidden = screen !== 'game';
    $('host').hidden = !host;
    $('btn-leave').hidden = host || screen !== 'game';
    $('btn-host').textContent = host ? 'Log out' : 'Host';
  }
  function unlisten() {
    stop.forEach((f) => f());
    stop = [];
  }
  function listen() {
    unlisten();
    const lost = (e) => { // the read was refused: the room code changed, or this player never joined
      console.error(e);
      unlisten();
      $('join-err').textContent = saved || host ? 'That room has closed. Join with the new code.' : '';
      show('join');
    };
    stop = ['step', 'players', 'writes', 'votes'].map((k) => D.onValue(D.ref(db, 'vote/' + k), (s) => {
      d[k] = s.val() ?? (k === 'step' ? 0 : {});
      if (k === 'players' && !host && !d.players[uid]) { lost('No longer in the room: a new room was opened.'); return; }
      render();
    }, lost));
    stop.push(D.onValue(D.ref(db, 'vote/doodles'), (s) => Doodle.show(s.val()), lost));
    if (host) stop.push(D.onValue(D.ref(db, 'room'), (s) => { room = s.val() || ''; render(); }));
    show('game');
  }

  $('join-pics').append(...PICS.map((p, i) => el('button', { type: 'button', class: 'pick-pic', style: `--c:${COLORS[i]}`, 'aria-label': `Picture ${i + 1}`,
    onclick: (e) => { pic = i; document.querySelectorAll('.pick-pic').forEach((b) => b.classList.toggle('sel', b === e.currentTarget)); } }, p)));
  const saved = JSON.parse(localStorage.getItem('dfc-player') || 'null');
  if (saved) { $('join-name').value = saved.name; pic = saved.pic; }
  $('join-room').value = new URLSearchParams(location.search).get('room') || '';
  document.querySelectorAll('.pick-pic')[pic].classList.add('sel');

  $('join').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = clean($('join-name').value, MAX_PLAYER);
    const code = $('join-room').value.trim().toUpperCase();
    if (!uid || !name) return;
    try {
      await D.set(D.ref(db, 'vote/players/' + uid), { room: code, name, pic });
    } catch (err) {
      console.error(err);
      $('join-err').textContent = 'No room with that code.';
      return;
    }
    $('join-err').textContent = '';
    localStorage.setItem('dfc-player', JSON.stringify({ name, pic }));
    Doodle.setPen(COLORS[pic]);
    listen();
  });
  $('btn-leave').addEventListener('click', () => {
    unlisten();
    show('join');
  });
  $('write-in').addEventListener('submit', (e) => {
    e.preventDefault();
    const role = ROLES.find((r) => r.id === STEPS[d.step].role);
    if (role) answer('writes', role, $('write-in-name').value);
    $('write-in').reset();
  });

  /* ---------- host ---------- */
  $('btn-host').addEventListener('click', () => {
    if (host) { A.signOut(auth); return; }
    $('login-err').textContent = '';
    $('dlg-login').showModal();
    $('login-pw').focus();
  });
  $('form-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await A.signInWithEmailAndPassword(auth, cfg.managerEmail, $('login-pw').value);
      $('dlg-login').close();
    } catch (err) {
      console.error(err);
      const c = err.code || '';
      $('login-err').textContent = /too-many/.test(c) ? 'Too many tries. Wait a few minutes.'
        : /credential|password|user-not-found/.test(c) ? 'Wrong password.' : 'Login failed.';
    } finally {
      $('login-pw').value = '';
    }
  });
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  $('host-back').addEventListener('click', () => goTo(d.step - 1));
  $('host-next').addEventListener('click', next);
  $('host-room').addEventListener('click', newRoom);
  $('host-wipe').addEventListener('click', () => save(D.set(D.ref(db, 'vote/doodles'), null)));
  const LOUDEST = 0.35; // the slider's far right, so most of its travel is in the quiet range
  $('volume').value = Math.round((Sound.volume / LOUDEST) * 100);
  $('volume').addEventListener('input', (e) => Sound.setVolume((e.target.value / 100) * LOUDEST));
  addEventListener('pointerdown', () => Sound.unlock()); // browsers allow sound only after a click

  /* ---------- start ---------- */
  function lamp(s, text) {
    $('lamp').className = 'lamp ' + s;
    $('lamp').querySelector('b').textContent = text;
  }
  Doodle.attach($('doodle'),
    (stroke) => {
      const ref = D.push(D.ref(db, 'vote/doodles'));
      save(D.set(ref, { u: uid, ...stroke }));
      return ref.key;
    },
    (id) => { if (host) save(D.remove(D.ref(db, 'vote/doodles/' + id))); }); // the host clears faded ink from the database
  render();

  (async function start() {
    const [app, a, dbm] = await Promise.all(
      ['firebase-app.js', 'firebase-auth.js', 'firebase-database.js'].map((f) => import(SDK + f)));
    A = a; D = dbm;
    const fb = app.initializeApp(cfg.firebase);
    auth = A.getAuth(fb);
    db = D.getDatabase(fb);

    A.onAuthStateChanged(auth, (u) => {
      unlisten();
      if (!u) { // everyone but the host plays as an anonymous user
        A.signInAnonymously(auth).catch((e) => { console.error(e); toast('Could not connect: anonymous sign-in is off in Firebase.', true); });
        return;
      }
      uid = u.uid;
      host = !u.isAnonymous;
      shown = -1;
      Doodle.setPen(host ? HOST_PEN : saved ? COLORS[saved.pic] : null);
      if (host || saved) listen(); // a returning player goes straight in, or back to join if the room changed
      else show('join');
    });
    D.onValue(D.ref(db, '.info/connected'), (s) => (s.val() ? lamp('live', 'Live') : lamp('offline', 'Reconnecting')));
  })().catch((e) => {
    console.error(e);
    lamp('error', 'Offline');
    toast('Could not start the live connection.', true);
  });
})();
