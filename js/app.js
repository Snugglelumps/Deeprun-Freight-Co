(function () {
  'use strict';
  const { compute, prune, normalize, decided, blockers, toAddon, MAX_PLAYERS, MAX_NAME } = window.Engine;
  const Store = window.Store;
  const $ = (id) => document.getElementById(id);

  // Wording and line style a page may override before this script loads.
  const T = Object.assign({
    main: 'Main line', mainSub: 'Winners bracket', branch: 'Branch line', branchSub: 'Losers bracket', final: 'Terminus',
    alive: 'Still running', stamp: 'Delivered', login: 'Dispatch login', loginNote: 'Management only. Enter the dispatch password.',
    emptyHead: 'The platform is empty', emptyEdit: 'Add at least two players to lay the track.',
    emptyView: 'The bracket goes up here when the line-up is set.', through: 'rides straight through to the grand final.',
    finalist: 'main line finalist', corner: 12,
  }, window.DFC_THEME);

  let state = null;      // null until the first load
  let bracket = null;
  let editor = false;
  let openMatch = null;  // { id, key, winner, sc }
  let zoom = null;       // null = fit
  let sigs = null;       // last rendered card signatures, for the change flash
  const canvasSize = { w: 0, h: 0 };

  /* ---------- DOM helper (text only, never HTML strings) ---------- */
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled') n[k] = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    n.append(...kids.flat().filter((x) => x != null && x !== false));
    return n;
  }
  const NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, ...kids) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    n.append(...kids);
    return n;
  }
  function shieldIcon(kind) { // whole | broken | ghost
    const s = svg('svg', { class: 'shield ' + kind, viewBox: '0 0 24 24', role: 'img', 'aria-label':
      { whole: 'Protected: one extra life', broken: 'Protection used', ghost: 'Only if protected' }[kind] });
    s.append(svg('use', { href: kind === 'broken' ? '#i-broken' : '#i-shield' }));
    return s;
  }
  function toast(msg, bad) {
    const t = el('div', { class: 'toast' + (bad ? ' bad' : '') }, msg);
    $('toasts').append(t);
    setTimeout(() => t.remove(), 4500);
  }
  const player = (id) => state.players.find((p) => p.id === id);
  const zac = () => state.mode === 'zac';
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  /* ---------- saving ---------- */
  /** op mutates a draft. Results that stop making sense are cleared, after asking. */
  async function commit(op, opts) {
    if (!editor || !state) return false;
    const o = opts || {};
    const run = (raw) => {
      const before = normalize(raw);
      const draft = normalize(raw);
      if (op(draft) === false) return null;
      const next = prune(draft);
      const lost = decided(before).filter((id) => !next.results[id] && id !== o.target);
      return { next, lost };
    };
    const dry = run(state);
    if (!dry) return false;
    if (dry.lost.length && !o.ok &&
      !confirm(`This clears ${plural(dry.lost.length, 'recorded result')} that depend on the current setup. Continue?`)) {
      stale = true; catchUp();
      return false;
    }
    const agreed = new Set(dry.lost);
    let conflict = false;
    try {
      const saved = await Store.commit((raw) => {
        conflict = false;
        const r = run(raw);
        if (!r) return undefined;
        // Another editor added results since we asked. Do not wipe those silently.
        if (!o.ok && r.lost.some((id) => !agreed.has(id))) { conflict = true; return undefined; }
        return r.next;
      });
      if (conflict) toast('Someone else just changed the bracket. Check it and try again.', true);
      else if (!saved) toast('That no longer applies. The bracket has changed.', true);
      if (!saved) render();
      return saved;
    } catch (e) {
      console.error(e);
      toast(/permission/i.test(e.message || e.code || '') ? 'Not saved: this login cannot edit.' : 'Not saved: ' + (e.message || 'unknown error'), true);
      render();
      return false;
    }
  }

  /* ---------- header, legend, roster ---------- */
  function renderHead() {
    $('title').textContent = state.title || 'Untitled event';
    $('tagline').textContent = state.tagline;
    document.title = `${state.title || 'Live Bracket'} | Deeprun Freight Co.`;
    const live = bracket.list.filter((m) => m.live).length;
    const alive = state.players.filter((p) => ['main', 'branch', 'champion'].includes(bracket.status[p.id])).length;
    const cells = [['Mode', zac() ? 'Zac-Mode' : 'Double elimination'], ['Entrants', state.players.length], [T.alive, alive]];
    if (zac()) cells.push(['Shields intact', state.players.filter((p) => p.shield && !bracket.usedShield.has(p.id)).length]);
    cells.push(['Now playing', live]);
    $('waybill').replaceChildren(...cells.map(([k, v]) => el('div', null, el('dt', null, k), el('dd', null, String(v)))));

    const leg = zac()
      ? [[shieldIcon('whole'), 'Protected: a loss sends them to the losers bracket'], [shieldIcon('broken'), 'Protection used'], ['', 'No shield: one loss and out']]
      : [['', 'First loss drops to the losers bracket, second is out']];
    $('legend').replaceChildren(...leg.map(([i, t]) => el('li', null, i, t)));

    const ch = $('champion');
    ch.hidden = !bracket.champion;
    const key = bracket.champion || '';
    if (ch.dataset.key !== key) {
      ch.dataset.key = key;
      ch.replaceChildren();
      if (bracket.champion) ch.append(el('p', { class: 'ch-k' }, 'Champion'), el('p', { class: 'ch-n' }, ''), el('span', { class: 'stamp' }, T.stamp));
    }
    if (bracket.champion) ch.querySelector('.ch-n').textContent = player(bracket.champion).name;
  }

  /** With a match, shows the shield as it stood there; without, as it stands now. */
  function playerShield(p, m) {
    if (!zac() || !p.shield) return null;
    const used = m ? m.loserId === p.id || m.side === 'L' || m.id === 'GF2' || (m.id === 'GF' && m.slots[1].id === p.id)
      : bracket.usedShield.has(p.id);
    return shieldIcon(used ? 'broken' : 'whole');
  }

  function renderManifest() {
    $('manifest-wrap').hidden = !state.players.length;
    const words = { main: 'Winners bracket', branch: 'Losers bracket', out: 'Out', champion: 'Champion' };
    $('manifest').replaceChildren(...state.players.map((p, i) => {
      const s = bracket.status[p.id] || 'main';
      return el('li', { class: 'st-' + s, 'data-pid': p.id }, el('span', { class: 'seed' }, String(i + 1)),
        el('span', { class: 'nm' }, p.name), playerShield(p), el('span', { class: 'st' }, words[s]));
    }));
  }

  /* ---------- bracket layout ---------- */
  const CW = 232, CH = 72, GAP = 62, UNIT = 108, PAD = 24, HEAD = 78;
  const colX = (c) => PAD + c * (CW + GAP);

  /** Follow walkovers back to the match that really feeds this slot. */
  function trace(src) {
    if (src.type !== 'win') return src;
    const m = bracket.matches[src.m];
    if (m.kind !== 'bye' || (m.side === 'W' && m.round === 0)) return src;
    return trace(m.src[m.slots[0].state === 'empty' ? 1 : 0]);
  }
  function visible(m) { return m.side === 'L' ? m.kind === 'match' : true; }

  function layout() {
    const pos = {};
    const { k, size } = bracket;
    const wTop = HEAD;
    for (const m of bracket.list) {
      if (m.side !== 'W') continue;
      pos[m.id] = { c: m.round, y: wTop + (m.index + 0.5) * 2 ** m.round * UNIT };
    }
    const wBottom = wTop + (size / 2) * UNIT;
    const lbs = bracket.list.filter((m) => m.side === 'L' && visible(m));
    const rounds = [...new Set(lbs.map((m) => m.round))].sort((a, b) => a - b);
    const lTop = wBottom + HEAD + 20;
    let leaf = 0;
    const place = (m) => {
      const kids = m.src.map(trace).filter((s) => s.type === 'win' && bracket.matches[s.m].side === 'L')
        .map((s) => bracket.matches[s.m]).filter(visible);
      kids.forEach(place);
      const y = kids.length ? kids.reduce((t, x) => t + pos[x.id].y, 0) / kids.length : lTop + (leaf++ + 0.5) * UNIT;
      pos[m.id] = { c: rounds.indexOf(m.round), y };
    };
    const gf = bracket.matches.GF;
    const root = trace(gf.src[1]);
    const rootM = root.type === 'win' ? bracket.matches[root.m] : null;
    if (rootM && rootM.side === 'L' && visible(rootM)) place(rootM);
    const gfC = Math.max(k, rounds.length);
    const wf = pos[`W${k - 1}-0`].y;
    const lfY = rootM && pos[rootM.id] ? pos[rootM.id].y : null;
    pos.GF = { c: gfC, y: lfY == null ? wf : (wf + lfY) / 2 };
    if (bracket.matches.GF2) pos.GF2 = { c: gfC + 1, y: pos.GF.y };
    const cols = gfC + (bracket.matches.GF2 ? 2 : 1);
    return { pos, rounds, wTop, lTop, lbCount: lbs.length, w: colX(cols) - GAP + PAD,
      h: lTop + Math.max(leaf * UNIT, 64) + PAD };
  }

  const wbName = (r, k) => (r === k - 1 ? 'Winners final' : r === k - 2 ? 'Semifinals' : r === k - 3 ? 'Quarterfinals' : `Round ${r + 1}`);

  function slotText(src) {
    const s = trace(src);
    if (s.type === 'seed') return 'TBD';
    const m = bracket.matches[s.m];
    return `${s.type === 'win' ? 'Winner' : 'Loser'} of ${m.label}`;
  }

  function card(m, p) {
    const rows = m.slots.map((s, i) => {
      if (s.state === 'player') {
        const pl = player(s.id);
        const won = m.winnerId === s.id;
        const lost = m.loserId === s.id;
        const score = !zac() && m.result && m.result.sc[s.id];
        return el('div', { class: 'slot' + (won ? ' won' : '') + (lost ? ' lost' : ''), 'data-pid': s.id },
          el('span', { class: 'seed' }, String(state.players.indexOf(pl) + 1)), el('span', { class: 'nm', title: pl.name }, pl.name),
          playerShield(pl, m), score ? el('span', { class: 'score' }, score) : null);
      }
      if (s.state === 'empty') return el('div', { class: 'slot none' }, el('span', { class: 'nm' }, m.side === 'W' && m.round === 0 ? 'Bye' : 'No challenger'));
      const t = trace(m.src[i]);
      return el('div', { class: 'slot tbd' }, el('span', { class: 'nm' }, slotText(m.src[i])),
        zac() && t.type === 'lose' ? shieldIcon('ghost') : null);
    });
    const canEdit = editor && m.ready;
    const locked = canEdit && zac() && blockers(state, m.id).length > 0;
    const cls = ['card', 'side-' + m.side, m.kind === 'bye' && 'is-bye', m.winnerId && 'done', m.live && 'live', canEdit && 'edit', locked && 'locked'].filter(Boolean).join(' ');
    const names = m.slots.map((s) => (s.state === 'player' ? player(s.id).name : 'TBD')).join(' versus ');
    const sig = m.slots.map((s) => s.id || s.state).join() + '|' + m.winnerId + '|' + m.live + '|' + JSON.stringify(m.result && m.result.sc);
    const n = el(canEdit ? 'button' : 'div', { class: cls, 'data-mid': m.id, type: canEdit ? 'button' : null,
      style: `left:${colX(p.c)}px;top:${p.y - CH / 2}px;width:${CW}px;height:${CH}px`,
      'aria-label': canEdit ? `${m.label}: ${names}. ${locked ? 'Locked by a later result' : 'Pick winner'}` : null,
      onclick: canEdit ? () => openMatchDialog(m.id) : null },
      el('span', { class: 'tag' }, m.label + (m.live ? ' · Now playing' : '')), ...rows);
    if (sigs && sigs[m.id] !== sig) n.classList.add('flash');
    return [n, sig];
  }

  function renderBracket() {
    const cv = $('canvas');
    const has = state.players.length >= 2;
    $('yard').hidden = !has;
    document.querySelector('.toolbar').hidden = !has;
    $('empty').hidden = has;
    if (!has) {
      $('empty').replaceChildren(el('h2', null, T.emptyHead),
        el('p', null, editor ? T.emptyEdit : T.emptyView),
        editor ? el('button', { class: 'btn brass', onclick: () => toggleDrawer(true) }, 'Add players') : '');
      cv.replaceChildren(); sigs = null;
      return;
    }
    const L = layout();
    const { pos } = L;
    Object.assign(canvasSize, { w: L.w, h: L.h });
    const track = svg('svg', { class: 'tracks', width: L.w, height: L.h, 'aria-hidden': 'true' });
    const nodes = [];
    const nextSigs = {};

    for (const m of bracket.list) {
      const p = pos[m.id];
      if (!p) continue;
      const [n, sig] = card(m, p);
      nodes.push(n);
      nextSigs[m.id] = sig;
      const feeds = m.id === 'GF2' ? [{ type: 'win', m: 'GF' }] : m.src.map(trace);
      feeds.forEach((s, i) => {
        if (s.type !== 'win' || !pos[s.m]) return;
        const f = pos[s.m];
        const src = bracket.matches[s.m];
        const x1 = colX(f.c) + CW, x2 = colX(p.c), y1 = f.y;
        const y2 = m.id === 'GF2' ? p.y : p.y + (i ? 14 : -14);
        const mx = x2 - GAP / 2;
        const dy = y2 - y1, r = Math.min(T.corner, Math.abs(dy) / 2), d = Math.sign(dy);
        const path = Math.abs(dy) < 2 ? `M${x1} ${y1}H${x2}`
          : `M${x1} ${y1}H${mx - r}Q${mx} ${y1} ${mx} ${y1 + d * r}V${y2 - d * r}Q${mx} ${y2} ${mx + r} ${y2}H${x2}`;
        const on = src.winner.state === 'player';
        const g = svg('g', { class: 'track' + (on ? ' on' : '') }, svg('path', { class: 'ties', d: path }), svg('path', { class: 'line', d: path }));
        if (on) g.setAttribute('data-pid', src.winner.id);
        track.append(g);
      });
    }

    const heads = [];
    const section = (y, t, sub, cls) => heads.push(el('div', { class: 'sec ' + cls, style: `left:${PAD}px;top:${y}px` }, el('b', null, t), el('span', null, sub)));
    section(6, T.main, T.mainSub, 'sec-w');
    for (let r = 0; r < bracket.k; r++) heads.push(el('div', { class: 'rnd', style: `left:${colX(r)}px;top:${L.wTop - 34}px;width:${CW}px` }, wbName(r, bracket.k)));
    section(L.lTop - HEAD + 2, T.branch, T.branchSub, 'sec-l');
    L.rounds.forEach((r, c) => heads.push(el('div', { class: 'rnd', style: `left:${colX(c)}px;top:${L.lTop - 34}px;width:${CW}px` },
      c === L.rounds.length - 1 ? 'Losers final' : `Losers round ${c + 1}`)));
    if (!L.lbCount) {
      const s = bracket.matches.GF.slots[1];
      const txt = s.state === 'player' ? `${player(s.id).name} ${T.through}`
        : s.state === 'empty' ? 'No protected players left to drop down.'
          : 'No losers bracket match needed yet.';
      heads.push(el('p', { class: 'lb-note', style: `left:${PAD}px;top:${L.lTop - 24}px` }, txt));
    }
    heads.push(el('div', { class: 'rnd term', style: `left:${colX(pos.GF.c)}px;top:${pos.GF.y - CH / 2 - 52}px;width:${CW}px` }, T.final));

    cv.style.width = L.w + 'px';
    cv.style.height = L.h + 'px';
    cv.replaceChildren(track, ...heads, ...nodes);
    sigs = nextSigs;
    applyZoom();
  }

  function fitZoom() {
    const z = ($('yard').clientWidth - 2) / canvasSize.w;
    return Math.max(innerWidth < 700 ? 0.8 : 0.6, Math.min(1.15, z));
  }
  function applyZoom() {
    if (!canvasSize.w || $('yard').hidden) return;
    const z = zoom == null ? fitZoom() : zoom;
    $('canvas').style.transform = `scale(${z})`;
    const s = $('canvas').parentNode.style;
    s.width = canvasSize.w * z + 'px';
    s.height = canvasSize.h * z + 'px';
  }

  /* ---------- match dialog ---------- */
  const pairKey = (m) => m.slots.map((s) => s.id).join('|');

  function openMatchDialog(id) {
    const m = bracket.matches[id];
    if (!editor || !m || !m.ready) return;
    openMatch = { id, key: pairKey(m), winner: m.winnerId, sc: Object.assign({}, m.result && m.result.sc) };
    drawMatchDialog();
    if (!$('dlg-match').open) $('dlg-match').showModal();
  }

  function drawMatchDialog() {
    const m = bracket.matches[openMatch.id];
    const choose = (id) => { openMatch.winner = openMatch.winner === id ? null : id; drawMatchDialog(); };
    const simple = zac(); // one click decides, no scores
    const blocked = simple ? blockers(state, m.id) : [];
    const sides = m.slots.map((s) => {
      const p = player(s.id);
      const isW = openMatch.winner === s.id;
      let fate = '';
      if (openMatch.winner && !isW) {
        if (m.id === 'GF') fate = state.reset && m.slots[0].id === s.id && (!zac() || p.shield) ? 'Forces a reset' : 'Out';
        else fate = m.side === 'W' && (!zac() || p.shield) ? 'Drops to losers bracket' : 'Out';
      }
      return el('div', { class: 'pick' + (isW ? ' sel' : '') },
        el('button', { type: 'button', class: 'pick-btn', 'aria-pressed': String(isW), disabled: blocked.length > 0, onclick: () => (simple ? setWinner(s.id) : choose(s.id)) },
          el('span', { class: 'nm' }, p.name, ' ', playerShield(p, m)), el('span', { class: 'fate' }, isW ? 'Winner' : fate || 'Pick as winner')),
        simple ? null : el('label', null, 'Score', el('input', { type: 'text', maxlength: 4, inputmode: 'numeric', value: openMatch.sc[s.id] || '',
          oninput: (e) => { openMatch.sc[s.id] = e.target.value.trim(); } })));
    });
    const setWinner = (id) => {
      if (!openMatch) return;
      if (id === m.winnerId) { closeMatch(); return; }
      openMatch.winner = id;
      save({});
    };
    const save = async (patch) => {
      const { id, key, winner } = openMatch;
      const [a, b] = key.split('|');
      const scores = openMatch.sc;
      const simple = zac();
      if (simple) closeMatch();
      const sc = {};
      for (const pid of [a, b]) if (scores[pid]) sc[pid] = scores[pid];
      const ok = await commit((d) => {
        const cur = compute(d).matches[id];
        if (!cur || !cur.ready || pairKey(cur) !== key) return false;
        if (d.mode === 'zac' && blockers(d, id).length) return false;
        if (patch === 'clear') delete d.results[id];
        else d.results[id] = Object.assign({ a, b, w: winner, sc, live: false }, patch);
        return true;
      }, { target: id });
      if (ok) closeMatch();
    };
    $('match-body').replaceChildren(
      el('h2', { id: 'match-h' }, m.label),
      blocked.length ? el('p', { class: 'hint' }, `Locked: ${blocked.length > 4 ? plural(blocked.length, 'later result') : blocked.join(', ')} ${blocked.length === 1 ? 'depends' : 'depend'} on this. Undo from the latest match back.`) : '',
      el('div', { class: 'picks' }, sides),
      blocked.length ? '' : el('div', { class: 'row' },
        m.winnerId ? null : el('button', { type: 'button', class: 'btn ghost', onclick: () => save({ w: null, live: !m.live }) }, m.live ? 'Stop "Now playing"' : 'Mark "Now playing"'),
        m.result && (!simple || m.winnerId) ? el('button', { type: 'button', class: 'btn danger', onclick: () => save('clear') }, simple ? 'Undo result' : 'Clear result') : null),
      el('div', { class: 'row end' },
        el('button', { type: 'button', class: 'btn ghost', onclick: closeMatch }, simple ? 'Close' : 'Cancel'),
        simple ? null : el('button', { type: 'button', class: 'btn brass', onclick: () => save({ live: openMatch.winner ? false : m.live }) }, 'Save')));
  }
  function closeMatch() { openMatch = null; if ($('dlg-match').open) $('dlg-match').close(); }
  $('dlg-match').addEventListener('close', () => { if (!$('dlg-match').open) openMatch = null; }); // fires late; may already be reopened

  /* ---------- manage drawer ---------- */
  function toggleDrawer(show) {
    $('drawer').hidden = !show;
    document.body.classList.toggle('drawer-open', show);
    if (show) { renderDrawer(); $('drawer-close').focus(); } else if (editor) $('btn-manage').focus();
    applyZoom();
  }

  let addText = '';
  function addPlayers() {
    const names = addText.split(/[\n,]/).map((s) => s.trim().slice(0, MAX_NAME)).filter(Boolean);
    if (!names.length) return;
    const room = MAX_PLAYERS - state.players.length;
    if (names.length > room) { toast(`Room for ${room} more. The limit is ${MAX_PLAYERS}.`, true); return; }
    const fresh = names.map((name) => ({ id: 'p' + crypto.getRandomValues(new Uint32Array(2)).join('x'), name, shield: false }));
    const kept = addText;
    addText = '';
    const box = document.querySelector('[data-k="add"]');
    if (box) box.value = '';
    commit((d) => {
      if (d.players.length + fresh.length > MAX_PLAYERS) return false;
      d.players.push(...fresh.map((p) => Object.assign({}, p)));
    }).then((ok) => { if (!ok) { addText = kept; renderDrawer(); } });
  }
  const edit = (id, fn, opts) => commit((d) => { const p = d.players.find((x) => x.id === id); if (!p) return false; return fn(p, d); }, opts);
  const move = (id, to) => commit((d) => {
    const i = d.players.findIndex((x) => x.id === id);
    if (i < 0) return false;
    const [p] = d.players.splice(i, 1);
    d.players.splice(Math.max(0, Math.min(d.players.length, to)), 0, p);
  });
  function shuffle() {
    const rank = new Map(state.players.map((p) => [p.id, crypto.getRandomValues(new Uint32Array(1))[0]]));
    commit((d) => { d.players.sort((a, b) => (rank.get(a.id) || 0) - (rank.get(b.id) || 0)); });
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(toAddon(state));
      toast('Copied. Paste it into the addon.');
    } catch (e) {
      const box = document.querySelector('[data-k="code"]');
      box.focus();
      box.select();
      toast('Press Ctrl+C to copy.', true);
    }
  }

  function renderDrawer() {
    if ($('drawer').hidden) return;
    stale = drawerBusy();
    if (stale) return;
    const act = document.activeElement;
    const keep = act && $('drawer').contains(act) && act.dataset.k
      ? { k: act.dataset.k, s: act.readOnly ? null : act.type === 'text' || act.tagName === 'TEXTAREA' ? act.selectionStart : null } : null;
    const text = (k, label, val, max, save) => el('label', null, label, el('input', { type: 'text', 'data-k': k, value: val, 'data-v': val, maxlength: max,
      onchange: (e) => save(e.target.value.trim()), onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } }));
    const radio = (m, t, sub) => el('button', { type: 'button', 'data-k': 'mode-' + m, class: 'mode' + (state.mode === m ? ' sel' : ''), 'aria-pressed': String(state.mode === m),
      onclick: () => state.mode !== m && commit((d) => { d.mode = m; }) }, el('b', null, t), el('span', null, sub));
    const n = state.players.length;
    const byes = n >= 2 ? bracket.size - n : 0;

    const list = state.players.map((p, i) => el('li', null,
      el('input', { type: 'number', class: 'seed-in', min: 1, max: n, value: i + 1, 'data-k': 's' + p.id, 'aria-label': `Seed for ${p.name}`,
        onchange: (e) => move(p.id, (parseInt(e.target.value, 10) || i + 1) - 1) }),
      el('input', { type: 'text', value: p.name, maxlength: MAX_NAME, 'data-k': 'n' + p.id, 'aria-label': `Name of seed ${i + 1}`,
        onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
        onchange: (e) => { const v = e.target.value.trim(); if (v) edit(p.id, (x) => { x.name = v; }); else e.target.value = p.name; } }),
      zac() ? el('button', { type: 'button', class: 'btn icon sh' + (p.shield ? ' on' : ''), 'data-k': 'h' + p.id, 'aria-pressed': String(p.shield),
        'aria-label': `Protect ${p.name}`, title: p.shield ? 'Protected. Click to remove.' : 'Give an extra life',
        onclick: () => edit(p.id, (x) => { x.shield = !p.shield; }) }, shieldIcon(p.shield ? 'whole' : 'ghost')) : null,
      el('button', { type: 'button', class: 'btn icon', 'data-k': 'u' + p.id, 'aria-label': `Move ${p.name} up`, disabled: i === 0, onclick: () => move(p.id, i - 1) }, '↑'),
      el('button', { type: 'button', class: 'btn icon', 'data-k': 'd' + p.id, 'aria-label': `Move ${p.name} down`, disabled: i === n - 1, onclick: () => move(p.id, i + 1) }, '↓'),
      el('button', { type: 'button', class: 'btn icon', 'data-k': 'x' + p.id, 'aria-label': `Remove ${p.name}`,
        onclick: () => confirm(`Remove ${p.name}?`) && commit((d) => { d.players = d.players.filter((x) => x.id !== p.id); }) }, '×')));

    $('drawer-body').replaceChildren(
      el('h3', null, 'Event'),
      text('title', 'Title', state.title, 60, (v) => commit((d) => { d.title = v; })),
      text('tagline', 'Tagline', state.tagline, 120, (v) => commit((d) => { d.tagline = v; })),
      el('h3', null, 'Mode'),
      el('div', { class: 'modes' }, radio('zac', 'Zac-Mode', 'Protected players get a second life. Everyone else is out on a loss.'),
        radio('double', 'Double elimination', 'Everyone drops to the losers bracket on their first loss.')),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', 'data-k': 'reset', checked: state.reset, onchange: (e) => { const v = e.target.checked; commit((d) => { d.reset = v; }); } }),
        `${zac() ? 'Protected ' : ''}${zac() ? T.finalist : T.finalist[0].toUpperCase() + T.finalist.slice(1)} can force a final reset`),
      el('h3', null, `Players (${n})`),
      el('p', { class: 'hint' }, n < 2 ? 'One name per line, or separated by commas.' : byes ? `${plural(byes, 'bye')}: the top ${byes === 1 ? 'seed skips' : byes + ' seeds skip'} round one.` : 'Full bracket, no byes.'),
      el('textarea', { 'data-k': 'add', rows: 3, placeholder: 'One name per line', 'aria-label': 'Names to add', oninput: (e) => { addText = e.target.value; } }),
      el('div', { class: 'row' }, el('button', { type: 'button', class: 'btn brass', 'data-k': 'addbtn', onclick: addPlayers }, 'Add players'),
        el('button', { type: 'button', class: 'btn ghost', 'data-k': 'shuf', disabled: n < 2, onclick: shuffle }, 'Shuffle seeds')),
      el('ol', { class: 'roster' }, list),
      zac() && n ? el('div', { class: 'row' },
        el('button', { type: 'button', class: 'btn ghost', 'data-k': 'sall', onclick: () => commit((d) => { d.players.forEach((p) => { p.shield = true; }); }) }, 'Protect all'),
        el('button', { type: 'button', class: 'btn ghost', 'data-k': 'snone', onclick: () => commit((d) => { d.players.forEach((p) => { p.shield = false; }); }) }, 'Protect none')) : '',
      n >= 2 ? el('div', null,
        el('h3', null, 'Deathroll addon'),
        el('p', { class: 'hint' }, 'Happy with the seeds? Copy this, then paste it in game: /dfc, Import. It includes results so far.'),
        el('textarea', { rows: 3, readonly: true, class: 'code', 'data-k': 'code', 'aria-label': 'Addon string', onfocus: (e) => e.target.select() }, toAddon(state)),
        el('div', { class: 'row' }, el('button', { type: 'button', class: 'btn brass', 'data-k': 'copy', onclick: copyCode }, 'Copy addon string'))) : '',
      el('h3', null, 'Start over'),
      el('div', { class: 'row' },
        el('button', { type: 'button', class: 'btn danger', 'data-k': 'rr', onclick: () => confirm('Clear every result? Players stay.') && commit((d) => { d.results = {}; }, { ok: true }) }, 'Clear results'),
        el('button', { type: 'button', class: 'btn danger', 'data-k': 'ra', onclick: () => confirm('Remove every player and result?') && commit((d) => { d.results = {}; d.players = []; }, { ok: true }) }, 'Clear everything')));
    document.querySelector('[data-k="add"]').value = addText;
    // Remember what was rendered, so drawerBusy can tell when someone is typing.
    $('drawer-body').querySelectorAll('input').forEach((i) => { if (i.type !== 'checkbox') i.defaultValue = i.value; });
    if (keep) {
      const back = $('drawer').querySelector(`[data-k="${CSS.escape(keep.k)}"]`);
      if (back) {
        back.focus({ preventScroll: true });
        if (keep.s != null) back.setSelectionRange(keep.s, keep.s);
      }
    }
  }
  // Never rebuild the drawer under someone mid-typing or mid-click.
  let pressing = false, stale = false;
  function drawerBusy() {
    const a = document.activeElement;
    const typing = a && a.tagName === 'INPUT' && a.type !== 'checkbox' && $('drawer').contains(a) && a.value !== a.defaultValue;
    return pressing || typing;
  }
  const catchUp = () => setTimeout(() => { if (stale) renderDrawer(); }, 0);
  $('drawer').addEventListener('pointerdown', () => { pressing = true; });
  ['pointerup', 'pointercancel'].forEach((ev) => addEventListener(ev, () => { pressing = false; catchUp(); }));
  $('drawer').addEventListener('focusout', catchUp);

  /* ---------- render ---------- */
  function render() {
    if (!state) return;
    bracket = compute(state);
    const focusMid = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.mid;
    renderHead(); renderBracket(); renderManifest();
    if (editor) renderDrawer();
    if (focusMid) { const c = document.querySelector(`[data-mid="${focusMid}"]`); if (c) c.focus({ preventScroll: true }); }
    if (openMatch) {
      const m = bracket.matches[openMatch.id];
      if (!m || !m.ready || pairKey(m) !== openMatch.key) { closeMatch(); toast('That match just changed.', true); }
      else if (zac()) { openMatch.winner = m.winnerId; drawMatchDialog(); }
    }
  }

  document.addEventListener('pointerover', (e) => {
    const pid = e.target.closest && e.target.closest('[data-pid]');
    document.querySelectorAll('.hl').forEach((n) => n.classList.remove('hl'));
    if (pid) document.querySelectorAll(`[data-pid="${CSS.escape(pid.dataset.pid)}"]`).forEach((n) => n.classList.add('hl'));
  });

  document.querySelector('.zoom').addEventListener('click', (e) => {
    const b = e.target.closest('[data-zoom]');
    if (!b) return;
    const cur = zoom == null ? fitZoom() : zoom;
    zoom = b.dataset.zoom === 'fit' ? null : Math.max(0.3, Math.min(1.6, cur * (b.dataset.zoom === 'in' ? 1.15 : 1 / 1.15)));
    applyZoom();
  });
  addEventListener('resize', applyZoom);

  /* ---------- login ---------- */
  $('btn-auth').addEventListener('click', async () => {
    if (editor) { await Store.logout(); return; }
    $('login-err').textContent = '';
    $('login-note').textContent = Store.practice ? 'Practice mode: leave the password blank. Changes stay in this browser.' : T.loginNote;
    $('dlg-login').showModal();
    $('login-pw').focus();
  });
  $('form-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = e.submitter;
    if (b) b.disabled = true;
    $('login-err').textContent = '';
    try {
      await Store.login($('login-pw').value);
      $('dlg-login').close();
    } catch (err) {
      console.error(err);
      const c = err.code || '';
      $('login-err').textContent = /too-many/.test(c) ? 'Too many tries. Wait a few minutes.'
        : /credential|password|user-not-found/.test(c) ? 'Wrong password.'
          : /network/.test(c) ? 'No connection.' : 'Login failed. Check the Firebase setup.';
    } finally {
      $('login-pw').value = '';
      if (b) b.disabled = false;
    }
  });
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  $('btn-manage').addEventListener('click', () => toggleDrawer($('drawer').hidden));
  $('drawer-close').addEventListener('click', () => toggleDrawer(false));

  Store.start({
    state(raw) { state = normalize(raw); render(); },
    auth(on) {
      editor = on;
      $('btn-auth').textContent = on ? 'Log out' : T.login;
      $('btn-manage').hidden = !on;
      document.body.classList.toggle('is-editor', on);
      if (!on) { closeMatch(); if (!$('drawer').hidden) toggleDrawer(false); }
      render();
    },
    status(s, detail) {
      $('lamp').className = 'lamp ' + s;
      $('lamp').querySelector('b').textContent = { live: 'Live', practice: 'Practice mode', offline: 'Reconnecting', error: 'Offline' }[s];
      $('notice').hidden = !(s === 'error' || s === 'practice');
      $('notice').textContent = s === 'practice' ? 'Practice mode. Changes stay in this browser until Firebase is connected (see README).' : detail || '';
    },
  });
})();
