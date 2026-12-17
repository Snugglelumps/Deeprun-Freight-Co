/* Music and stings for the host screen, synthesized here: no audio files to
 * license or load. Sound.play(mood) loops a mood; Sound.sting() marks a change.
 * Browsers only allow sound after a click, so the page calls Sound.unlock() on one.
 */
(function () {
  'use strict';
  // root: base note in Hz. scale: semitones above it. beat: ms per tick. busy: chance of a note per tick.
  const MOODS = {
    lobby: { root: 220, scale: [0, 3, 5, 7, 10, 12], beat: 420, busy: 0.45 },
    intro: { root: 196, scale: [0, 3, 7, 8, 12], beat: 650, busy: 0.35 },
    write: { root: 262, scale: [0, 2, 4, 7, 9, 12], beat: 300, busy: 0.5 },
    vote: { root: 233, scale: [0, 1, 5, 7, 8, 12], beat: 210, busy: 0.6 },
    result: { root: 262, scale: [0, 4, 7, 12, 16], beat: 360, busy: 0.4 },
    wrap: { root: 196, scale: [0, 4, 7, 9, 12, 16], beat: 380, busy: 0.55 },
  };
  const VOLUME = 0.3;
  let ctx, out, timer, mood = null;
  let muted = localStorage.getItem('dfc-mute') === '1';

  const hz = (root, semis) => root * 2 ** (semis / 12);
  function note(freq, at, dur, vol, type) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(vol, at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g).connect(out);
    o.start(at);
    o.stop(at + dur + 0.05);
  }

  window.Sound = {
    get muted() { return muted; },
    unlock() {
      if (ctx) return;
      ctx = new AudioContext();
      out = ctx.createGain();
      out.gain.value = muted ? 0 : VOLUME;
      // A short echo makes the plain tones sound like a room.
      const echo = ctx.createDelay();
      const fade = ctx.createGain();
      echo.delayTime.value = 0.32;
      fade.gain.value = 0.35;
      out.connect(ctx.destination);
      out.connect(echo).connect(fade).connect(echo);
      fade.connect(ctx.destination);
      this.play(mood);
    },
    toggle() {
      muted = !muted;
      localStorage.setItem('dfc-mute', muted ? '1' : '0');
      if (out) out.gain.value = muted ? 0 : VOLUME;
    },
    play(name) {
      mood = name;
      clearInterval(timer);
      const m = MOODS[name];
      if (!ctx || !m) return;
      let tick = 0;
      timer = setInterval(() => {
        const at = ctx.currentTime + 0.05;
        if (tick % 8 === 0) note(m.root / 2, at, (m.beat * 8) / 1000, 0.15, 'sine');
        if (Math.random() < m.busy) note(hz(m.root, m.scale[Math.floor(Math.random() * m.scale.length)]), at, 0.5, 0.18, 'triangle');
        tick++;
      }, m.beat);
    },
    sting() {
      if (!ctx) return;
      const at = ctx.currentTime + 0.02;
      [0, 4, 7, 12].forEach((s, i) => note(hz(392, s), at + i * 0.07, 0.7, 0.22, 'triangle'));
    },
  };
})();
