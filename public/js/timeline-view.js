/* The montage strip under the viewer: text, picture (intro, pieces of the clip, tails) and sound.
   It draws the plan it is given and reports what the user does; the edit itself lives in editor.js. */
(() => {
  'use strict';
  const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
  const clock = t => { const s = Math.max(0, t), m = Math.floor(s / 60); return m + ':' + String(Math.floor(s % 60)).padStart(2, '0'); };
  const exact = t => { const s = Math.max(0, t), m = Math.floor(s / 60); return m + ':' + (s % 60).toFixed(1).padStart(4, '0').replace('.', ','); };
  const PAD = 12, CLIP_H = 50, LANE_H = 24, LABEL = 42;

  /* ---------- Small frames for the strip, taken from the files one by one in the background ---------- */
  class Filmstrips {
    constructor({ url, poster, busy, onTile }) { this.url = url; this.poster = poster; this.occupied = busy; this.onTile = onTile; this.items = new Map(); this.queue = []; this.busy = false; }
    get(id) { return this.items.get(id); }
    /** Asks for `count` evenly spaced frames; frames already there are reused, the rest come coarse to fine. */
    want(id, duration, count) {
      let strip = this.items.get(id);
      if (!strip) {
        this.items.set(id, strip = { id, duration, aspect: 0, tiles: [], asked: new Set(), failed: false });
        if (this.items.size > 40) this.items.delete(this.items.keys().next().value);
      }
      if (strip.failed || !(duration > 0)) return strip;
      const step = duration / count, order = [];
      for (let stride = 1 << Math.ceil(Math.log2(count)), seen = new Set(); stride >= 1; stride >>= 1) for (let i = 0; i < count; i += stride) if (!seen.has(i)) { seen.add(i); order.push(i); }
      for (const i of order) {
        const time = Math.min(duration - .05, (i + .5) * step), near = [...strip.asked].some(t => Math.abs(t - time) < step * .45);
        if (!near) { strip.asked.add(time); this.queue.push({ strip, time: Math.max(0, time) }); }
      }
      this.pump();
      return strip;
    }
    /** Clips opened last are served first. */
    focus(id) { this.queue.sort((a, b) => (b.strip.id === id) - (a.strip.id === id)); }
    forget(id) { this.items.delete(id); this.queue = this.queue.filter(job => job.strip.id !== id); }
    clear() { this.items.clear(); this.queue.length = 0; }
    async pump() {
      if (this.busy) return;
      this.busy = true;
      const video = document.createElement('video');
      video.muted = true; video.preload = 'auto'; video.playsInline = true;
      let open = null;
      const wait = (event, start) => new Promise((resolve, reject) => {
        const done = error => { clearTimeout(timer); video.removeEventListener(event, ok); video.removeEventListener('error', bad); error ? reject(error) : resolve(); };
        const ok = () => done(), bad = () => done(Error('decode')), timer = setTimeout(() => done(Error('timeout')), 8000);
        video.addEventListener(event, ok); video.addEventListener('error', bad); start();
      });
      while (this.queue.length) {
        const { strip, time } = this.queue.shift();
        if (strip.failed || this.items.get(strip.id) !== strip) continue;
        try {
          if (open !== strip.id) { open = strip.id; await wait('loadeddata', () => { video.src = this.url(strip.id); video.load(); }); }
          if (Math.abs(video.currentTime - time) > .01) {
            // «seeked» may come a moment before the new picture; a tile must not repeat the previous one.
            const picture = new Promise(resolve => { if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(resolve); else resolve(); });
            await wait('seeked', () => { video.currentTime = Math.min(time, Math.max(0, video.duration - .05)); });
            await Promise.race([picture, new Promise(resolve => setTimeout(resolve, 150))]);
          }
          const height = Math.round(CLIP_H * Math.min(2, window.devicePixelRatio || 1)), aspect = video.videoWidth / video.videoHeight || 1;
          const tile = document.createElement('canvas');
          tile.height = height; tile.width = Math.max(8, Math.round(height * aspect));
          tile.getContext('2d').drawImage(video, 0, 0, tile.width, tile.height);
          strip.aspect = aspect;
          strip.tiles.push({ time, tile });
          this.onTile?.(strip.id);
        } catch { strip.failed = true; open = null; }
        // Playback and seeking go first: both need the same decoder.
        await new Promise(resolve => (window.requestIdleCallback || setTimeout)(resolve, { timeout: 120 }));
        for (let i = 0; i < 12 && this.occupied?.(); i++) await new Promise(resolve => setTimeout(resolve, 100));
      }
      video.removeAttribute('src'); video.load();
      this.busy = false;
    }
    nearest(strip, time) {
      let best = null, distance = Infinity;
      for (const t of strip.tiles) { const d = Math.abs(t.time - time); if (d < distance) { best = t; distance = d; } }
      return best?.tile || this.poster?.(strip.id);
    }
  }

  /* ---------- The strip ---------- */
  class TimelineView {
    constructor(root, host) {
      this.root = root; this.host = host; this.zoom = 1; this.time = 0; this.drag = null; this.shift = null; this.lock = 0; this.nodes = new Map();
      this.state = { plan: { items: [], total: 0, mainAt: 0, mainEnd: 0, tailSeconds: 0, pieces: [] }, texts: [], sounds: [], editable: false, selection: null, clip: null };
      root.classList.add('tl');
      root.innerHTML = '<div class="tl-scroll" tabindex="-1"><div class="tl-body"><div class="tl-ruler" role="slider" tabindex="0" aria-label="Позиция просмотра" aria-valuemin="0"></div>'
        + '<div class="tl-lane tl-texts"></div><div class="tl-lane tl-clips"><div class="tl-insert" hidden></div></div><div class="tl-lane tl-sounds"></div>'
        + '<div class="tl-head"><i></i></div></div></div>';
      const find = name => root.querySelector('.tl-' + name);
      Object.assign(this, { scroll: find('scroll'), body: find('body'), ruler: find('ruler'), texts: find('texts'), clips: find('clips'), sounds: find('sounds'), insert: find('insert'), head: find('head') });
      this.scroll.addEventListener('pointerdown', e => this.down(e));
      this.scroll.addEventListener('pointermove', e => this.move(e));
      this.scroll.addEventListener('pointerup', e => this.up(e, false));
      this.scroll.addEventListener('pointercancel', e => this.up(e, true));
      this.scroll.addEventListener('dblclick', e => { const text = e.target.closest('[data-text]'); if (text) host.onOpen('text', text.dataset.text); });
      this.scroll.addEventListener('wheel', e => this.wheel(e), { passive: false });
      this.scroll.addEventListener('scroll', () => this.drawRuler());
      root.addEventListener('keydown', e => this.key(e));
      root.addEventListener('focusin', e => this.focused(e));
      new ResizeObserver(() => this.refresh()).observe(root);
    }

    update(state) { this.state = { ...this.state, ...state }; this.refresh(); }
    refresh() { if (this.root.clientWidth < 40) return; this.layout(); this.draw(); }

    /* ---------- Time and pixels ----------
       Intro and clip share one scale. Tails can be minutes long, so they get a narrow block at the end
       instead of squeezing the clip into a corner. */
    layout() {
      const { plan } = this.state, width = Math.max(80, this.root.clientWidth - PAD * 2), main = Math.max(.05, plan.mainEnd);
      this.tailWidth = plan.tailSeconds > 0 ? clamp(width * plan.tailSeconds / plan.total, 72, width * .24) : 0;
      this.fit = (width - this.tailWidth) / main;
      this.scale = this.lock || this.fit * this.zoom;
      this.width = main * this.scale + this.tailWidth;
    }
    x(t) {
      const { plan } = this.state;
      return PAD + (t <= plan.mainEnd || !this.tailWidth ? t * this.scale : plan.mainEnd * this.scale + (t - plan.mainEnd) / plan.tailSeconds * this.tailWidth);
    }
    t(x) {
      const { plan } = this.state, inner = x - PAD, edge = plan.mainEnd * this.scale;
      return clamp(inner <= edge || !this.tailWidth ? inner / this.scale : plan.mainEnd + (inner - edge) / this.tailWidth * plan.tailSeconds, 0, plan.total);
    }
    pointer(e) { return e.clientX - this.scroll.getBoundingClientRect().left + this.scroll.scrollLeft; }
    setZoom(zoom, anchor = this.time) {
      const before = this.x(anchor) - this.scroll.scrollLeft;
      this.zoom = clamp(zoom, 1, Math.max(1, 260 / (this.fit || 1)));
      this.refresh();
      this.scroll.scrollLeft = this.x(anchor) - before;
      this.host.onZoom?.(this.zoom);
    }

    /* ---------- Drawing ---------- */
    draw() {
      const { plan, texts, sounds, selection, editable, clip } = this.state, used = new Set();
      this.root.classList.toggle('is-dragging', !!this.drag?.active);
      this.body.style.width = this.width + PAD * 2 + 'px';
      this.drawRuler();
      const place = (node, from, to) => { node.style.left = this.x(from) + 'px'; node.style.width = Math.max(2, this.x(to) - this.x(from) - 2) + 'px'; };
      const node = (key, parent, build) => {
        let el = this.nodes.get(key);
        if (!el) { el = build(); this.nodes.set(key, el); parent.append(el); }
        used.add(key);
        return el;
      };

      let tail = null;
      for (const item of plan.items) {
        if (item.kind === 'tail') { tail ??= { at: item.at, items: [] }; tail.items.push(item); continue; }
        const main = item.kind === 'main', el = node(item.kind + item.index, this.clips, () => this.clipNode(item));
        place(el, item.at, item.at + item.length);
        if (this.shift && main && item.index >= this.shift.index) el.style.left = this.x(item.at) + this.shift.pixels + 'px';
        if (!main) { this.paintClip(el, item.id, [item], false); continue; }
        const picked = editable && selection?.type === 'piece' && selection.index === item.index, single = plan.pieces.length === 1;
        el.classList.toggle('is-selected', picked);
        el.classList.toggle('has-edges', editable && (picked || single));
        el.classList.toggle('is-locked', !editable);
        el.tabIndex = editable ? 0 : -1;
        el.setAttribute('aria-pressed', String(picked));
        el.setAttribute('aria-label', (plan.pieces.length > 1 ? 'Фрагмент ' + (item.index + 1) : 'Ролик') + ', ' + exact(item.length) + (item.speed !== 1 ? ', скорость ' + String(item.speed).replace('.', ',') + '×' : ''));
        const badge = el.querySelector('.tl-badge');
        badge.hidden = this.x(item.at + item.length) - this.x(item.at) < 58;
        badge.textContent = [item.speed !== 1 ? String(Math.round(item.speed * 100) / 100).replace('.', ',') + '×' : '', plan.pieces.length > 1 || picked ? exact(item.length) : ''].filter(Boolean).join(' · ');
        for (const edge of el.querySelectorAll('[data-edge]')) {
          const value = edge.dataset.edge === 'start' ? item.from : item.to;
          edge.setAttribute('aria-valuemin', '0'); edge.setAttribute('aria-valuemax', String(Math.round(clip.duration * 100) / 100));
          edge.setAttribute('aria-valuenow', String(Math.round(value * 100) / 100)); edge.setAttribute('aria-valuetext', exact(value));
          edge.tabIndex = editable && (picked || single) ? 0 : -1;
        }
        this.paintClip(el, clip.id, [item], true);
      }
      if (tail) {
        const el = node('tails', this.clips, () => { const n = document.createElement('div'); n.className = 'tl-clip is-tail'; n.innerHTML = '<canvas></canvas><span class="tl-badge"></span>'; return n; });
        place(el, tail.at, plan.total);
        el.querySelector('.tl-badge').textContent = 'Хвосты · ' + clock(plan.tailSeconds);
        this.paintClip(el, null, tail.items, false);
      }

      // Texts that overlap in time stand under each other.
      const lanes = [];
      for (const text of texts) {
        const from = plan.mainAt + text.start, to = Math.min(plan.mainEnd, plan.mainAt + text.end);
        let lane = lanes.findIndex(end => end <= from + .01);
        if (lane < 0) lane = lanes.push(0) - 1;
        lanes[lane] = to;
        const el = node('text' + text.id, this.texts, () => { const n = document.createElement('div'); n.className = 'tl-text'; n.dataset.text = text.id; n.tabIndex = 0; n.setAttribute('role', 'button'); n.innerHTML = '<i class="tl-edge" data-edge="start"></i><span></span><i class="tl-edge" data-edge="end"></i>'; return n; });
        el.querySelector('span').textContent = text.text.replace(/\s+/g, ' ').trim() || 'Текст';
        el.style.top = lane * LANE_H + 'px';
        el.classList.toggle('is-selected', selection?.type === 'text' && selection.id === text.id);
        el.setAttribute('aria-label', 'Надпись «' + text.text.trim() + '», ' + exact(text.start) + '–' + exact(text.end));
        place(el, from, Math.max(from + .05, to));
      }
      this.texts.style.height = Math.min(3, lanes.length) * LANE_H + 'px';
      this.texts.hidden = !lanes.length;

      sounds.forEach((sound, i) => {
        const el = node('sound' + i, this.sounds, () => { const n = document.createElement('button'); n.type = 'button'; n.className = 'tl-sound'; n.dataset.open = 'sound'; n.innerHTML = '<canvas></canvas><span></span>'; return n; });
        el.querySelector('span').textContent = sound.name; el.title = sound.title || sound.name;
        place(el, sound.from, sound.to);
        this.paintSound(el, sound);
      });
      this.sounds.hidden = !sounds.length;

      for (const [key, el] of this.nodes) if (!used.has(key)) { el.remove(); this.nodes.delete(key); }
      this.setTime(this.time);
    }

    clipNode(item) {
      const el = document.createElement('div'), main = item.kind === 'main';
      el.className = 'tl-clip is-' + item.kind;
      el.innerHTML = '<canvas></canvas><span class="tl-badge">' + (main ? '' : 'Вставка') + '</span>'
        + (main ? '<i class="tl-edge" data-edge="start" role="slider" aria-label="Начало фрагмента"></i><i class="tl-edge" data-edge="end" role="slider" aria-label="Конец фрагмента"></i>' : '');
      if (main) { el.dataset.piece = item.index; el.setAttribute('role', 'button'); }
      return el;
    }

    /** A number stands to the right of its mark, so the playhead at the start covers the mark and not the number. The
        marks end with the clip: the tails after it are drawn shorter than they are. */
    drawRuler() {
      const { plan } = this.state, step = [.1, .2, .5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(s => s * this.scale >= 58) || 900;
      const marks = [], from = Math.max(0, this.t(this.scroll.scrollLeft - 200)), to = Math.min(plan.mainEnd, this.t(this.scroll.scrollLeft + this.root.clientWidth + 200));
      for (let i = Math.floor(from / step); i * step <= to + 1e-6; i++) if (this.x(i * step) < this.x(plan.mainEnd) - LABEL || !this.tailWidth) marks.push([i * step, step < 1 ? exact(i * step) : clock(i * step)]);
      if (this.tailWidth) marks.push([plan.mainEnd, clock(plan.mainEnd)]);
      this.ruler.style.setProperty('--ticks', plan.mainEnd * this.scale + 1 + 'px');
      const key = marks.map(m => this.x(m[0]).toFixed(1) + m[1]).join('|');
      if (key === this.rulerKey) return;
      this.rulerKey = key;
      this.ruler.replaceChildren(...marks.map(([t, label]) => { const el = document.createElement('span'); el.style.left = this.x(t) + 'px'; if (this.x(t) + LABEL <= PAD * 2 + this.width) el.textContent = label; return el; }));
      this.ruler.style.setProperty('--tick', step * this.scale / 5 + 'px');
    }

    /** Frames along the clip; `items` holds one piece, or all tails for the block at the end. */
    paintClip(el, id, items, wave) {
      const canvas = el.querySelector('canvas'), dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.min(6000, Math.max(2, parseFloat(el.style.width) || 2)), height = CLIP_H, { strips } = this.host;
      const seconds = items.reduce((sum, item) => sum + item.length, 0), parts = items.length > 1 ? items : [items[0]];
      const plan = [];
      let left = 0;
      for (const item of parts) {
        const file = id || item.id, w = width * item.length / seconds, duration = this.host.durationOf(file);
        const strip = strips.want(file, duration, items.length > 1 ? 1 : this.state.clip?.id === file ? this.tileCount(duration) : 4);
        plan.push({ item, strip, left, w }); left += w;
      }
      const look = plan.map(p => p.strip.id + (p.strip.tiles.length || (strips.poster?.(p.strip.id) ? 'poster' : 0)) + p.item.from.toFixed(2) + p.item.to.toFixed(2)).join() + width.toFixed(0) + dpr + (wave ? this.host.waves(id)?.peaks?.length || 0 : '');
      if (el.look === look) return;
      el.look = look;
      canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
      const ctx = canvas.getContext('2d');
      ctx.scale(dpr, dpr);
      for (const { item, strip, left: x0, w } of plan) {
        // Until the first frame is ready, the picture from the media list stands in for it.
        const poster = strip.tiles.length ? null : strips.poster?.(strip.id);
        if (strip.tiles.length || poster) {
          const tw = Math.max(10, height * (strip.aspect || poster.naturalWidth / poster.naturalHeight));
          ctx.save(); ctx.beginPath(); ctx.rect(x0, 0, w - (plan.length > 1 ? 1 : 0), height); ctx.clip();
          for (let x = 0; x < w; x += tw) {
            const tile = strips.nearest(strip, item.from + Math.min(1, (x + tw / 2) / w) * (item.to - item.from));
            if (tile) ctx.drawImage(tile, x0 + x, 0, tw, height);
          }
          ctx.restore();
        }
      }
      const data = wave && this.host.waves(id);
      if (data?.peaks?.length) {
        const item = items[0], loudest = Math.max(20, ...data.peaks), base = height - 1;
        const shade = ctx.createLinearGradient(0, height - 20, 0, height);
        shade.addColorStop(0, 'rgba(0,0,0,0)'); shade.addColorStop(1, 'rgba(0,0,0,.6)');
        ctx.fillStyle = shade; ctx.fillRect(0, height - 20, width, 20);
        ctx.fillStyle = 'rgba(255,255,255,.72)';
        for (let x = 1; x < width; x += 3) {
          const peak = this.peak(data, item.from + x / width * (item.to - item.from), 3 / width * (item.to - item.from));
          const h = Math.max(1, peak / loudest * 14);
          ctx.fillRect(x, base - h, 2, h);
        }
      }
    }
    tileCount(duration) {
      const strip = this.host.strips.get(this.state.clip?.id), tile = CLIP_H * (strip?.aspect || .7);
      return clamp(Math.ceil(duration * this.scale / tile), 6, 48);
    }
    peak(wave, t, span) {
      const a = Math.floor(t * wave.rate), b = Math.max(a + 1, Math.ceil((t + span) * wave.rate));
      let max = 0;
      for (let i = a; i < b; i++) if (wave.peaks[i] > max) max = wave.peaks[i];
      return max;
    }
    paintSound(el, sound) {
      const canvas = el.querySelector('canvas'), dpr = Math.min(2, window.devicePixelRatio || 1), width = Math.min(6000, parseFloat(el.style.width) || 2), height = 20, wave = this.host.waves(sound.id);
      const look = [sound.id, width.toFixed(0), dpr, wave?.peaks?.length || 0, sound.from, sound.to].join();
      if (el.look === look) return;
      el.look = look;
      canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
      if (!wave?.peaks?.length) return;
      const ctx = canvas.getContext('2d'), loudest = Math.max(10, ...wave.peaks), color = getComputedStyle(el).getPropertyValue('--wave') || '#fff';
      ctx.scale(dpr, dpr); ctx.fillStyle = color;
      const start = this.x(sound.from);
      for (let x = 1; x < width; x += 3) {
        const t = this.t(start + x) - sound.from, h = Math.max(1, this.peak(wave, t % wave.duration, .05) / loudest * (height - 4));
        ctx.fillRect(x, (height - h) / 2, 2, h);
      }
    }

    /** Moves the playhead; while playing, a zoomed strip follows it. */
    setTime(t, follow = false) {
      this.time = t;
      const x = this.x(t), { scroll } = this;
      this.head.style.transform = `translateX(${x}px)`;
      this.ruler.setAttribute('aria-valuemax', String(Math.round(this.state.plan.total * 10) / 10));
      this.ruler.setAttribute('aria-valuenow', String(Math.round(t * 10) / 10));
      this.ruler.setAttribute('aria-valuetext', exact(t));
      if (follow && (x < scroll.scrollLeft + PAD || x > scroll.scrollLeft + scroll.clientWidth - 40)) scroll.scrollLeft = x - scroll.clientWidth * .2;
    }

    /* ---------- Pointer ---------- */
    down(e) {
      if (e.button !== 0 || !this.state.plan.total) return;
      const edge = e.target.closest('[data-edge]'), piece = e.target.closest('[data-piece]'), text = e.target.closest('[data-text]'), { editable, plan } = this.state;
      if (e.target.closest('[data-open]')) return;
      e.preventDefault();
      this.scroll.setPointerCapture(e.pointerId);
      const base = { x: this.pointer(e), active: false };
      if (text) {
        this.host.onSelect({ type: 'text', id: text.dataset.text });
        this.drag = { ...base, type: edge ? 'text-edge' : 'text', id: text.dataset.text, side: edge?.dataset.edge };
      } else if (piece && editable) {
        const index = Number(piece.dataset.piece);
        if (edge) { this.drag = { ...base, type: 'edge', index, side: edge.dataset.edge, piece: plan.pieces[index], active: true }; this.lock = this.scale; this.host.onEdge(this.drag, 0, 'start'); }
        else this.drag = { ...base, type: 'press', index, node: piece };
      } else this.startScrub(base);
      if (this.drag.active) this.root.classList.add('is-dragging');
    }
    startScrub(base) {
      this.drag = { ...base, type: 'scrub', active: true };
      this.root.classList.add('is-scrubbing');
      this.host.onSeek(this.t(base.x), 'start');
    }
    move(e) {
      const d = this.drag;
      if (!d) return;
      const x = this.pointer(e), dx = x - d.x;
      if (!d.active) {
        if (Math.abs(dx) < 5) return;
        d.active = true;
        // One uncut clip has nowhere to go, so pulling it looks through it instead.
        if (d.type === 'press') { if (this.state.plan.pieces.length > 1) { d.type = 'reorder'; this.root.classList.add('is-dragging'); d.node.classList.add('is-moving'); } else { this.startScrub({ x: d.x }); } }
        else this.host.onText(d, 0, 'start');
      }
      if (this.drag.type === 'scrub') this.host.onSeek(this.t(x), 'move');
      else if (d.type === 'edge') this.host.onEdge(d, dx / this.scale * d.piece.speed, 'move');
      else if (d.type === 'reorder') this.previewMove(d, x, dx);
      else this.host.onText(d, dx / this.scale, 'move');
    }
    up(e, cancelled) {
      const d = this.drag;
      if (!d) return;
      this.drag = null;
      this.root.classList.remove('is-dragging', 'is-scrubbing');
      const x = this.pointer(e);
      if (d.type === 'press') { this.host.onSelect({ type: 'piece', index: d.index }); this.host.onSeek(this.t(x), 'start'); this.host.onSeek(this.t(x), 'end'); }
      else if (d.type === 'scrub') this.host.onSeek(this.t(x), 'end');
      else if (d.type === 'edge') { this.shift = null; this.lock = 0; this.host.onEdge(d, (x - d.x) / this.scale * d.piece.speed, cancelled ? 'cancel' : 'end'); }
      else if (d.type === 'reorder') {
        d.node.classList.remove('is-moving'); d.node.style.transform = ''; this.insert.hidden = true;
        if (!cancelled && d.to != null && d.to !== d.index) this.host.onMove(d.index, d.to); else this.refresh();
      } else if (d.active) this.host.onText(d, (x - d.x) / this.scale, cancelled ? 'cancel' : 'end');
    }
    previewMove(d, x, dx) {
      const { plan } = this.state, mains = plan.items.filter(i => i.kind === 'main');
      d.node.style.transform = `translateX(${dx}px)`;
      const middle = i => (this.x(i.at) + this.x(i.at + i.length)) / 2, at = mains.filter(i => i.index !== d.index && middle(i) < x).length;
      d.to = at;
      const others = mains.filter(i => i.index !== d.index), before = others[at];
      this.insert.hidden = false;
      this.insert.style.left = (before ? this.x(before.at) : this.x(plan.mainEnd)) - 2 + 'px';
    }
    wheel(e) {
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); this.setZoom(this.zoom * Math.exp(-e.deltaY * .0022), this.t(this.pointer(e))); return; }
      if (this.scroll.scrollWidth <= this.scroll.clientWidth + 1 || !e.deltaY || e.shiftKey) return;
      e.preventDefault(); this.scroll.scrollLeft += e.deltaY;
    }

    /* ---------- Keyboard ---------- */
    focused(e) {
      if (!e.target.matches(':focus-visible')) return;
      const piece = e.target.closest('[data-piece]'), text = e.target.closest('[data-text]');
      if (text) this.host.onSelect({ type: 'text', id: text.dataset.text });
      else if (piece && this.state.editable) this.host.onSelect({ type: 'piece', index: Number(piece.dataset.piece) });
    }
    key(e) {
      const edge = e.target.closest('[data-edge]'), piece = e.target.closest('[data-piece]');
      if (e.ctrlKey || e.metaKey) return;
      if (edge && piece) {
        const step = (e.shiftKey ? 1 : this.host.frame()), index = Number(piece.dataset.piece), side = edge.dataset.edge, p = this.state.plan.pieces[index];
        const delta = { ArrowLeft: -step, ArrowRight: step, Home: -Infinity, End: Infinity }[e.key];
        if (delta === undefined) return;
        e.preventDefault(); e.stopPropagation();
        this.host.onEdge({ type: 'edge', index, side, piece: p, key: true }, clamp(delta, -this.state.clip.duration, this.state.clip.duration), 'key');
      } else if (piece && e.altKey && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        const from = Number(piece.dataset.piece), to = from + (e.key === 'ArrowLeft' ? -1 : 1);
        e.preventDefault(); e.stopPropagation();
        if (to >= 0 && to < this.state.plan.pieces.length) { this.host.onMove(from, to); this.nodes.get('main' + to)?.focus(); }
      } else if (e.target === this.ruler && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
        const step = e.shiftKey ? 1 : this.host.frame(), to = { ArrowLeft: this.time - step, ArrowRight: this.time + step, Home: 0, End: this.state.plan.total }[e.key];
        e.preventDefault(); e.stopPropagation();
        this.host.onSeek(clamp(to, 0, this.state.plan.total), 'end');
      }
    }
  }
  window.CreoTimelineView = TimelineView;
  window.CreoFilmstrips = Filmstrips;
  window.CreoClock = { clock, exact };
})();
