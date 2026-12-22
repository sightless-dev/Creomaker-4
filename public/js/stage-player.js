/* Plays the whole result without rendering it: intro, pieces of the clip at their speed, tails and music.
   A few <video> elements take turns; the next piece is opened and wound to its place before the current one ends. */
(() => {
  'use strict';
  const T = window.CreoTimeline;
  const LEAD = .12, POOL = 4;
  const clamp = (v, min, max) => Math.min(Math.max(v, min), max);

  /* Sound louder than recorded needs Web Audio; everything else uses the element's own volume, so playback never
     depends on an audio context. */
  let context = null;
  const gains = new WeakMap();
  function loudness(element, value) {
    const level = Math.max(0, value);
    if (level > 1 && !gains.has(element)) {
      try {
        context ??= new AudioContext();
        const gain = context.createGain();
        context.createMediaElementSource(element).connect(gain).connect(context.destination);
        gains.set(element, gain);
      } catch { /* stays at 100 % */ }
    }
    const gain = gains.get(element);
    if (gain) { element.volume = 1; gain.gain.value = level; if (context.state === 'suspended') context.resume().catch(() => {}); }
    else element.volume = Math.min(1, level);
  }

  class StagePlayer {
    /** url(id) gives the address of a playable file; onBroken(id) is told when a file cannot be decoded here. */
    constructor({ url, onFrame, onTime, onState, onBroken }) {
      Object.assign(this, { url, onFrame, onTime, onState, onBroken });
      this.slots = []; this.tracks = [];
      this.plan = { items: [], total: 0, mainAt: 0, mainEnd: 0, tailSeconds: 0, fade: 0 };
      this.clip = null; this.time = 0; this.index = 0; this.playing = false;
      this.current = null; this.next = null; this.volume = 1;
      this.tick = this.tick.bind(this);
    }

    /* ---------- What to play ---------- */

    /** clip: id of the main file. The position is kept unless `time` is given. */
    load(plan, clip, time = this.time) {
      const changed = this.clip !== clip;
      this.plan = plan; this.clip = clip; this.next = null;
      if (changed) this.pause();
      this.seek(clamp(time, 0, plan.total));
    }
    /** Background tracks: [{key, id, volume (1 = as recorded), from, to, fadeOut}] in seconds of the result. */
    setSound({ volume = 1, tracks = [] }) {
      this.volume = volume;
      const old = new Map(this.tracks.map(t => [t.key, t]));
      this.tracks = tracks.map(track => {
        const known = old.get(track.key);
        old.delete(track.key);
        if (known) return Object.assign(known, track);
        const audio = new Audio();
        audio.preload = 'auto'; audio.loop = true; audio.src = this.url(track.id);
        return { ...track, audio };
      });
      for (const gone of old.values()) release(gone.audio);
      this.applySound();
    }
    /** Opens a file again, e.g. after a light copy of it became available. */
    reopen(id) {
      for (const slot of this.slots) if (slot.id === id) { slot.id = null; if (slot === this.current) this.seek(this.time); }
    }
    stop() {
      this.pause();
      for (const slot of this.slots) release(slot.video);
      for (const track of this.tracks) release(track.audio);
      Object.assign(this, { slots: [], tracks: [], current: null, next: null, clip: null, time: 0, plan: { items: [], total: 0, mainAt: 0, mainEnd: 0, tailSeconds: 0, fade: 0 } });
    }

    /* ---------- Video elements ---------- */

    mediaOf(item) { return item.kind === 'main' ? this.clip : item.id; }
    /** An element with this file, other than `busy`; opens the file in the longest unused one if needed. */
    slotFor(id, busy) {
      let slot = this.slots.find(s => s.id === id && s !== busy);
      if (!slot) {
        slot = this.slots.find(s => !s.id && s !== busy);
        if (!slot && this.slots.length < POOL) this.slots.push(slot = this.createSlot());
        slot ??= this.slots.filter(s => s !== busy && s !== this.current).sort((a, b) => a.used - b.used)[0];
        slot.id = id; slot.wanted = null; slot.seeking = false; slot.broken = false;
        slot.video.src = this.url(id);
        slot.video.load();
      }
      slot.used = performance.now();
      return slot;
    }
    createSlot() {
      const video = document.createElement('video');
      video.playsInline = true; video.preload = 'auto'; video.disablePictureInPicture = true;
      video.preservesPitch = true;
      const slot = { video, id: null, wanted: null, seeking: false, broken: false, used: 0 };
      const broken = () => { if (!slot.id || !video.getAttribute('src')) return; slot.broken = true; if (slot === this.current) this.pause(); this.onBroken?.(slot.id); };
      // A file with a readable sound track but an unknown picture codec opens without an error, just without a picture.
      video.addEventListener('loadedmetadata', () => { if (video.videoWidth) this.wind(slot); else broken(); });
      video.addEventListener('loadeddata', () => { if (slot === this.current && !slot.seeking) this.onFrame?.(); });
      video.addEventListener('seeked', () => { slot.seeking = false; if (slot === this.current && slot.wanted == null) this.onFrame?.(); this.wind(slot); });
      video.addEventListener('error', broken);
      return slot;
    }
    /** Winds an element to the last wanted moment; positions asked for while it is busy are skipped, not queued. */
    wind(slot) {
      if (slot.wanted == null || slot.seeking || slot.video.readyState < 1) return;
      const t = slot.wanted; slot.wanted = null;
      if (Math.abs(slot.video.currentTime - t) < 5e-4) { if (slot === this.current && slot.video.readyState >= 2) this.onFrame?.(); return; }
      slot.seeking = true;
      slot.video.currentTime = t;
    }

    /* ---------- Position ---------- */

    get item() { return this.plan.items[this.index] || null; }
    get busy() { return this.playing || !!this.current?.seeking; }
    get picture() { return this.current && this.current.video.readyState >= 2 ? this.current.video : null; }
    /** Moves to a moment of the result. */
    seek(t) {
      const at = T.itemAt(this.plan, clamp(t, 0, this.plan.total));
      this.time = clamp(t, 0, this.plan.total);
      if (!at) return;
      const { item, source, i } = at, slot = this.slotFor(this.mediaOf(item), null);
      this.index = i; this.next = null;
      // Also the element that was already running in silence for the next join.
      for (const other of this.slots) if (other !== slot) other.video.pause();
      this.current = slot;
      this.watch(slot);
      // A millisecond inside the frame: a time exactly on its border may show the previous one.
      slot.wanted = Math.min(Math.max(0, (slot.video.duration || Infinity) - .02), source + .001);
      slot.video.playbackRate = item.speed;
      this.wind(slot);
      if (this.playing) this.start(slot);
      this.applySound();
      this.onTime?.(this.time);
    }

    /* ---------- Playback ---------- */

    play() {
      if (this.playing || !this.item) return;
      if (this.time >= this.plan.total - .05) this.seek(0);
      if (this.current?.broken) return;
      this.playing = true;
      this.start(this.current);
      this.onState?.(true);
      cancelAnimationFrame(this.raf);
      this.raf = requestAnimationFrame(this.tick);
      this.watch(this.current);
    }
    pause() {
      if (!this.playing) return;
      this.playing = false;
      cancelAnimationFrame(this.raf);
      for (const slot of this.slots) slot.video.pause();
      this.next = null;
      this.applySound();
      this.onState?.(false);
      this.onTime?.(this.time);
    }
    toggle() { if (this.playing) this.pause(); else this.play(); }
    start(slot) {
      this.applySound();
      slot.video.play().catch(error => { if (error.name !== 'AbortError' && slot === this.current && this.playing) this.pause(); });
    }
    /** Draws exactly when the element shows a new frame. After a seek too: «seeked» may come a moment before the new
        picture, and drawing only then would now and then leave the old one on the screen. */
    watch(slot) {
      if (slot.watching || !slot.video.requestVideoFrameCallback) return;
      slot.watching = true;
      slot.video.requestVideoFrameCallback(() => {
        slot.watching = false;
        if (slot !== this.current) return;
        this.onFrame?.();
        this.watch(slot);
      });
    }
    tick() {
      if (!this.playing) return;
      const item = this.item, slot = this.current, video = slot.video;
      if (!video.seeking && !slot.seeking && video.readyState >= 2) {
        const local = (video.currentTime - item.from) / item.speed, left = item.length - local, following = this.plan.items[this.index + 1];
        this.time = item.at + clamp(local, 0, item.length);
        if (following && left < 1.5) this.prepare(following, slot, left);
        if (left <= .004 || video.ended) { if (following) this.advance(following); else { this.time = this.plan.total; this.pause(); return; } }
      }
      this.applySound();
      this.onTime?.(this.time);
      this.watch(this.current);
      this.raf = requestAnimationFrame(this.tick);
    }
    /** Opens the following item early and lets it run in silence for a moment, so the switch has no pause. */
    prepare(item, slot, left) {
      const same = this.mediaOf(item) === slot.id && Math.abs(this.item.to - item.from) < .002;
      if (!this.next) {
        // An uncut join of the same file simply plays on.
        if (same && this.item.speed === item.speed) { this.next = { slot, joined: true }; return; }
        const ready = this.slotFor(this.mediaOf(item), slot), lead = Math.min(LEAD, item.from / item.speed);
        ready.video.playbackRate = item.speed; ready.video.volume = 0; ready.wanted = item.from - lead * item.speed + .001;
        this.wind(ready);
        this.next = { slot: ready, lead: Math.max(lead, .02), running: false };
      }
      if (!this.next.joined && !this.next.running && left <= this.next.lead) { this.next.running = true; this.next.slot.video.play().catch(() => {}); }
    }
    advance(item) {
      const next = this.next || { slot: this.slotFor(this.mediaOf(item), this.current) }, previous = this.current;
      this.index++; this.next = null; this.current = next.slot; this.time = item.at;
      if (next.joined) return;
      previous.video.pause();
      if (!next.running) { next.slot.video.playbackRate = item.speed; next.slot.wanted ??= item.from + .001; this.wind(next.slot); this.start(next.slot); }
    }

    /* ---------- Sound ---------- */

    /** How much of the closing fade has passed: 0 is a clear picture, 1 is black. */
    dim(t = this.time) {
      const { fade, mainEnd } = this.plan;
      return fade > 0 && t < mainEnd ? clamp((t - (mainEnd - fade)) / fade, 0, 1) : 0;
    }
    applySound() {
      const item = this.item, t = this.time;
      if (item && this.current) loudness(this.current.video, item.kind === 'main' ? this.volume * (1 - this.dim(t)) : 1);
      const running = this.playing && this.current && !this.current.video.seeking && this.current.video.readyState >= 2;
      for (const track of this.tracks) {
        const { audio } = track, active = running && t >= track.from && t < track.to - .01;
        if (!active) { if (!audio.paused) audio.pause(); continue; }
        const length = audio.duration, passed = t - track.from, want = length > 0 && Number.isFinite(length) ? passed % length : passed;
        const off = Math.abs(audio.currentTime - want);
        if (off > .15 && !(length > 0 && off > length - .15)) audio.currentTime = want;
        const fade = track.fadeOut > 0 ? clamp((track.to - t) / track.fadeOut, 0, 1) : 1;
        loudness(audio, track.volume * fade);
        if (audio.paused) audio.play().catch(() => {});
      }
    }
  }

  function release(element) {
    element.pause();
    element.removeAttribute('src');
    element.load();
  }
  window.CreoStagePlayer = StagePlayer;
})();
