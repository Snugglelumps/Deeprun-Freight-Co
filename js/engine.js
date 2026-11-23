/* Bracket engine. Pure functions: saved state in, fully resolved bracket out.
 *
 * Saved state:
 *   { title, tagline, mode: 'zac' | 'double', reset: bool,
 *     players: [{ id, name, shield }],            // array order = seeding
 *     results: { matchId: { a, b, w, sc, live } } } // a,b = the pair it was recorded for
 *
 * Every slot resolves to one of:
 *   player  - known entrant
 *   empty   - nobody is coming (bye, or the feeding loser was not shielded)
 *   pending - undecided; `pot` holds everyone who could still land here
 */
(function (root) {
  'use strict';

  const MAX_PLAYERS = 64;
  const MAX_NAME = 40; // room for Character-RealmName
  const EMPTY = { state: 'empty' };

  const defaults = () => ({
    title: 'The Deeprun Invitational',
    tagline: 'One tunnel. One survivor. No refunds on lost cargo.',
    mode: 'zac', reset: true, players: [], results: {},
  });

  function normalize(raw) {
    const d = defaults();
    if (!raw || typeof raw !== 'object') return d;
    const seen = new Set();
    const players = Object.values(raw.players || {})
      .filter((p) => p && typeof p.id === 'string' && !seen.has(p.id) && seen.add(p.id))
      .slice(0, MAX_PLAYERS)
      .map((p) => ({ id: p.id, name: String(p.name || 'Unnamed').slice(0, MAX_NAME).replace(/[\ud800-\udfff]/gu, ''), shield: !!p.shield }));
    const results = {};
    for (const [id, r] of Object.entries(raw.results || {})) {
      if (r && r.a && r.b) results[id] = { a: r.a, b: r.b, w: r.w || null, sc: Object.assign({}, r.sc), live: !!r.live };
    }
    return {
      title: typeof raw.title === 'string' ? raw.title : d.title,
      tagline: typeof raw.tagline === 'string' ? raw.tagline : '',
      mode: raw.mode === 'double' ? 'double' : 'zac',
      reset: raw.reset !== false,
      players, results,
    };
  }

  /** Standard seeding: 1 v last, with 1 and 2 only able to meet in the final. */
  function seedOrder(size) {
    let o = [1];
    while (o.length < size) o = o.flatMap((s) => [s, o.length * 2 + 1 - s]);
    return o;
  }

  const win = (m) => ({ type: 'win', m });
  const lose = (m) => ({ type: 'lose', m });

  /** Fixed skeleton for n entrants: which match feeds which slot. */
  function skeleton(n) {
    let size = 2;
    while (size < n) size *= 2;
    const k = Math.log2(size);
    const list = [];
    const add = (id, side, round, index, src) => list.push({ id, side, round, index, src });
    const order = seedOrder(size);

    for (let i = 0; i < size / 2; i++) {
      add(`W0-${i}`, 'W', 0, i, [{ type: 'seed', n: order[2 * i] }, { type: 'seed', n: order[2 * i + 1] }]);
    }
    const lbRounds = 2 * (k - 1);
    const lbCount = (j) => size / 2 ** (Math.floor(j / 2) + 2);
    const addLB = (j) => {
      const c = lbCount(j);
      for (let i = 0; i < c; i++) {
        let src;
        if (j === 0) src = [lose(`W0-${2 * i}`), lose(`W0-${2 * i + 1}`)];
        else if (j % 2 === 0) src = [win(`L${j - 1}-${2 * i}`), win(`L${j - 1}-${2 * i + 1}`)];
        else {
          // Cross the drop-downs over so early rematches are unlikely.
          const r = (j + 1) / 2;
          const t = r % 2 ? c - 1 - i : (i + c / 2) % c;
          src = [win(`L${j - 1}-${i}`), lose(`W${r}-${c > 1 ? t : 0}`)];
        }
        add(`L${j}-${i}`, 'L', j, i, src);
      }
    };
    if (lbRounds) addLB(0);
    for (let r = 1; r < k; r++) {
      for (let i = 0; i < size / 2 ** (r + 1); i++) {
        add(`W${r}-${i}`, 'W', r, i, [win(`W${r - 1}-${2 * i}`), win(`W${r - 1}-${2 * i + 1}`)]);
      }
      addLB(2 * r - 1);
      if (2 * r < lbRounds) addLB(2 * r);
    }
    const wf = `W${k - 1}-0`;
    const lf = lbRounds ? win(`L${lbRounds - 1}-0`) : lose(wf);
    add('GF', 'G', 0, 0, [win(wf), lf]);
    return { size, k, lbRounds, list };
  }

  function compute(state) {
    const n = state.players.length;
    const out = { size: 0, k: 0, lbRounds: 0, matches: {}, list: [], champion: null, status: {}, usedShield: new Set() };
    if (n < 2) return out;
    const sk = skeleton(n);
    Object.assign(out, { size: sk.size, k: sk.k, lbRounds: sk.lbRounds });
    const byId = new Map(state.players.map((p) => [p.id, p]));
    const hasLife = (id) => state.mode === 'double' || byId.get(id).shield;
    const P = (id) => ({ state: 'player', id });
    const potOf = (s) => (s.state === 'player' ? [s.id] : s.state === 'pending' ? s.pot : []);
    const pend = (pot) => (pot.length ? { state: 'pending', pot } : EMPTY);

    const counts = { W: 0, L: 0 };
    const resolve = (m) => {
      m.slots = m.src.map((s) => {
        if (s.type === 'seed') return s.n <= n ? P(state.players[s.n - 1].id) : EMPTY;
        if (s.type === 'fixed') return P(s.id);
        return s.type === 'win' ? out.matches[s.m].winner : out.matches[s.m].loser;
      });
      const [a, b] = m.slots;
      m.result = null; m.winnerId = null; m.loserId = null; m.live = false;
      m.ready = a.state === 'player' && b.state === 'player';
      m.kind = a.state === 'empty' && b.state === 'empty' ? 'dead'
        : a.state === 'empty' || b.state === 'empty' ? 'bye' : 'match';
      if (m.kind === 'dead') { m.winner = EMPTY; m.loser = EMPTY; }
      else if (m.kind === 'bye') { m.winner = a.state === 'empty' ? b : a; m.loser = EMPTY; }
      else {
        const r = state.results[m.id];
        if (m.ready && r && ((r.a === a.id && r.b === b.id) || (r.a === b.id && r.b === a.id))) {
          m.result = r;
          if (r.w === a.id || r.w === b.id) {
            m.winnerId = r.w;
            m.loserId = r.w === a.id ? b.id : a.id;
          } else m.live = r.live;
        }
        if (m.winnerId) {
          m.winner = P(m.winnerId);
          m.loser = hasLife(m.loserId) ? P(m.loserId) : EMPTY;
        } else {
          const pot = [...new Set([...potOf(a), ...potOf(b)])];
          m.winner = pend(pot);
          m.loser = pend(pot.filter(hasLife));
        }
      }
      if (m.side === 'W' && m.kind === 'dead') m.label = '';
      else if (m.side === 'W' && m.kind === 'bye') m.label = 'Bye';
      else if (m.side === 'G') m.label = m.id === 'GF' ? 'Grand Final' : 'Final Reset';
      else m.label = m.side + ++counts[m.side];
      out.matches[m.id] = m;
      out.list.push(m);
    };
    sk.list.forEach(resolve);

    const gf = out.matches.GF;
    let last = gf;
    // The main-line finalist has not lost yet. If they still hold a life, losing
    // the grand final burns it and forces a decider.
    if (gf.winnerId && state.reset && gf.winnerId === gf.slots[1].id && hasLife(gf.loserId)) {
      const m = { id: 'GF2', side: 'G', round: 1, index: 0,
        src: [{ type: 'fixed', id: gf.slots[0].id }, { type: 'fixed', id: gf.slots[1].id }] };
      resolve(m);
      last = m;
    }
    if (last.winner.state === 'player') out.champion = last.winner.id;

    const losses = {};
    out.list.forEach((m) => { if (m.loserId) losses[m.loserId] = (losses[m.loserId] || 0) + 1; });
    const lives = (id) => (hasLife(id) ? 2 : 1);
    state.players.forEach((p) => {
      const l = losses[p.id] || 0;
      if (p.shield && l) out.usedShield.add(p.id);
      let s = l === 0 ? 'main' : l < lives(p.id) ? 'branch' : 'out';
      if (out.champion) s = out.champion === p.id ? 'champion' : 'out';
      out.status[p.id] = s;
    });
    return out;
  }

  /** Drop saved results whose pairing no longer exists, until stable. */
  function prune(state) {
    let cur = state;
    for (;;) {
      const b = compute(cur);
      const keep = {};
      for (const m of b.list) if (m.result) keep[m.id] = m.result;
      if (Object.keys(keep).length === Object.keys(cur.results).length) return cur;
      cur = Object.assign({}, cur, { results: keep });
    }
  }

  const decided = (state) => Object.entries(state.results).filter(([, r]) => r.w).map(([id]) => id);

  /** Later decided matches that rest on this one. While any exist, it must not change. */
  function blockers(state, id) {
    const r = state.results[id];
    if (!r || !r.w) return [];
    const before = decided(state);
    const hit = new Set();
    for (const w of [null, r.w === r.a ? r.b : r.a]) {
      const next = prune(Object.assign({}, state, { results: Object.assign({}, state.results, { [id]: Object.assign({}, r, { w }) }) }));
      before.forEach((x) => { if (x !== id && !next.results[x]) hit.add(x); });
    }
    const b = compute(state);
    return b.list.filter((m) => hit.has(m.id)).map((m) => m.label);
  }

  /* Addon string: DFC1:mode:reset:players:matches:results:checksum
   *   players  name;name        in seed order, "+" prefix = protected
   *   matches  label.src.src    src is s<seed>, w<match> or l<match>, 1-based
   *   results  match.seed       winner of each decided match
   * Text is percent-encoded, so the whole string is plain ASCII. */
  const enc = (s) => encodeURIComponent(s).replace(/[!'()*~._]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  function checksum(s) {
    let h = 7;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 65521;
    return h;
  }
  function toAddon(state) {
    const b = compute(state);
    const num = new Map(b.list.map((m, i) => [m.id, i + 1]));
    const seed = new Map(state.players.map((p, i) => [p.id, i + 1]));
    const src = (s) => (s.type === 'seed' ? 's' + s.n : (s.type === 'win' ? 'w' : 'l') + num.get(s.m));
    const body = ['DFC1', state.mode === 'zac' ? 'Z' : 'D', state.reset ? 1 : 0,
      state.players.map((p) => (p.shield ? '+' : '') + enc(p.name)).join(';'),
      b.list.filter((m) => m.id !== 'GF2').map((m) => [enc(m.label), ...m.src.map(src)].join('.')).join(';'),
      b.list.filter((m) => m.winnerId).map((m) => num.get(m.id) + '.' + seed.get(m.winnerId)).join(';'),
    ].join(':');
    return body + ':' + checksum(body);
  }

  root.Engine = { MAX_PLAYERS, MAX_NAME, defaults, normalize, seedOrder, compute, prune, decided, blockers, toAddon };
})(typeof window !== 'undefined' ? window : globalThis);
