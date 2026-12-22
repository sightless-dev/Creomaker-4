/* Viewer and montage editor: the frame with its tools, transport, montage strip and sound.
   creo.js owns the workspace, saving and undo and hands them over as `host`; the maths lives in CreoTimeline. */
(() => {
  'use strict';
  const T = window.CreoTimeline, P = window.CreoProfiles, Text = window.CreoText, { exact } = window.CreoClock;
  const $ = id => document.getElementById(id);
  const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
  const number = (v, digits = 2) => String(Math.round(v * 10 ** digits) / 10 ** digits).replace('.', ',');
  const sizeOf = m => [m?.probe?.displayWidth || m?.probe?.width || 16, m?.probe?.displayHeight || m?.probe?.height || 9];
  const SNAP = 7;

  class Editor {
    constructor(host) {
      this.host = host;
      Object.assign(this, { media: null, tool: 'frame', selection: null, trial: null, gesture: null, plan: T.build(), rect: null, stillSerial: 0 });
      this.waves = new Map(); this.sprites = new Map(); this.uploads = new Map(); this.copies = new Map(); this.measuring = new Set();
      this.canvas = new window.CreoStageCanvas($('ed-canvas'));
      this.source = new window.CreoStageCanvas($('ed-source'));
      this.player = new window.CreoStagePlayer({
        url: id => this.urlOf(id), onFrame: () => this.paint(), onTime: t => this.showTime(t),
        onState: playing => this.showState(playing), onBroken: id => this.makeCopy(id)
      });
      this.strips = new window.CreoFilmstrips({ url: id => this.urlOf(id), poster: id => this.host.poster(id), busy: () => this.player.busy, onTile: () => this.drawSoon() });
      this.view = new window.CreoTimelineView($('ed-timeline'), {
        strips: this.strips, waves: id => this.wave(id), durationOf: id => this.durationOf(id), frame: () => 1 / this.fps,
        onSeek: (t, phase) => this.scrub(t, phase), onSelect: next => this.select(next), onOpen: (type, id) => this.openText(id),
        onEdge: (drag, delta, phase) => this.trimEdge(drag, delta, phase), onMove: (from, to) => this.movePiece(from, to),
        onText: (drag, delta, phase) => this.shiftText(drag, delta, phase), onZoom: () => this.showZoom()
      });
      this.bind();
      Text.ready.then(() => { this.sprites.clear(); this.paint(); });
    }

    /* ---------- What is open ---------- */

    get settings() { return this.host.workspace.settings; }
    get mode() { return this.settings.mode; }
    get edit() { return this.media ? this.host.edit() : null; }
    get duration() { return this.media?.probe?.duration || 0; }
    get fps() { return this.media?.probe?.frameRate || 30; }
    get image() { return !!this.media && P.isImage(this.media); }
    /** Cuts and speed work in «Подготовка» and «Варианты»; framing, blur and text only in «Подготовка». */
    get canCut() { return !!this.media && !this.image && this.mode !== 'tiktok'; }
    get canCompose() { return !!this.media && !this.image && this.mode === 'clean'; }
    get pieces() { return this.canCut ? T.pieces(this.edit, this.duration) : []; }
    get format() { const { previewFormat, formats } = this.settings; return formats.includes(previewFormat) ? previewFormat : formats[0] || '9:16'; }
    get out() {
      const source = sizeOf(this.media);
      if (this.image) return source;
      return this.mode === 'clean' ? T.frameSize(this.format, this.settings.resolution) : this.mode === 'tiktok' ? P.tiktokFrame(...source, this.settings.tiktokSize) : source;
    }
    get split() { return this.host.workspace.view === 'split' && this.mode !== 'tiktok' && !this.image; }
    durationOf(id) { return id === this.media?.id ? this.duration : this.host.ref(id)?.probe?.duration || 0; }
    urlOf(id) { return this.copies.get(id)?.state === 'ready' ? this.host.url('proxy', id) : this.host.url('media', id); }

    open(media) {
      if (this.media?.id !== media?.id) { this.selection = null; this.trial = null; this.rect = null; if (this.tool === 'text') this.tool = 'frame'; }
      this.media = media || null;
      if (media) this.strips.focus(media.id);
      this.refresh({ time: this.edit?.time || 0 });
    }
    /** Brings everything in line with the workspace after any change of settings, layers or the edit. */
    refresh({ time } = {}) {
      const { media } = this, stage = $('ed-stage');
      if (!media?.probe) { $('ed-formats').hidden = $('ed-split').hidden = true; this.player.stop(); this.view.update({ plan: T.build(), texts: [], sounds: [], editable: false, clip: null }); return; }
      const photoOnly = this.image && this.mode !== 'unique';
      stage.dataset.mode = photoOnly ? 'photo' : this.mode;
      stage.classList.toggle('is-split', this.split);
      $('ed-frame').style.setProperty('--ar', this.out.join('/'));
      $('ed-before-fit').style.setProperty('--ar', sizeOf(media).join('/'));
      $('ed-tools').hidden = $('ed-bar').hidden = !this.canCompose;
      $('ed-transport').hidden = $('ed-timeline').hidden = this.image;
      this.renderFormats();
      this.fit();
      if (this.image) { this.player.stop(); this.showStill(); return; }
      this.rebuild(time);
      this.renderTools();
      this.showStill();
      if ($('ed-mixer').open) this.renderMixer();
    }
    rebuild(time) {
      const { workspace } = this.host, { settings, media } = this, measured = ids => ids.map(id => ({ id, duration: this.durationOf(id) }));
      if (this.mode === 'clean') this.measure([...(settings.intro ? workspace.intros : []), ...(settings.tailmix ? workspace.tails : [])]);
      this.plan = T.build({ settings, edit: this.edit, duration: this.duration, intros: measured(workspace.intros), tails: measured(workspace.tails) });
      this.player.load(this.plan, media.id, time);
      this.player.setSound(this.sound());
      if (this.selection?.type === 'piece' && this.selection.index >= this.plan.pieces.length) this.selection = null;
      this.drawTimeline();
      this.paint();
      this.renderPiece();
    }
    drawTimeline() {
      const length = this.plan.mainEnd - this.plan.mainAt;
      this.view.update({
        plan: this.plan, editable: this.canCut, selection: this.selection, clip: { id: this.media.id, duration: this.duration },
        texts: this.canCompose ? (this.edit.texts || []).map(t => ({ ...t, ...Text.span(t, length) })) : [], sounds: this.soundLane()
      });
      this.showZoom();
    }
    drawSoon() { this.drawing ||= requestAnimationFrame(() => { this.drawing = 0; if (this.media?.probe && !this.image) this.view.refresh(); }); }
    /** Lengths of library clips are read when they are first needed. */
    async measure(ids) {
      const missing = [...new Set(ids)].filter(id => !this.durationOf(id) && !this.measuring.has(id) && this.host.ref(id) && !this.host.ref(id).missing).slice(0, 24);
      if (!missing.length) return;
      for (const id of missing) this.measuring.add(id);
      await Promise.all(missing.map(async id => { try { this.host.ref(id).probe = await this.host.api('probe', { method: 'POST', data: { id } }); } catch { /* the export reports a broken file */ } }));
      if (this.media?.probe && !this.image) this.rebuild();
    }
    release() { this.player.stop(); this.strips.clear(); for (const map of [this.waves, this.sprites, this.uploads, this.copies]) map.clear(); this.measuring.clear(); this.media = null; }

    /* ---------- Changing the edit ---------- */

    change(label, update, key = '') {
      const next = update(structuredClone(this.edit));
      if (!next) return false;
      this.host.checkpoint(label, key);
      this.host.setEdit(next);
      this.rebuild(next.time);
      this.renderTools();
      this.host.changed();
      return true;
    }
    /** A drag is one undo step: the state before it is stored once, at the end. */
    begin(label, data = {}) { this.player.pause(); this.gesture = { label, before: structuredClone(this.host.snapshot()), edit: structuredClone(this.edit), changed: false, ...data }; return this.gesture; }
    apply(next, time) { this.gesture.changed = true; this.host.setEdit(next); this.rebuild(time); }
    finish(cancelled = false) {
      const g = this.gesture;
      if (!g) return;
      this.gesture = null;
      this.guides();
      if (cancelled) { this.host.setEdit(g.edit); this.rebuild(g.edit.time); } else if (g.changed) { this.host.push(g.label, g.before); this.host.changed(); }
      this.renderTools();
    }

    /* ---------- Picture ---------- */

    fit() {
      this.canvas.resize(this.out, $('ed-frame').clientWidth || 2);
      if (this.split) this.source.resize(sizeOf(this.media), $('ed-before-fit').clientWidth || 2);
    }
    /** Place of the whole source picture in output pixels, as the export computes it. */
    placement(frame = this.edit?.frame) {
      const { settings } = this;
      return T.placement({ scale: this.canCompose ? settings.scale : 'crop', source: sizeOf(this.media), out: this.out, frame: this.canCompose ? frame : undefined, crop: this.trimmedEdges });
    }
    /** «Изменять картинку и звук» cuts a thin border off every clip that gets tails. */
    get trimmedEdges() { const s = this.settings; return s.mode === 'clean' && s.signalChange && s.tailmix ? Number(s.signalCrop) || 0 : 0; }
    paint() {
      const { media, player } = this;
      if (!media?.probe || this.image) return;
      const item = player.item, main = !item || item.kind === 'main', shown = main ? media : this.host.ref(item.id);
      const picture = player.picture || (this.copies.get(shown?.id)?.still ?? null);
      this.rect = this.placement();
      if (!picture || !shown) return;
      const compose = main && this.canCompose;
      this.canvas.paint({
        picture, out: this.out, source: shown.probe ? sizeOf(shown) : [picture.videoWidth || 16, picture.videoHeight || 9],
        scale: item?.kind === 'tail' || this.mode !== 'clean' ? 'crop' : this.settings.scale, frame: compose ? this.edit.frame : undefined, crop: this.trimmedEdges,
        zones: compose ? this.edit : null, sprites: compose ? this.spritesAt(player.time) : [], dim: player.dim()
      });
      if (this.split && main) { this.source.paint({ picture, source: sizeOf(media), out: sizeOf(media), scale: 'stretch' }); this.drawCrop(); }
      if (!player.playing) this.renderOverlay();
    }
    textsAt(t) {
      const local = t - this.plan.mainAt, length = this.plan.mainEnd - this.plan.mainAt;
      return (this.edit?.texts || []).filter(text => { const { start, end } = Text.span(text, length); return local >= start - 1e-3 && local < end - 1e-3 || (local >= length - .02 && end >= length - .02); });
    }
    spritesAt(t) {
      const size = [$('ed-canvas').width, $('ed-canvas').height];
      return this.textsAt(t).filter(text => text.text.trim()).map(text => {
        const { start, end, id, ...look } = text, key = JSON.stringify([look, this.format, size]);
        let sprite = this.sprites.get(key);
        if (!sprite) { this.sprites.set(key, sprite = Text.render(text, this.format, size)); if (this.sprites.size > 80) this.sprites.delete(this.sprites.keys().next().value); }
        return sprite;
      });
    }
    /** «До»: the frame drawn over the whole picture shows what stays in the result. */
    drawCrop() {
      const { rect, out } = this, x1 = clamp(-rect.x / rect.w, 0, 1), y1 = clamp(-rect.y / rect.h, 0, 1), x2 = clamp((out[0] - rect.x) / rect.w, 0, 1), y2 = clamp((out[1] - rect.y) / rect.h, 0, 1);
      const whole = x2 - x1 > .995 && y2 - y1 > .995;
      $('ed-crop').hidden = this.mode !== 'clean' || whole;
      Object.assign($('ed-crop').style, { left: x1 * 100 + '%', top: y1 * 100 + '%', width: (x2 - x1) * 100 + '%', height: (y2 - y1) * 100 + '%' });
    }

    /* ---------- Files the viewer cannot play ---------- */

    /** Some codecs only FFmpeg can read. A still appears at once, a light copy for playback is made in the background. */
    async makeCopy(id) {
      if (this.copies.has(id)) return;
      const copy = { state: 'working', still: null, progress: 0 };
      this.copies.set(id, copy);
      this.loadStill(id);
      try {
        while (this.copies.get(id) === copy) {
          const reply = await this.host.api('proxy', { method: 'POST', data: { id } });
          if (reply.state === 'failed') throw Error(reply.error || 'Не удалось подготовить копию для просмотра.');
          copy.progress = reply.progress || 0;
          if (reply.state === 'ready') break;
          this.showNote();
          await new Promise(resolve => setTimeout(resolve, 500));
        }
        if (this.copies.get(id) !== copy) return;
        copy.state = 'ready';
        this.strips.forget(id);
        this.player.reopen(id);
        this.drawSoon();
      } catch (error) { copy.state = 'failed'; this.host.status(error.message, true); }
      this.showNote();
    }
    async loadStill(id) {
      const copy = this.copies.get(id), at = T.itemAt(this.plan, this.player.time);
      if (!copy || copy.state === 'ready' || !at || (at.item.kind === 'main' ? this.media.id : at.item.id) !== id) return;
      const serial = copy.serial = (copy.serial || 0) + 1;
      try {
        const picture = await this.serverFrame({ id, settings: {}, source: true, time: at.source });
        if (copy.serial === serial) { copy.still = picture; this.paint(); }
      } catch { /* the message about the file is already on screen */ }
    }
    async serverFrame(data) {
      const { id } = await this.host.api('preview', { method: 'POST', data }), picture = new Image();
      picture.src = this.host.url('preview-image', id);
      await picture.decode();
      return picture;
    }
    showNote() {
      const copy = this.media && this.copies.get(this.media.id), text = copy?.state === 'working' ? 'Готовим копию для просмотра' + (copy.progress ? ' · ' + Math.round(copy.progress * 100) + ' %' : '…') : '';
      $('ed-note').textContent = text; $('ed-note').hidden = !text;
    }
    /** «Варианты» apply random effects that only the export engine draws: a paused frame shows one example. */
    showStill() {
      const serial = ++this.stillSerial, still = $('ed-still'), { media, mode } = this, photo = this.image;
      clearTimeout(this.stillTimer);
      if (photo && mode !== 'unique') { still.src = this.host.url('media', media.id); still.hidden = false; return; }
      if (mode !== 'unique' || this.player.playing) { still.hidden = true; return; }
      if (still.dataset.media !== media.id) still.hidden = true;
      this.stillTimer = setTimeout(async () => {
        const at = photo ? null : T.itemAt(this.plan, this.player.time);
        try {
          const picture = await this.serverFrame({ id: media.id, settings: this.settings, edit: this.edit, time: at?.source || 0 });
          if (serial !== this.stillSerial) return;
          still.src = picture.src; still.dataset.media = media.id; still.hidden = false;
        } catch (error) { if (serial === this.stillSerial) this.host.status(error.message, true); }
      }, 260);
    }

    /* ---------- Position and playback ---------- */

    get time() { return this.player.time; }
    seek(t, { save = true } = {}) {
      this.player.seek(clamp(t, 0, this.plan.total));
      if (save) this.keepTime();
    }
    keepTime() { const { edit } = this; if (!edit) return; edit.time = Math.round(this.time * 1000) / 1000; this.host.save(); if (this.copies.has(this.media.id)) this.loadStill(this.media.id); this.showStill(); }
    scrub(t, phase) {
      if (phase === 'start') { this.resume = this.player.playing; this.player.pause(); }
      this.seek(t, { save: phase === 'end' });
      if (phase === 'end' && this.resume) { this.resume = false; this.play(); }
    }
    step(direction) { this.player.pause(); this.seek(this.time + direction / this.fps); }
    play() { if (!this.media?.probe || this.image) return; this.host.onPlay(); this.player.play(); }
    pause() { this.player.pause(); }
    toggle() { if (this.player.playing) this.pause(); else this.play(); }
    showTime(t) {
      const { playing } = this.player;
      $('cm-position').textContent = exact(t) + ' / ' + exact(this.plan.total);
      this.view.setTime(t, playing);
      if (!playing) { this.renderOverlay(); this.renderPiece(); }
    }
    showState(playing) {
      const button = $('cm-play'), label = playing ? 'Пауза' : 'Воспроизвести';
      button.innerHTML = this.host.icon(playing ? 'pause' : 'play');
      button.setAttribute('aria-label', label); button.title = label + ' · Пробел';
      button.classList.toggle('is-playing', playing);
      $('ed-stage').classList.toggle('is-playing', playing);
      if (playing) { clearTimeout(this.stillTimer); this.stillSerial++; $('ed-still').hidden = true; } else { this.keepTime(); this.paint(); }
    }

    /* ---------- Pieces of the clip ---------- */

    select(next) {
      const same = JSON.stringify(next) === JSON.stringify(this.selection);
      this.selection = next;
      if (next?.type === 'text') this.tool = 'text';
      else if (next?.type === 'zone') this.tool = 'blur';
      else if (this.tool === 'text') this.tool = 'frame';
      if (same) return;
      this.drawTimeline(); this.renderTools(); this.renderPiece(); this.renderOverlay();
    }
    /** The selected piece, or the one under the playhead. */
    get pieceIndex() { return this.selection?.type === 'piece' ? this.selection.index : T.locate(this.pieces, this.time - this.plan.mainAt).index; }
    get local() { return clamp(this.time - this.plan.mainAt, 0, this.plan.mainEnd - this.plan.mainAt); }
    cutHere() {
      if (!this.canCut) return;
      const cut = T.split(this.pieces, this.local);
      if (!cut) { this.host.status(this.pieces.length >= T.limits.maxPieces ? 'Не более ' + T.limits.maxPieces + ' фрагментов.' : 'Здесь нечего разрезать: поставьте указатель внутрь ролика.'); return; }
      this.selection = { type: 'piece', index: cut.index };
      this.change('разрез', edit => T.setPieces({ ...edit, time: this.time }, cut.list));
    }
    remove() {
      const { selection } = this;
      if (selection?.type === 'text') { this.selection = null; this.change('удаление надписи', edit => ({ ...edit, texts: edit.texts.filter(t => t.id !== selection.id) })); return; }
      if (selection?.type === 'zone') { this.selection = null; this.change('удаление размытия', edit => ({ ...edit, zones: edit.zones.filter((_, i) => i !== selection.index) })); return; }
      if (!this.canCut) return;
      const { pieces } = this, index = this.pieceIndex, rest = T.removeAt(pieces, index);
      if (!rest) { this.host.status('Это единственный фрагмент. Чтобы укоротить ролик, потяните за его край.'); return; }
      const at = this.plan.mainAt + (T.offsets(pieces)[index] || 0);
      this.selection = null;
      this.change('удаление фрагмента', edit => T.setPieces({ ...edit, time: Math.min(at, this.plan.mainAt + T.mainLength(rest)) }, rest));
    }
    movePiece(from, to) {
      const list = T.move(this.pieces, from, to);
      this.selection = { type: 'piece', index: to };
      this.change('порядок фрагментов', edit => T.setPieces({ ...edit, time: this.plan.mainAt + T.offsets(list)[to] }, list));
    }
    /** I and O: everything before or after the playhead is cut off. */
    cutOff(side) {
      if (!this.canCut) return;
      const { pieces, local } = this, { index, source } = T.locate(pieces, local), start = side === 'start';
      const kept = start ? pieces.slice(index) : pieces.slice(0, index + 1), edge = start ? 0 : kept.length - 1;
      const list = T.trim(kept, edge, start ? { start: this.onFrame(source) } : { end: this.onFrame(source) }, this.duration);
      this.selection = null;
      this.change(start ? 'начало ролика' : 'конец ролика', edit => T.setPieces({ ...edit, time: this.plan.mainAt + (start ? 0 : T.mainLength(list) - 1 / this.fps) }, list));
    }
    onFrame(t) { return t >= this.duration - .5 / this.fps ? this.duration : Math.round(Math.round(t * this.fps) / this.fps * 1000) / 1000; }
    trimEdge(drag, delta, phase) {
      const { index, side } = drag, label = side === 'start' ? 'начало фрагмента' : 'конец фрагмента';
      if (phase === 'start') { this.begin(label, { list: this.pieces }); this.selection = { type: 'piece', index }; this.renderTools(); return; }
      if (phase === 'cancel') { this.finish(true); return; }
      const base = phase === 'key' ? this.pieces : this.gesture?.list;
      if (!base) return;
      const list = T.trim(base, index, { [side]: this.onFrame(base[index][side] + delta) }, this.duration), at = this.plan.mainAt + T.offsets(list)[index];
      const time = side === 'start' ? at : at + T.lengthOf(list[index]) - 1 / this.fps;
      if (phase === 'key') { this.selection = { type: 'piece', index }; this.change(label, edit => T.setPieces({ ...edit, time }, list), 'trim:' + index + side); return; }
      if (list[index][side] !== base[index][side] || this.gesture.changed) {
        // The dragged edge stays under the pointer; the pieces close the gap when it is let go.
        if (phase === 'move' && side === 'start') this.view.shift = { index, pixels: (list[index].start - base[index].start) / base[index].speed * this.view.scale };
        this.apply(T.setPieces({ ...this.gesture.edit, time }, list), time);
      }
      if (phase === 'end') this.finish();
    }
    setSpeed(value) {
      const speed = clamp(Number(value) || 1, T.limits.minSpeed, T.limits.maxSpeed), index = this.pieceIndex, { pieces } = this, inside = this.local - T.offsets(pieces)[index], old = pieces[index].speed;
      const list = T.setSpeed(pieces, index, speed), time = this.plan.mainAt + T.offsets(list)[index] + clamp(inside * old / speed, 0, T.lengthOf(list[index]));
      this.change('скорость', edit => T.setPieces({ ...edit, time }, list), 'speed:' + index);
    }
    setExact(side, value) {
      const index = this.pieceIndex, list = T.trim(this.pieces, index, { [side]: value }, this.duration);
      this.change(side === 'start' ? 'начало фрагмента' : 'конец фрагмента', edit => T.setPieces(edit, list));
    }
    renderPiece() {
      if (!this.canCut || !this.plan.items.length) return;
      const { pieces } = this, piece = pieces[Math.min(this.pieceIndex, pieces.length - 1)];
      $('ed-speed-label').textContent = number(piece.speed) + '×';
      for (const b of document.querySelectorAll('[data-ed-speed]')) b.setAttribute('aria-pressed', String(Number(b.dataset.edSpeed) === piece.speed));
      const fields = { 'cm-start': piece.start, 'cm-end': piece.end, 'ed-speed-value': piece.speed };
      for (const [id, value] of Object.entries(fields)) if (document.activeElement !== $(id)) $(id).value = Math.round(value * 100) / 100;
      $('cm-end').max = $('cm-start').max = String(Math.ceil(this.duration * 100) / 100);
      $('cm-trim-length').textContent = 'Длина ' + exact(T.lengthOf(piece)) + (pieces.length > 1 ? ' из ' + exact(this.plan.mainEnd - this.plan.mainAt) : '');
    }

    /* ---------- Tools on the frame ---------- */

    setTool(tool) {
      this.tool = tool;
      if (tool === 'text') { const visible = this.textsAt(this.time); if (!this.edit.texts?.length) { this.addText(); return; } if (this.selection?.type !== 'text' && visible.length) this.selection = { type: 'text', id: visible.at(-1).id }; } else if (this.selection?.type !== 'piece') this.selection = null;
      this.player.pause(); this.drawTimeline(); this.renderTools(); this.renderOverlay();
    }
    renderTools() {
      if (!this.canCompose) return;
      const { edit, tool } = this, frame = T.framing(edit), text = this.selectedText, moved = frame.x !== .5 || frame.y !== .5 || frame.zoom !== 1;
      for (const b of document.querySelectorAll('[data-ed-tool]')) {
        b.setAttribute('aria-pressed', String(b.dataset.edTool === tool));
        const count = { frame: moved ? '•' : '', blur: edit.zones.length || '', text: edit.texts?.length || '' }[b.dataset.edTool];
        b.querySelector('.ed-count').textContent = count; b.querySelector('.ed-count').hidden = !count;
      }
      for (const group of document.querySelectorAll('[data-ed-group]')) group.hidden = group.dataset.edGroup !== tool;
      $('ed-stage').dataset.tool = tool;
      $('ed-zoom').value = Math.round(frame.zoom * 100); $('ed-zoom-value').textContent = Math.round(frame.zoom * 100) + ' %';
      $('ed-frame-reset').disabled = !moved;
      $('ed-safe').hidden = this.format !== '9:16'; $('ed-safe').setAttribute('aria-pressed', String(!!this.safe)); $('ed-safe-zone').hidden = !this.safe || this.format !== '9:16';
      $('ed-strength').value = edit.strength || 18; $('ed-strength-value').textContent = edit.strength || 18;
      $('ed-blur-tip').hidden = edit.zones.length > 0; $('ed-blur-options').hidden = !edit.zones.length;
      $('ed-text-options').hidden = !text;
      if (text) {
        const input = $('ed-text');
        if (input.value !== text.text) input.value = text.text;
        $('ed-text-size').value = Math.round(text.size * 1000);
        for (const b of $('ed-text-styles').children) b.setAttribute('aria-pressed', String(b.dataset.style === text.style));
        for (const b of $('ed-text-colors').children) b.setAttribute('aria-pressed', String(b.dataset.color === text.color));
      }
    }
    renderFormats() {
      const box = $('ed-formats'), { formats } = this.settings, list = this.canCompose && formats.length > 1 ? formats : [];
      box.hidden = !list.length;
      const key = list.join();
      if (box.dataset.list !== key) { box.dataset.list = key; box.innerHTML = list.map(f => `<button type="button" data-ed-format="${f}">${f}</button>`).join(''); }
      for (const b of box.children) { b.setAttribute('aria-pressed', String(b.dataset.edFormat === this.format)); b.title = T.frameSize(b.dataset.edFormat, this.settings.resolution).join('×'); }
      $('ed-split').hidden = !this.media || this.mode === 'tiktok' || this.image; $('ed-split').setAttribute('aria-pressed', String(this.split));
    }

    /** Pointer position in output pixels. */
    point(e) { const r = $('ed-frame').getBoundingClientRect(), [w, h] = this.out; return { x: (e.clientX - r.left) / r.width * w, y: (e.clientY - r.top) / r.height * h, unit: w / r.width }; }
    down(e) {
      if (e.button !== 0 || this.gesture || e.target.closest('button')) return;
      if (!this.canCompose) { if (!this.image) this.toggle(); return; }
      if (this.player.item?.kind !== 'main') { this.toggle(); return; }
      const zone = e.target.closest('[data-zone]'), text = e.target.closest('[data-text-box]'), at = this.point(e), handle = e.target.dataset.handle;
      e.preventDefault();
      $('ed-frame').setPointerCapture(e.pointerId);
      if (text) { this.select({ type: 'text', id: text.dataset.textBox }); this.begin(handle ? 'размер надписи' : 'место надписи', { type: handle ? 'text-size' : 'text', at, base: { ...this.selectedText } }); return; }
      if (this.tool === 'text') { this.select(null); this.tool = 'text'; this.renderTools(); return; }
      if (this.tool === 'blur') {
        const edit = T.zonesToSource(this.edit, this.rect, this.out);
        if (zone) { const index = Number(zone.dataset.zone); this.select({ type: 'zone', index }); this.begin('изменение размытия', { type: 'zone', at, index, handle, base: edit.zones[index], start: edit }); return; }
        if (edit.zones.length >= 20) { this.host.status('Не более 20 областей размытия.', true); return; }
        this.begin('размытие', { type: 'draw', at, start: edit });
        return;
      }
      this.begin('кадр', { type: 'frame', at, base: T.framing(this.edit), node: e.target.closest('#ed-crop') });
    }
    move(e) {
      const g = this.gesture;
      if (!g || !g.at) return;
      const p = this.point(e), dx = p.x - g.at.x, dy = p.y - g.at.y, [w, h] = this.out, { rect } = this;
      if (!g.changed && Math.hypot(dx, dy) < 3 * p.unit) return;
      if (g.type === 'frame') {
        const next = T.drag({ scale: this.settings.scale, source: sizeOf(this.media), out: this.out, frame: g.base }, dx, dy), near = SNAP * p.unit;
        const snap = { x: Math.abs(next.x - .5) * rect.w < near, y: Math.abs(next.y - .5) * rect.h < near };
        if (snap.x) next.x = .5; if (snap.y) next.y = .5;
        this.guides(snap.x && next.x !== g.base.x, snap.y && next.y !== g.base.y);
        this.apply({ ...g.edit, frame: next });
      } else if (g.type === 'text') {
        let x = clamp(g.base.x + dx / w, 0, 1), y = clamp(g.base.y + dy / h, 0, 1);
        const snapX = Math.abs(x - .5) * w < SNAP * p.unit, snapY = Math.abs(y - .5) * h < SNAP * p.unit;
        if (snapX) x = .5; if (snapY) y = .5;
        this.guides(snapX, snapY);
        this.apply(this.withText(g.edit, g.base.id, { x, y }));
      } else if (g.type === 'text-size') {
        const centre = { x: g.base.x * w, y: g.base.y * h }, k = Math.hypot(p.x - centre.x, p.y - centre.y) / Math.max(1, Math.hypot(g.at.x - centre.x, g.at.y - centre.y));
        this.apply(this.withText(g.edit, g.base.id, { size: Math.round(clamp(g.base.size * k, Text.limits.min, Text.limits.max) * 1000) / 1000 }));
      } else if (g.type === 'zone') {
        const zones = [...g.start.zones];
        zones[g.index] = this.resized(g.base, g.handle, dx / rect.w, dy / rect.h);
        this.apply({ ...g.start, zones });
      } else if (g.type === 'draw') {
        const box = this.fresh(g.at, p);
        if (box) this.apply({ ...g.start, zones: [...g.start.zones, box] });
      }
      this.renderTools();
    }
    up(cancelled) {
      const g = this.gesture;
      if (!g?.at) return;
      if (g.type === 'draw' && g.changed && !cancelled) this.selection = { type: 'zone', index: this.edit.zones.length - 1 };
      this.finish(cancelled);
      this.renderOverlay();
    }
    resized(z, handle, dx, dy) {
      if (!handle) return { ...z, x: clamp(z.x + dx, 0, 1 - z.w), y: clamp(z.y + dy, 0, 1 - z.h) };
      let x1 = z.x, y1 = z.y, x2 = z.x + z.w, y2 = z.y + z.h;
      if (handle.includes('w')) x1 = clamp(x1 + dx, 0, x2 - .01); else x2 = clamp(x2 + dx, x1 + .01, 1);
      if (handle.includes('n')) y1 = clamp(y1 + dy, 0, y2 - .01); else y2 = clamp(y2 + dy, y1 + .01, 1);
      return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }
    /** A new blur area between two points, as fractions of the source picture. */
    fresh(a, b) {
      const { rect } = this, fx = v => clamp((v - rect.x) / rect.w, 0, 1), fy = v => clamp((v - rect.y) / rect.h, 0, 1);
      const x = Math.min(fx(a.x), fx(b.x)), y = Math.min(fy(a.y), fy(b.y)), w = Math.abs(fx(a.x) - fx(b.x)), h = Math.abs(fy(a.y) - fy(b.y));
      return w > .005 && h > .005 ? { x, y, w, h } : null;
    }
    guides(x = false, y = false) { $('ed-guide-x').hidden = !x; $('ed-guide-y').hidden = !y; }
    /** Zooms around a point of the frame, so what is under the cursor stays there. */
    zoom(value, at) {
      const zoom = clamp(value, 1, T.limits.maxZoom), base = T.framing(this.edit), [w, h] = this.out, before = this.placement(), after = this.placement({ ...base, zoom });
      const centre = (p, size, x, old, now) => now <= size ? null : clamp((size / 2 - (p - (p - x) / old * now)) / now, 0, 1);
      const p = at || { x: w / 2, y: h / 2 };
      const x = zoom === 1 && base.zoom === 1 ? base.x : centre(p.x, w, before.x, before.w, after.w) ?? base.x, y = centre(p.y, h, before.y, before.h, after.h) ?? base.y;
      this.change('масштаб кадра', edit => ({ ...edit, frame: { x, y, zoom: Math.round(zoom * 100) / 100 } }), 'zoom');
    }

    /** Boxes over the frame that can be grabbed: blur areas in the blur tool, texts always. */
    renderOverlay() {
      const layer = $('ed-overlay');
      if (!this.canCompose || !this.rect || this.player.playing || this.player.item?.kind !== 'main') { layer.replaceChildren(); return; }
      const [w, h] = this.out, { selection, edit } = this, wanted = [];
      if (this.tool === 'blur') edit.zones.forEach((zone, i) => {
        const [r] = T.zoneRects({ ...edit, zones: [zone] }, this.rect, this.out);
        if (r) wanted.push({ key: 'zone' + i, name: 'zone', value: i, className: 'ed-zone', label: 'Размытие ' + (i + 1), box: [r.x / w, r.y / h, r.w / w, r.h / h], picked: selection?.type === 'zone' && selection.index === i, handles: ['nw', 'ne', 'sw', 'se'] });
      });
      if (this.tool !== 'blur') for (const text of this.textsAt(this.time)) {
        const l = Text.layout(text, this.format), picked = selection?.type === 'text' && selection.id === text.id;
        wanted.push({ key: text.id, name: 'textBox', value: text.id, className: 'ed-textbox', label: 'Надпись «' + text.text + '»', box: [l.x / l.W, l.y / l.H, l.w / l.W, l.h / l.H], picked, handles: ['se'] });
      }
      const old = new Map([...layer.children].map(node => [node.dataset.key, node]));
      for (const item of wanted) {
        let node = old.get(item.key);
        old.delete(item.key);
        if (!node) {
          node = document.createElement('div'); node.className = item.className; node.tabIndex = 0; node.setAttribute('role', 'group');
          node.dataset.key = item.key; node.dataset[item.name] = item.value;
          node.innerHTML = item.handles.map(side => `<i class="ed-handle ${side}" data-handle="${side}"></i>`).join('');
          layer.append(node);
        }
        node.classList.toggle('is-selected', item.picked);
        node.setAttribute('aria-label', item.label + '. Стрелки двигают, Delete удаляет');
        const [x, y, bw, bh] = item.box.map(v => v * 100 + '%');
        Object.assign(node.style, { left: x, top: y, width: bw, height: bh });
      }
      for (const node of old.values()) node.remove();
    }
    nudge(e) {
      const node = e.target.closest('[data-zone],[data-text-box]'), step = e.shiftKey ? .05 : .005, move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!node || !(move || e.key === 'Delete' || e.key === 'Backspace') || e.ctrlKey || e.metaKey) return;
      e.preventDefault(); e.stopPropagation();
      const { key } = node.dataset;
      this.selection = node.dataset.textBox ? { type: 'text', id: node.dataset.textBox } : { type: 'zone', index: Number(node.dataset.zone) };
      if (!move) { this.remove(); return; }
      if (this.selection.type === 'text') { const t = this.selectedText; this.change('место надписи', edit => this.withText(edit, t.id, { x: clamp(t.x + move[0], 0, 1), y: clamp(t.y + move[1], 0, 1) }), 'text:' + t.id); }
      else this.change('изменение размытия', edit => { const next = T.zonesToSource(edit, this.rect, this.out), zones = [...next.zones]; zones[this.selection.index] = this.resized(zones[this.selection.index], '', ...move); return { ...next, zones }; }, key);
      [...$('ed-overlay').children].find(n => n.dataset.key === key)?.focus();
    }

    /* ---------- Texts ---------- */

    get selectedText() { return this.selection?.type === 'text' ? this.edit?.texts?.find(t => t.id === this.selection.id) || null : null; }
    withText(edit, id, patch) { return { ...edit, texts: edit.texts.map(t => t.id === id ? { ...t, ...patch } : t) }; }
    addText() {
      const { edit } = this, count = edit.texts?.length || 0;
      if (count >= T.limits.maxTexts) { this.host.status('Не более ' + T.limits.maxTexts + ' надписей.', true); return; }
      if (this.player.item?.kind !== 'main') this.seek(this.plan.mainAt);
      const last = edit.texts?.at(-1), text = Text.create('Ваш текст', { ...(last && { style: last.style, color: last.color, size: last.size }), y: count ? clamp(last.y + .12, .1, .9) : .3 });
      this.tool = 'text'; this.selection = { type: 'text', id: text.id };
      this.change('новая надпись', e => ({ ...e, texts: [...(e.texts || []), text] }));
      this.openText(text.id);
    }
    openText(id) {
      this.player.pause();
      this.select({ type: 'text', id });
      const text = this.selectedText;
      if (!text) return;
      const { start, end } = Text.span(text, this.plan.mainEnd - this.plan.mainAt);
      if (this.local < start || this.local >= end) this.seek(this.plan.mainAt + start);
      requestAnimationFrame(() => { $('ed-text').focus(); $('ed-text').select(); });
    }
    setText(patch, label = 'надпись') { const text = this.selectedText; if (text) this.change(label, edit => this.withText(edit, text.id, patch), 'text:' + text.id + Object.keys(patch)); }
    resizeText(size) { this.setText({ size: Math.round(clamp(size, Text.limits.min, Text.limits.max) * 1000) / 1000 }, 'размер надписи'); }
    shiftText(drag, delta, phase) {
      const text = this.edit.texts?.find(t => t.id === drag.id);
      if (!text) return;
      if (phase === 'start') this.begin('время надписи', { base: { ...text } });
      if (phase === 'cancel') { this.finish(true); return; }
      const { base } = this.gesture, length = this.plan.mainEnd - this.plan.mainAt, { start, end } = Text.span(base, length), patch = {}, tidy = v => Math.round(v * 100) / 100;
      if (drag.type === 'text') { const move = clamp(delta, -start, length - .1 - (base.end == null ? start : end)); patch.start = tidy(start + move); if (base.end != null) patch.end = tidy(end + move); }
      else if (drag.side === 'start') patch.start = tidy(clamp(start + delta, 0, end - .1));
      else { const to = clamp(end + delta, start + .1, length); patch.end = to > length - .03 ? null : tidy(to); }
      this.apply(this.withText(this.gesture.edit, drag.id, patch));
      if (phase === 'end') this.finish();
    }
    /** Texts of one clip as pictures for every output format; the engine lays them over the frames. */
    async overlays(edit, duration) {
      const texts = (edit?.texts || []).filter(t => t.text.trim()), result = {};
      if (!texts.length) return result;
      await Text.ready;
      const length = T.mainLength(T.pieces(edit, duration));
      for (const format of this.settings.formats) {
        const size = T.frameSize(format, this.settings.resolution);
        result[format] = await Promise.all(texts.map(async text => {
          const { start, end, id, ...look } = text, key = JSON.stringify([look, format, size]);
          if (!this.uploads.has(key)) {
            const task = (async () => {
              const { canvas, x, y } = Text.render(text, format, size), png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
              return { image: (await this.host.api('overlay', { method: 'POST', body: png })).id, x, y };
            })();
            this.uploads.set(key, task);
            task.catch(() => this.uploads.delete(key));
          }
          return { ...await this.uploads.get(key), ...Text.span(text, length) };
        }));
      }
      return result;
    }

    /* ---------- Sound ---------- */

    wave(id) {
      const known = this.waves.get(id);
      if (known) return known.peaks ? known : null;
      this.waves.set(id, {});
      this.host.api('waveform', { query: '?id=' + encodeURIComponent(id) }).then(data => { this.waves.set(id, data); this.drawSoon(); }).catch(() => {});
      return null;
    }
    get music() { return this.mode === 'tiktok' ? [] : this.trial ? [this.trial] : this.settings.musicMix ? this.host.workspace.music.filter(t => this.host.ref(t.id)) : []; }
    get tailMusic() { const s = this.settings; return this.mode === 'clean' && !this.trial && s.musicMix && !s.tailNoMusic && this.plan.tailSeconds > 0 ? this.host.workspace.tailMusic.filter(t => this.host.ref(t.id)) : []; }
    /** The same rules as the export: music from the clip's start, in a loop; own music of the tails on top of it. */
    sound() {
      const { plan, settings: s } = this, quiet = s.tailNoMusic && plan.tailSeconds > 0;
      return {
        volume: (s.videoVolume ?? 100) / 100,
        tracks: [
          ...this.music.map(t => ({ key: 'm' + t.id, id: t.id, volume: (t.volume ?? 8) / 100, from: plan.mainAt, to: quiet ? plan.mainEnd : plan.total, fadeOut: quiet ? plan.fade : 0 })),
          ...this.tailMusic.map(t => ({ key: 't' + t.id, id: t.id, volume: (t.volume ?? 8) / 100, from: plan.mainEnd, to: plan.total, fadeOut: 0 }))
        ]
      };
    }
    soundLane() {
      const { music, plan } = this, names = music.map(t => this.host.ref(t.id).name.replace(/\.[^.]+$/, ''));
      if (!music.length) return [];
      return [{ id: music[0].id, name: music.length > 1 ? this.host.plural(music.length, 'трек', 'трека', 'треков') : names[0], title: names.join('\n'), from: plan.mainAt, to: this.settings.tailNoMusic && plan.tailSeconds > 0 ? plan.mainEnd : plan.total }];
    }
    refreshSound() { if (this.media?.probe && !this.image) this.player.setSound(this.sound()); }
    /** Listens to a library track under the clip without adding it to the batch. */
    tryTrack(track) { this.trial = track; this.rebuild(this.plan.mainAt); this.openMixer(); this.play(); }
    endTrial(keep = false) {
      const { trial } = this;
      if (!trial) return;
      this.trial = null;
      if (keep) this.host.addTrack(trial);
      this.rebuild(); this.renderMixer();
    }
    openMixer() { $('ed-mixer').open = true; this.renderMixer(); }
    renderMixer() {
      const { icon, esc } = this.host, row = (data, glyph, name, volume, max, extra = '') => `<div class="cm-mix-row" ${data}><span class="cm-mix-name">${icon(glyph)}<span>${esc(name)}</span>${extra}</span><input type="range" min="0" max="${max}" step="1" value="${Math.min(max, volume)}" aria-label="Громкость: ${esc(name)}"><output>${volume} %</output></div>`;
      const named = t => this.host.ref(t.id).name.replace(/\.[^.]+$/, ''), { music, tailMusic, trial } = this;
      const track = (t, kind, glyph) => row(`data-mix-track="${t.id}" data-kind="${kind}"`, glyph, named(t), t.volume ?? 8, 100, trial ? '' : `<button type="button" class="icon-button cm-mix-remove" data-mix-remove title="Убрать из роликов" aria-label="Убрать из роликов: ${esc(named(t))}">${icon('close')}</button>`);
      $('cm-mix-panel').innerHTML = row('data-mix-video', 'film', 'Звук видео', Math.round(this.settings.videoVolume ?? 100), 200)
        + music.map(t => track(t, 'music', 'music')).join('') + tailMusic.map(t => track(t, 'tailMusic', 'tail')).join('')
        + (trial ? '<div class="button-row"><button type="button" class="button small primary" data-trial="keep">Добавить в ролик</button><button type="button" class="button small quiet" data-trial="drop">Не нужно</button></div>'
          : `<button type="button" class="cm-link-button" data-goto-view="library">${music.length ? 'Выбрать другую музыку' : 'Выбрать музыку'}${icon('chevron')}</button>`);
    }
    mix(e, commit) {
      const row = e.target.closest('.cm-mix-row'), value = Number(e.target.value);
      if (!row) return;
      row.querySelector('output').textContent = value + ' %';
      if (row.hasAttribute('data-mix-video')) this.host.setVideoVolume(value, commit);
      else if (this.trial) this.trial.volume = value;
      else this.host.setTrackVolume(row.dataset.kind, row.dataset.mixTrack, value, commit);
      this.refreshSound();
    }

    /* ---------- Wiring ---------- */

    showZoom() { const { view } = this, max = Math.log(Math.max(1.01, 260 / (view.fit || 1))); $('ed-tl-zoom').value = Math.round(Math.log(view.zoom) / max * 100); }
    /** Editing keys work anywhere on the «Монтаж» screen. Returns true when the key did something. */
    key(e) {
      if (!this.media?.probe || this.image) return false;
      const k = e.key.toLowerCase(), command = {
        ' ': () => this.toggle(), ',': () => this.step(-1), 'б': () => this.step(-1), '.': () => this.step(1), 'ю': () => this.step(1),
        arrowleft: () => e.shiftKey ? this.seek(this.time - 1) : this.step(-1), arrowright: () => e.shiftKey ? this.seek(this.time + 1) : this.step(1),
        home: () => this.seek(0), end: () => this.seek(this.plan.total),
        ...(this.canCut && {
          s: () => this.cutHere(), 'ы': () => this.cutHere(), i: () => this.cutOff('start'), 'ш': () => this.cutOff('start'), o: () => this.cutOff('end'), 'щ': () => this.cutOff('end'),
          delete: () => this.remove(), backspace: () => this.remove(), escape: () => this.select(null)
        }),
        p: () => this.toggleMixer(), 'з': () => this.toggleMixer()
      }[k];
      if (!command || e.repeat && !['arrowleft', 'arrowright', ',', '.', 'б', 'ю'].includes(k)) return false;
      command();
      return true;
    }
    /** Commands of the «Монтаж» menu. */
    command(name) {
      if (!this.media?.probe || this.image) return;
      ({ play: () => this.toggle(), cut: () => this.cutHere(), remove: () => this.remove(), start: () => this.cutOff('start'), end: () => this.cutOff('end'), mixer: () => this.toggleMixer() })[name]?.();
    }
    toggleMixer() { if (this.mode === 'tiktok') return; if ($('ed-mixer').open) $('ed-mixer').open = false; else this.openMixer(); }
    bind() {
      const on = (id, event, fn) => $(id).addEventListener(event, fn), frame = $('ed-frame');
      on('cm-play', 'click', () => this.toggle());
      on('cm-frame-prev', 'click', () => this.step(-1)); on('cm-frame-next', 'click', () => this.step(1));
      on('ed-split-piece', 'click', () => this.cutHere()); on('ed-delete', 'click', () => this.remove());
      on('ed-tl-zoom', 'input', e => this.view.setZoom(Math.exp(e.target.value / 100 * Math.log(Math.max(1.01, 260 / (this.view.fit || 1))))));
      on('ed-formats', 'click', e => { const b = e.target.closest('[data-ed-format]'); if (b) this.host.setFormat(b.dataset.edFormat); });
      on('ed-split', 'click', () => this.host.setSplit(!this.split));
      on('ed-tools', 'click', e => { const b = e.target.closest('[data-ed-tool]'); if (b) this.setTool(b.dataset.edTool); });

      frame.addEventListener('pointerdown', e => this.down(e)); frame.addEventListener('pointermove', e => this.move(e));
      frame.addEventListener('pointerup', () => this.up(false)); frame.addEventListener('pointercancel', () => this.up(true));
      frame.addEventListener('dblclick', e => { const text = e.target.closest('[data-text-box]'); if (text) this.openText(text.dataset.textBox); else if (this.canCompose && this.tool === 'frame') this.resetFrame(); });
      frame.addEventListener('wheel', e => {
        const k = Math.exp(-e.deltaY * .0016), box = e.target.closest('[data-text-box]');
        if (!this.canCompose || !box && this.tool !== 'frame') return;
        e.preventDefault();
        if (box) { this.select({ type: 'text', id: box.dataset.textBox }); this.resizeText(this.selectedText.size * k); return; }
        this.pause(); this.zoom(T.framing(this.edit).zoom * k, this.point(e));
      }, { passive: false });
      on('ed-overlay', 'keydown', e => this.nudge(e));
      on('ed-overlay', 'focusin', e => { const node = e.target; if (!node.matches(':focus-visible')) return; this.select(node.dataset.textBox ? { type: 'text', id: node.dataset.textBox } : { type: 'zone', index: Number(node.dataset.zone) }); });
      const crop = $('ed-crop');
      crop.addEventListener('pointerdown', e => { if (e.button !== 0 || !this.canCompose) return; e.preventDefault(); crop.setPointerCapture(e.pointerId); this.setTool('frame'); this.begin('кадр', { crop: { x: e.clientX, y: e.clientY }, base: T.framing(this.edit) }); });
      crop.addEventListener('pointermove', e => {
        const g = this.gesture;
        if (!g?.crop) return;
        const box = $('ed-before-fit').getBoundingClientRect(), dx = (g.crop.x - e.clientX) / box.width * this.rect.w, dy = (g.crop.y - e.clientY) / box.height * this.rect.h;
        this.apply({ ...g.edit, frame: T.drag({ scale: this.settings.scale, source: sizeOf(this.media), out: this.out, frame: g.base }, dx, dy) });
      });
      crop.addEventListener('pointerup', () => this.finish()); crop.addEventListener('pointercancel', () => this.finish(true));

      on('ed-zoom', 'input', e => this.zoom(e.target.value / 100));
      on('ed-frame-reset', 'click', () => this.resetFrame());
      on('ed-safe', 'click', () => { this.safe = !this.safe; this.renderTools(); });
      on('ed-strength', 'input', e => this.change('сила размытия', edit => ({ ...edit, strength: Number(e.target.value) }), 'strength'));
      on('ed-blur-clear', 'click', () => { this.selection = null; this.change('удаление размытия', edit => ({ ...edit, zones: [] })); this.renderOverlay(); });

      $('ed-text-styles').innerHTML = Object.entries(Text.styles).map(([id, label]) => `<button type="button" data-style="${id}" title="${label}" aria-label="${label}"><span class="ed-style is-${id}">Аа</span></button>`).join('');
      $('ed-text-colors').innerHTML = Object.keys(Text.colors).map(id => `<button type="button" data-color="${id}" class="ed-color is-${id}" aria-label="Цвет: ${{ white: 'белый', black: 'чёрный', yellow: 'жёлтый', red: 'красный', blue: 'синий', green: 'зелёный' }[id]}"></button>`).join('');
      on('ed-text', 'input', e => this.setText({ text: e.target.value }));
      on('ed-text', 'keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.target.blur(); } });
      on('ed-text', 'blur', () => { const text = this.selectedText; if (text && !text.text.trim()) this.remove(); });
      on('ed-text-size', 'input', e => this.resizeText(e.target.value / 1000));
      on('ed-text-styles', 'click', e => { const b = e.target.closest('[data-style]'); if (b) this.setText({ style: b.dataset.style }, 'стиль надписи'); });
      on('ed-text-colors', 'click', e => { const b = e.target.closest('[data-color]'); if (b) this.setText({ color: b.dataset.color }, 'цвет надписи'); });
      on('ed-text-add', 'click', () => this.addText()); on('ed-text-delete', 'click', () => this.remove());

      on('ed-speed', 'click', e => { const b = e.target.closest('[data-ed-speed]'); if (b) this.setSpeed(b.dataset.edSpeed); });
      on('ed-speed-value', 'change', e => this.setSpeed(e.target.value));
      on('ed-speed', 'toggle', () => { if ($('ed-speed').open && this.pieces.length > 1) this.select({ type: 'piece', index: this.pieceIndex }); this.renderPiece(); });
      for (const side of ['start', 'end']) on('cm-' + side, 'change', e => { const value = Number(e.target.value); if (Number.isFinite(value)) this.setExact(side, value); this.renderPiece(); });
      on('cm-start-here', 'click', () => this.cutOff('start')); on('cm-end-here', 'click', () => this.cutOff('end'));

      on('ed-mixer', 'toggle', () => { if ($('ed-mixer').open) this.renderMixer(); else this.endTrial(); });
      on('cm-mix-panel', 'input', e => this.mix(e, false)); on('cm-mix-panel', 'change', e => this.mix(e, true));
      on('cm-mix-panel', 'click', e => {
        const answer = e.target.closest('[data-trial]'), track = e.target.closest('[data-mix-remove]')?.closest('.cm-mix-row');
        if (answer) this.endTrial(answer.dataset.trial === 'keep');
        if (track) { this.host.removeTrack(track.dataset.kind, track.dataset.mixTrack); this.rebuild(); this.renderMixer(); }
      });
      on('ed-timeline', 'click', e => { if (e.target.closest('[data-open=sound]')) this.openMixer(); });

      let size = '';
      new ResizeObserver(() => { const now = frame.clientWidth + '|' + $('ed-before-fit').clientWidth; if (!this.media?.probe || now === size) return; size = now; this.fit(); this.paint(); }).observe($('ed-stage'));
      document.addEventListener('visibilitychange', () => { if (document.hidden) this.pause(); });
    }
    resetFrame() { this.change('кадр по центру', edit => { const { frame, ...rest } = edit; return rest; }); }
  }
  window.CreoEditor = Editor;
})();
