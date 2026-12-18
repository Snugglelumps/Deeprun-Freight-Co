/* The doodle layer behind the stage. Anyone in the room draws on the empty
 * background and every screen shows every stroke. Ink fades out FADE_MS after
 * it was drawn, even mid-stroke, so a long line leaves a fading trail.
 * Points are stored as 0-1000 across and down the stage, so screens of
 * different shapes stretch each other's drawings. Fine for doodles.
 * A line being drawn is saved in pieces every PIECE_MS, so others see it live.
 * A saved stroke keeps its points and how long it took to draw (d, in ms);
 * other screens spread that time evenly over the points to replay the fade.
 */
(function () {
  'use strict';
  const MAX_POINTS = 300; // per saved stroke; keeps it under the rules' size limit
  const PIECE_MS = 150; // while drawing, the line is saved in pieces this often so other screens see it grow
  const FADE_MS = 5000;
  let cv, g, onStroke, onFaded;
  let strokes = {}; // id -> { c, pts: [x, y, ...], times: [ms per point] }
  let pen = null; // colour, or null while drawing is off
  let cur = null; // the stroke being drawn, same shape as a stroke
  let frame = 0;
  const dpr = () => window.devicePixelRatio || 1;

  /** Draws each segment as faded as its newer end. Returns false once all of it has faded. */
  function line(s, now) {
    g.strokeStyle = s.c;
    g.lineWidth = 4 * dpr();
    g.lineCap = g.lineJoin = 'round';
    let visible = false;
    for (let i = 1; i < s.times.length; i++) {
      const alpha = 1 - (now - s.times[i]) / FADE_MS;
      if (alpha <= 0) continue;
      visible = true;
      g.globalAlpha = Math.min(1, alpha);
      g.beginPath();
      g.moveTo((s.pts[2 * i - 2] / 1000) * cv.width, (s.pts[2 * i - 1] / 1000) * cv.height);
      g.lineTo((s.pts[2 * i] / 1000) * cv.width, (s.pts[2 * i + 1] / 1000) * cv.height);
      g.stroke();
    }
    return visible;
  }
  /** Draws everything at its current fade, and keeps going while anything is visible. */
  function draw() {
    frame = 0;
    const now = performance.now();
    g.clearRect(0, 0, cv.width, cv.height);
    let visible = !!cur;
    for (const [id, s] of Object.entries(strokes)) {
      if (line(s, now)) visible = true;
      else if (!s.gone) { s.gone = true; if (onFaded) onFaded(id); }
    }
    if (cur) line(cur, now);
    if (visible) frame = requestAnimationFrame(draw);
  }
  const redraw = () => { if (!frame) frame = requestAnimationFrame(draw); };
  function point(e) {
    const r = cv.getBoundingClientRect();
    return [Math.round(((e.clientX - r.left) / r.width) * 1000), Math.round(((e.clientY - r.top) / r.height) * 1000)];
  }
  /** Saves the stroke being drawn and keeps showing it under its new id. */
  function finish() {
    if (cur.times.length >= 2) {
      const id = onStroke({ c: cur.c, p: cur.pts.join(','), d: Math.round(cur.times.at(-1) - cur.times[0]) });
      strokes[id] = cur;
    }
    cur = null;
  }

  window.Doodle = {
    /** save({ c, p, d }) stores a finished stroke and returns its id.
     *  faded(id), if given, is called once each stroke has faded out. */
    attach(canvas, save, faded) {
      cv = canvas;
      g = cv.getContext('2d');
      onStroke = save;
      onFaded = faded;
      new ResizeObserver(() => {
        cv.width = cv.clientWidth * dpr();
        cv.height = cv.clientHeight * dpr();
        redraw();
      }).observe(cv);
      cv.addEventListener('pointerdown', (e) => {
        if (!pen) return;
        cur = { c: pen, pts: point(e), times: [performance.now()] };
        cv.setPointerCapture(e.pointerId);
        redraw();
      });
      cv.addEventListener('pointermove', (e) => {
        if (!cur) return;
        const [x, y] = point(e);
        const n = cur.pts.length;
        if (Math.abs(x - cur.pts[n - 2]) + Math.abs(y - cur.pts[n - 1]) < 5) return;
        cur.pts.push(x, y);
        cur.times.push(performance.now());
        if (cur.times.length >= MAX_POINTS || cur.times.at(-1) - cur.times[0] >= PIECE_MS) { // save this piece, carry on from its end
          const last = { c: cur.c, pts: [x, y], times: [cur.times.at(-1)] };
          finish();
          cur = last;
        }
      });
      const end = () => { if (cur) finish(); redraw(); };
      cv.addEventListener('pointerup', end);
      cv.addEventListener('pointercancel', end);
    },
    setPen(color) { pen = color; },
    /** The saved strokes from the database. */
    show(saved) {
      const now = performance.now();
      const next = {};
      for (const [id, s] of Object.entries(saved || {})) {
        if (strokes[id]) { next[id] = strokes[id]; continue; }
        const pts = s.p.split(',').map(Number);
        const n = pts.length / 2;
        const d = s.d || 0;
        // Pretend it was drawn just now, at an even pace, ending as it arrived.
        next[id] = { c: s.c, pts, times: Array.from({ length: n }, (_, k) => now - d + (n > 1 ? (d * k) / (n - 1) : 0)) };
      }
      strokes = next;
      redraw();
    },
  };
})();
