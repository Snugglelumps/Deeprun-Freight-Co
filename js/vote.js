/* Live casting vote. The officer moves through the roles; everyone else votes
 * for who should play the current one, by picking a name or writing one in.
 *
 * Data, under vote/ in the Realtime Database:
 *   current  id of the role on screen
 *   open     true while votes are accepted
 *   ballots/<role id>/<voter uid> = the name they voted for
 * Voters sign in anonymously, so the rules can hold each of them to one ballot.
 */
(function () {
  'use strict';
  const SDK = 'https://www.gstatic.com/firebasejs/12.6.0/';
  const cfg = window.DFC_CONFIG;
  const $ = (id) => document.getElementById(id);

  // Voting order. Pictures are the film's actors (the eagle stands in for Gwaihir).
  // A role without img shows its initial.
  const ROLES = [
    { id: 'gandalf', name: 'Gandalf', img: 'assets/lotr/gandalf.jpg' },
    { id: 'frodo', name: 'Frodo', img: 'assets/lotr/frodo.jpg' },
    { id: 'sam', name: 'Sam', img: 'assets/lotr/sam.jpg' },
    { id: 'merry', name: 'Merry', img: 'assets/lotr/merry.jpg' },
    { id: 'pippin', name: 'Pippin', img: 'assets/lotr/pippin.jpg' },
    { id: 'aragorn', name: 'Aragorn', img: 'assets/lotr/aragorn.jpg' },
    { id: 'legolas', name: 'Legolas', img: 'assets/lotr/legolas.jpg' },
    { id: 'gimli', name: 'Gimli', img: 'assets/lotr/gimli.jpg' },
    { id: 'boromir', name: 'Boromir', img: 'assets/lotr/boromir.jpg' },
    { id: 'elrond', name: 'Elrond', img: 'assets/lotr/elrond.jpg' },
    { id: 'galadriel', name: 'Galadriel', img: 'assets/lotr/galadriel.jpg' },
    { id: 'celeborn', name: 'Celeborn', img: 'assets/lotr/celeborn.jpg' },
    { id: 'arwen', name: 'Arwen', img: 'assets/lotr/arwen.jpg' },
    { id: 'gollum', name: 'Gollum', img: 'assets/lotr/gollum.png' },
    { id: 'bilbo', name: 'Bilbo', img: 'assets/lotr/bilbo.jpg' },
    { id: 'saruman', name: 'Saruman', img: 'assets/lotr/saruman.jpg' },
    { id: 'peter-jackson', name: 'Peter Jackson', img: 'assets/lotr/peter-jackson.jpg' },
    { id: 'farmer-maggot', name: 'Farmer Maggot', img: 'assets/lotr/farmer-maggot.jpg' },
    { id: 'balrog', name: 'Balrog' },
    { id: 'gwaihir', name: 'Gwaihir', img: 'assets/lotr/gwaihir.jpg' },
  ];
  const MAX_NAME = 40; // also in database.rules.json

  let A, D, auth, db;
  let data = {};
  let uid = null;
  let officer = false;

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
      toast(/permission/i.test(e.message || '') ? 'Not saved: voting on this role is closed.' : 'Not saved: ' + e.message, true);
    }
  }

  const ballots = (role) => (data.ballots && data.ballots[role.id]) || {};
  /** [[name, votes]], most votes first. */
  function tally(role) {
    const n = {};
    for (const name of Object.values(ballots(role))) n[name] = (n[name] || 0) + 1;
    return Object.entries(n).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }
  function winner(role) {
    const t = tally(role);
    if (!t.length) return '';
    return t.filter(([, v]) => v === t[0][1]).map(([n]) => n).join(' / ');
  }
  function portrait(role, cls) {
    return role.img
      ? el('img', { class: cls, src: role.img, alt: '' })
      : el('div', { class: cls + ' mono', 'aria-hidden': 'true' }, role.name[0]);
  }

  /* ---------- actions ---------- */
  function vote(role, typed) {
    let name = typed.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME);
    if (!name) return;
    // Reuse an existing spelling when only the case differs.
    const same = tally(role).find(([n]) => n.toLowerCase() === name.toLowerCase());
    if (same) name = same[0];
    save(D.set(D.ref(db, `vote/ballots/${role.id}/${uid}`), name));
  }
  function goTo(role) {
    save(D.update(D.ref(db, 'vote'), { current: role.id, open: true }));
  }
  function setOpen(open) {
    save(D.set(D.ref(db, 'vote/open'), open));
  }
  /** Every ballot for `from` on this role now reads `to`. */
  function fuse(role, from, to) {
    const changes = {};
    for (const [voter, name] of Object.entries(ballots(role))) {
      if (name === from) changes[`vote/ballots/${role.id}/${voter}`] = to;
    }
    save(D.update(D.ref(db), changes));
  }
  /** Removes a name and every vote for it on this role. Those voters can vote again. */
  function remove(role, name) {
    if (!confirm(`Delete "${name}" and its votes?`)) return;
    const changes = {};
    for (const [voter, n] of Object.entries(ballots(role))) {
      if (n === name) changes[`vote/ballots/${role.id}/${voter}`] = null;
    }
    save(D.update(D.ref(db), changes));
  }

  /* ---------- drawing ---------- */
  function render() {
    const i = ROLES.findIndex((r) => r.id === data.current);
    const role = ROLES[i];
    $('officer').hidden = !officer;
    // The write-in box sits outside the stage, so live updates don't wipe what someone is typing.
    $('write-in').hidden = !(role && data.open === true);
    $('stage').replaceChildren(role ? stage(role, i) : waiting());
    if (officer) renderOfficer(i);
    $('cast').replaceChildren(...ROLES.map((r) => {
      const w = winner(r);
      return el('li', { class: r === role ? 'now' : '' }, portrait(r, 'thumb'),
        el('div', null, el('b', null, r.name), el('span', null, r === role && data.open ? 'Voting now' : w || '-')));
    }));
  }

  function waiting() {
    return el('div', { class: 'empty' }, el('h2', null, 'Casting has not started'),
      el('p', null, officer ? 'Press Start below to open voting on the first role.' : 'Stay on this page. The first role appears here when voting opens.'));
  }

  function stage(role, i) {
    const t = tally(role);
    const total = t.reduce((s, [, v]) => s + v, 0);
    const mine = ballots(role)[uid];
    const open = data.open === true;
    const names = t.map(([name, votes]) => el('li', { class: name === mine ? 'mine' : '' },
      el('button', { class: 'choice', disabled: !open || !uid, onclick: () => vote(role, name) },
        el('i', { style: `width:${(100 * votes) / total}%` }),
        el('span', { class: 'nm' }, name),
        el('span', { class: 'ct' }, String(votes))),
      officer && t.length > 1 && el('select', { 'aria-label': `Fuse ${name} into`, onchange: (e) => fuse(role, name, e.target.value) },
        el('option', { value: '' }, 'Fuse into...'),
        t.filter(([n]) => n !== name).map(([n]) => el('option', { value: n }, n))),
      officer && el('button', { class: 'btn icon danger', 'aria-label': `Delete ${name}`, onclick: () => remove(role, name) }, '\u00d7')));

    return el('div', { class: 'role' },
      portrait(role, 'art'),
      el('div', { class: 'role-body' },
        el('p', { class: 'step' }, `Role ${i + 1} of ${ROLES.length}`),
        el('h2', null, role.name),
        el('p', { class: 'state ' + (open ? 'open' : 'shut') },
          open ? (mine ? `Your vote: ${mine}. Click another name to change it.` : 'Who should play this role? Pick a name or write one in.')
            : `Voting closed. ${winner(role) ? 'Cast: ' + winner(role) : 'No votes.'}`),
        el('ul', { class: 'choices' }, names)));
  }

  function renderOfficer(i) {
    const prev = ROLES[i - 1];
    const next = i < 0 ? ROLES[0] : ROLES[i + 1];
    $('officer-body').replaceChildren(
      el('button', { class: 'btn', disabled: !prev, onclick: () => goTo(prev) }, prev ? `< ${prev.name}` : '<'),
      i >= 0 && el('button', { class: 'btn', onclick: () => setOpen(!data.open) }, data.open ? 'Close voting' : 'Reopen voting'),
      el('button', { class: 'btn brass', disabled: !next, onclick: () => goTo(next) }, i < 0 ? 'Start' : next ? `${next.name} >` : 'Last role'));
  }

  $('write-in').addEventListener('submit', (e) => {
    e.preventDefault();
    const role = ROLES.find((r) => r.id === data.current);
    if (role && uid) vote(role, $('write-in-name').value);
    $('write-in').reset();
  });

  /* ---------- login ---------- */
  $('btn-auth').addEventListener('click', () => {
    if (officer) { A.signOut(auth); return; }
    $('login-err').textContent = '';
    $('dlg-login').showModal();
    $('login-pw').focus();
  });
  $('form-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-err').textContent = '';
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

  /* ---------- crew password ----------
   * A door sign, not a lock: the word is readable in this file. It keeps out
   * passers-by; the database rules still decide who can write what. */
  const CREW_WORD = 'dfc';
  function showMain() {
    $('gate').hidden = true;
    $('main').hidden = false;
  }
  if (localStorage.getItem('dfc-crew') === CREW_WORD) showMain();
  else $('gate').hidden = false;
  $('gate').addEventListener('submit', (e) => {
    e.preventDefault();
    if ($('gate-pw').value.trim().toLowerCase() !== CREW_WORD) { $('gate-err').textContent = 'Wrong password.'; return; }
    localStorage.setItem('dfc-crew', CREW_WORD);
    showMain();
  });

  /* ---------- start ---------- */
  function lamp(s, text) {
    $('lamp').className = 'lamp ' + s;
    $('lamp').querySelector('b').textContent = text;
  }
  function notice(text) {
    $('notice').hidden = !text;
    $('notice').textContent = text || '';
  }

  render(); // draw the roles before the connection is up
  (async function start() {
    const [app, a, d] = await Promise.all(
      ['firebase-app.js', 'firebase-auth.js', 'firebase-database.js'].map((f) => import(SDK + f)));
    A = a; D = d;
    const fb = app.initializeApp(cfg.firebase);
    auth = A.getAuth(fb);
    db = D.getDatabase(fb);

    A.onAuthStateChanged(auth, (u) => {
      // Everyone without the officer login votes as an anonymous user.
      if (!u) {
        A.signInAnonymously(auth).catch((e) => {
          console.error(e);
          notice('Voting is unavailable: turn on Anonymous sign-in in the Firebase console.');
        });
      }
      uid = u ? u.uid : null;
      officer = !!u && !u.isAnonymous;
      $('btn-auth').textContent = officer ? 'Log out' : 'Dispatch login';
      render();
    });
    D.onValue(D.ref(db, '.info/connected'), (s) => (s.val() ? lamp('live', 'Live') : lamp('offline', 'Reconnecting')));
    D.onValue(D.ref(db, 'vote'), (s) => { data = s.val() || {}; render(); }, (e) => {
      console.error(e);
      lamp('error', 'Offline');
      notice('The database refused the read. Publish database.rules.json in the Firebase console.');
    });
  })().catch((e) => {
    console.error(e);
    lamp('error', 'Offline');
    notice('Could not start the live connection.');
  });
})();
