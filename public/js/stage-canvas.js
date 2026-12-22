/* Paints one frame of the viewer: the clip placed, blurred and faded the way the export does it.
   All numbers come from CreoTimeline, the same model the engine reads. Chromium draws this canvas on the graphics
   card; on a machine without one the same code still works on the processor. */
(() => {
  'use strict';
  const T = window.CreoTimeline;

  class StageCanvas {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.scratch = document.createElement('canvas').getContext('2d');
      this.back = document.createElement('canvas').getContext('2d');
    }

    /** Pixels behind a frame shown `width` CSS pixels wide; never more than the real output has. */
    resize(out, width) {
      const k = Math.min(1, width * (window.devicePixelRatio || 1) / out[0]);
      const w = Math.max(2, Math.round(out[0] * k)), h = Math.max(2, Math.round(out[1] * k));
      if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    }

    /** picture: <video>, <img> or canvas; source and out: sizes in pixels; sprites: texts already drawn at the size of
        this canvas; dim: 0…1 of the closing fade. Returns the place of the whole picture in output pixels. */
    paint({ picture, source, out, scale, frame, crop = 0, zones = null, sprites = [], dim = 0 }) {
      const { ctx, canvas } = this, k = canvas.width / out[0];
      const rect = T.placement({ scale, source, out, frame, crop });
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.filter = 'none';
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (picture) {
        ctx.imageSmoothingQuality = 'medium';
        if (scale === 'blur' && (rect.w < out[0] - 2 || rect.h < out[1] - 2)) this.backdrop(picture, source, out);
        ctx.drawImage(picture, rect.x * k, rect.y * k, rect.w * k, rect.h * k);
        if (zones?.zones?.length) this.blurZones(zones, rect, out, k);
        for (const sprite of sprites) ctx.drawImage(sprite.canvas, sprite.x, sprite.y);
        if (dim > 0) { ctx.globalAlpha = Math.min(1, dim); ctx.fillRect(0, 0, canvas.width, canvas.height); }
      }
      return rect;
    }

    /** The clip itself over the whole frame, small and soft: a twelfth of the size, like the export. */
    backdrop(picture, source, out) {
      const w = Math.max(16, Math.round(out[0] / 12)), h = Math.max(16, Math.round(out[1] / 12)), sigma = Math.min(w, h) / 22, bleed = Math.ceil(sigma * 3);
      const cover = T.placement({ scale: 'crop', source, out: [w, h] }), { back, ctx, canvas } = this;
      back.canvas.width = w + bleed * 2; back.canvas.height = h + bleed * 2;
      back.imageSmoothingQuality = 'medium';
      // The picture reaches past the edges, so the blur never mixes in emptiness there.
      const kx = back.canvas.width / w, ky = back.canvas.height / h;
      back.drawImage(picture, cover.x * kx, cover.y * ky, cover.w * kx, cover.h * ky);
      const px = canvas.width / w;
      ctx.filter = `blur(${sigma * px}px) saturate(1.1)`;
      ctx.drawImage(back.canvas, -bleed * px, -bleed * canvas.height / h, back.canvas.width * px, back.canvas.height * canvas.height / h);
      ctx.filter = 'none';
      ctx.globalAlpha = .09;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalAlpha = 1;
    }

    blurZones(edit, rect, out, k) {
      const { ctx, scratch, canvas } = this, sigma = T.blurSigma(edit.strength, out) * k, margin = Math.ceil(sigma * 3);
      for (const zone of T.zoneRects(edit, rect, out)) {
        const x = Math.max(0, Math.floor(zone.x * k) - margin), y = Math.max(0, Math.floor(zone.y * k) - margin);
        const w = Math.min(canvas.width, Math.ceil((zone.x + zone.w) * k) + margin) - x, h = Math.min(canvas.height, Math.ceil((zone.y + zone.h) * k) + margin) - y;
        if (w < 2 || h < 2) continue;
        scratch.canvas.width = w; scratch.canvas.height = h;
        scratch.drawImage(canvas, x, y, w, h, 0, 0, w, h);
        ctx.save();
        ctx.beginPath(); ctx.rect(zone.x * k, zone.y * k, zone.w * k, zone.h * k); ctx.clip();
        ctx.filter = `blur(${sigma}px)`;
        ctx.drawImage(scratch.canvas, x, y);
        ctx.restore();
      }
    }
  }
  window.CreoStageCanvas = StageCanvas;
})();
