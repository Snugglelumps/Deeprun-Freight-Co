/* The doodle layer behind the stage. Anyone in the room draws on the empty
 * background, and every screen shows every stroke.
 * Points are stored as 0-1000 across and down the stage, so screens of
 * different shapes stretch each other's drawings. Fine for doodles.
 */
(function () {
  'use strict';
  const MAX_POINTS = 300; // per stroke; keeps each saved stroke under the rules' size limit
  let cv, g, onStroke;
  let saved = {};
  let pen = null; // colour, or null while drawing is off
  let cur = null; // the stroke being drawn: [x, y, x, y, ...]
  const dpr = () => window.devicePixelRatio || 1;

  function line(pts, color) {
    g.strokeStyle = color;
    g.lineWidth = 4 * dpr();
    g.lineCap = g.lineJoin = 'round';
    g.beginPath();
    for (let i = 0; i < pts.length; i += 2) {
      const x = (pts[i] / 1000) * cv.width;
      const y = (pts[i + 1] / 1000) * cv.height;
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.stroke();
  }
  function redraw() {
    g.clearRect(0, 0, cv.width, cv.height);
    for (const s of Object.values(saved)) line(s.p.split(',').map(Number), s.c);
    if (cur) line(cur, pen);
  }
  function point(e) {
    const r = cv.getBoundingClientRect();
    return [Math.round(((e.clientX - r.left) / r.width) * 1000), Math.round(((e.clientY - r.top) / r.height) * 1000)];
  }

  window.Doodle = {
    /** save({ c, p }) is called with each finished stroke. */
    attach(canvas, save) {
      cv = canvas;
      g = cv.getContext('2d');
      onStroke = save;
      new ResizeObserver(() => {
        cv.width = cv.clientWidth * dpr();
        cv.height = cv.clientHeight * dpr();
        redraw();
      }).observe(cv);
      cv.addEventListener('pointerdown', (e) => {
        if (!pen) return;
        cur = point(e);
        cv.setPointerCapture(e.pointerId);
      });
      cv.addEventListener('pointermove', (e) => {
        if (!cur || cur.length >= MAX_POINTS * 2) return;
        const [x, y] = point(e);
        const n = cur.length;
        if (Math.abs(x - cur[n - 2]) + Math.abs(y - cur[n - 1]) < 5) return;
        cur.push(x, y);
        line(cur.slice(-4), pen);
      });
      const end = () => {
        if (cur && cur.length >= 4) onStroke({ c: pen, p: cur.join(',') });
        cur = null;
      };
      cv.addEventListener('pointerup', end);
      cv.addEventListener('pointercancel', end);
    },
    setPen(color) { pen = color; },
    show(strokes) {
      saved = strokes || {};
      redraw();
    },
  };
})();
