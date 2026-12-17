/* Live storage. Firebase when configured, otherwise a same-browser practice store.
 * Both expose: start(handlers), commit(fn), login(password), logout().
 * handlers: { state(raw), auth(bool), status('live'|'practice'|'offline'|'error', detail) }
 * commit(fn): fn receives the freshest raw state and returns the next state,
 * or undefined to abort. Resolves true if it was saved.
 */
(function () {
  'use strict';
  const SDK = 'https://www.gstatic.com/firebasejs/12.6.0/';

  function practiceStore() {
    const KEY = 'dfc-practice';
    let h;
    const read = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch (e) { return null; } };
    return {
      practice: true,
      async start(handlers) {
        h = handlers;
        addEventListener('storage', (e) => { if (e.key === KEY) h.state(read()); });
        h.status('practice');
        h.auth(sessionStorage.getItem('dfc-editor') === '1');
        h.state(read());
      },
      async commit(fn) {
        const next = fn(read());
        if (next === undefined) return false;
        localStorage.setItem(KEY, JSON.stringify(next));
        h.state(next);
        return true;
      },
      async login() { sessionStorage.setItem('dfc-editor', '1'); h.auth(true); },
      async logout() { sessionStorage.removeItem('dfc-editor'); h.auth(false); },
    };
  }

  function firebaseStore(cfg) {
    let auth, db, node, A, D, h;
    let connected = false;
    return {
      practice: false,
      async start(handlers) {
        h = handlers;
        try {
          const [app, a, d] = await Promise.all(
            ['firebase-app.js', 'firebase-auth.js', 'firebase-database.js'].map((f) => import(SDK + f)));
          A = a; D = d;
          const fb = app.initializeApp(cfg.firebase);
          auth = A.getAuth(fb);
          db = D.getDatabase(fb);
          node = D.ref(db, 'bracket');
        } catch (e) {
          console.error(e);
          h.status('error', 'Could not start the live connection.');
          return;
        }
        A.onAuthStateChanged(auth, (u) => h.auth(!!u && !u.isAnonymous)); // anonymous = a voter from vote.html
        D.onValue(D.ref(db, '.info/connected'), (s) => {
          connected = s.val() === true;
          h.status(connected ? 'live' : 'offline');
        });
        D.onValue(node, (s) => h.state(s.val()), (e) => {
          console.error(e);
          h.status('error', 'The database refused the read. Check the rules.');
        });
      },
      async commit(fn) {
        if (!connected) throw new Error('No connection. Nothing was saved.');
        const res = await D.runTransaction(node, (cur) => fn(cur));
        return res.committed;
      },
      login: (pw) => A.signInWithEmailAndPassword(auth, cfg.managerEmail, pw),
      logout: () => A.signOut(auth),
    };
  }

  const cfg = window.DFC_CONFIG;
  window.Store = cfg.firebase.apiKey ? firebaseStore(cfg) : practiceStore();
})();
