/* Music, on every screen. Sound.play(name) crossfades to that track; the same
 * track carries on without restarting. Sound.setVolume(0-1) is remembered.
 * Browsers only allow sound after a click, so the page calls Sound.unlock() on one.
 * Tracks: Kevin MacLeod (incompetech.com), CC BY 4.0. Credited in vote.html.
 */
(function () {
  'use strict';
  const FADE_MS = 1500;
  const stored = localStorage.getItem('dfc-volume');
  let volume = stored === null ? 0.25 : +stored;
  let unlocked = false;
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
    if (!unlocked || !volume) return;
    audio.play().catch((e) => console.error(e));
    fade(audio, volume);
  }

  window.Sound = {
    // The rotation, calm first. The page picks one per character.
    PLAYLIST: ['thatched-villagers', 'minstrel-guild', 'teller-of-the-tales', 'folk-round', 'achaidh-cheide',
      'master-of-the-feast', 'celtic-impulse', 'five-armies', 'crusade', 'heroic-age'],
    get volume() { return volume; },
    unlock() {
      if (unlocked) return;
      unlocked = true;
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
    play(name) {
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
  };
})();
