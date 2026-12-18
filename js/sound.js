/* Music and stings, on every screen. Sound.play(mood) crossfades to that
 * mood's track; the same track carries on without restarting. Sound.sting()
 * marks a step change with a short chord. Sound.setVolume(0-1) is remembered.
 * Browsers only allow sound after a click, so the page calls Sound.unlock() on one.
 * Tracks: Kevin MacLeod (incompetech.com), CC BY 4.0. Credited in vote.html.
 */
(function () {
  'use strict';
  const TRACKS = {
    lobby: 'thatched-villagers',
    intro: 'minstrel-guild',
    write: 'minstrel-guild',
    vote: 'five-armies',
    result: 'heroic-age',
    wrap: 'heroic-age',
  };
  const FADE_MS = 900;
  const stored = localStorage.getItem('dfc-volume');
  let volume = stored === null ? 0.25 : +stored;
  let ctx = null; // for the sting; made on the first click
  let track = null; // { name, audio }

  /** Moves audio.volume to `to` over FADE_MS, then calls done. */
  function fade(audio, to, done) {
    const from = audio.volume;
    const start = performance.now();
    const tick = setInterval(() => {
      const t = Math.min(1, (performance.now() - start) / FADE_MS);
      audio.volume = from + (to - from) * t;
      if (t === 1) { clearInterval(tick); if (done) done(); }
    }, 50);
  }
  function start(audio) {
    if (!ctx || !volume) return;
    audio.play().catch((e) => console.error(e));
    fade(audio, volume);
  }

  window.Sound = {
    get volume() { return volume; },
    unlock() {
      if (ctx) return;
      ctx = new AudioContext();
      if (track) start(track.audio);
    },
    setVolume(v) {
      volume = v;
      localStorage.setItem('dfc-volume', String(v));
      if (!track) return;
      track.audio.volume = v;
      if (!v) track.audio.pause();
      else if (track.audio.paused) start(track.audio);
    },
    play(mood) {
      const name = TRACKS[mood];
      if (track && track.name === name) return;
      if (track) {
        const old = track.audio;
        fade(old, 0, () => old.pause());
      }
      const audio = new Audio(`assets/music/${name}.mp3`);
      audio.loop = true;
      audio.volume = 0;
      track = { name, audio };
      start(audio);
    },
    sting() {
      if (!ctx || !volume) return;
      const at = ctx.currentTime + 0.02;
      [0, 4, 7, 12].forEach((semis, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'triangle';
        o.frequency.value = 392 * 2 ** (semis / 12);
        g.gain.setValueAtTime(0.0001, at + i * 0.07);
        g.gain.exponentialRampToValueAtTime(0.5 * volume, at + i * 0.07 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, at + i * 0.07 + 0.7);
        o.connect(g).connect(ctx.destination);
        o.start(at + i * 0.07);
        o.stop(at + i * 0.07 + 0.75);
      });
    },
  };
})();
