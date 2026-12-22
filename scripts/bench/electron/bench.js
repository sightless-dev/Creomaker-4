'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { ipcRenderer } = require('electron');
const MB = require(path.join(__dirname, 'mediabunny.min.cjs')) // npm i mediabunny, copy dist/bundles/mediabunny.min.cjs here;
const query = new URLSearchParams(location.search);
const clip = query.get('clip'), limit = Number(query.get('seconds')) || Infinity;

const VS = `#version 300 es
in vec2 p;out vec2 uv;uniform vec4 crop;void main(){uv=crop.xy+(p*.5+.5)*crop.zw;gl_Position=vec4(p.x,-p.y,0,1);}`;
const FS = `#version 300 es
precision mediump float;in vec2 uv;out vec4 o;uniform sampler2D t;uniform float contrast,saturation;
void main(){vec3 c=texture(t,uv).rgb;float y=dot(c,vec3(.2126,.7152,.0722));c=mix(vec3(y),c,saturation);c=(c-.5)*contrast+.5;o=vec4(c,1);}`;

function compositor(width, height) {
  const canvas = new OffscreenCanvas(width, height);
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, desynchronized: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program); gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(gl.getAttribLocation(program, 'p'));
  gl.vertexAttribPointer(gl.getAttribLocation(program, 'p'), 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.uniform1f(gl.getUniformLocation(program, 'contrast'), 1.03);
  gl.uniform1f(gl.getUniformLocation(program, 'saturation'), 1.02);
  const cropAt = gl.getUniformLocation(program, 'crop');
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    canvas, renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    draw(frame) {
      const source = frame.displayWidth / frame.displayHeight, target = width / height;
      const cw = source > target ? target / source : 1, ch = source > target ? 1 : source / target;
      gl.viewport(0, 0, width, height);
      gl.uniform4f(cropAt, (1 - cw) / 2, (1 - ch) / 2, cw, ch);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  };
}

async function openClip() {
  const input = new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BufferSource(fs.readFileSync(clip)) });
  const track = await input.getPrimaryVideoTrack();
  return { track, config: await track.getDecoderConfig(), sink: new MB.EncodedPacketSink(track) };
}

async function run({ name, outputs = [], hardwareDecode = 'prefer-hardware', hardwareEncode = 'prefer-hardware', bitrate = 10e6, latencyMode = 'quality' }) {
  const { sink, config } = await openClip();
  const stats = { name, frames: 0, bytes: 0, outputs };
  let failure = null;
  const targets = [];
  for (const [w, h] of outputs) {
    const comp = compositor(w, h);
    stats.renderer = comp.renderer;
    const encoderConfig = { codec: 'avc1.640033', width: w, height: h, bitrate: w * h > 1.2e6 ? bitrate : bitrate / 2, framerate: 30, hardwareAcceleration: hardwareEncode, latencyMode, avc: { format: 'annexb' } };
    const support = await VideoEncoder.isConfigSupported(encoderConfig).catch(e => ({ supported: false, error: e.message }));
    if (!support.supported) { stats.skipped = 'encoder unsupported ' + w + 'x' + h + ' ' + hardwareEncode; return stats; }
    const encoder = new VideoEncoder({ output: chunk => { stats.bytes += chunk.byteLength; }, error: e => { failure = e; } });
    encoder.configure(encoderConfig);
    targets.push({ comp, encoder });
  }
  const queue = [];
  const decoder = new VideoDecoder({ output: frame => queue.push(frame), error: e => { failure = e; } });
  const decoderConfig = { ...config, hardwareAcceleration: hardwareDecode, optimizeForLatency: false };
  const decodable = await VideoDecoder.isConfigSupported(decoderConfig).catch(() => ({ supported: false }));
  if (!decodable.supported) { stats.skipped = 'decoder unsupported ' + hardwareDecode; return stats; }
  decoder.configure(decoderConfig);
  const wait = () => new Promise(resolve => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); resolve(); }; c.port2.postMessage(0); });
  const t0 = performance.now();
  let drawMs = 0;
  const consume = () => {
    while (queue.length) {
      const frame = queue.shift(), start = performance.now();
      for (const { comp, encoder } of targets) {
        comp.draw(frame);
        const out = new VideoFrame(comp.canvas, { timestamp: frame.timestamp, duration: frame.duration || undefined, alpha: 'discard' });
        encoder.encode(out, { keyFrame: stats.frames % 60 === 0 });
        out.close();
      }
      stats.format ||= frame.format; stats.coded ||= [frame.codedWidth, frame.codedHeight];
      frame.close(); stats.frames++; drawMs += performance.now() - start;
    }
  };
  for await (const packet of sink.packets()) {
    if (failure) throw failure;
    if (packet.timestamp > limit) break;
    decoder.decode(packet.toEncodedVideoChunk());
    while (decoder.decodeQueueSize > 12 || targets.some(t => t.encoder.encodeQueueSize > 8)) { consume(); await wait(); if (failure) throw failure; }
    consume();
  }
  const flushed = decoder.flush();
  let finished = false; flushed.finally(() => { finished = true; });
  while (!finished || queue.length) { consume(); await wait(); if (failure) throw failure; }
  await flushed;
  for (const { encoder } of targets) { await encoder.flush(); encoder.close(); }
  decoder.close();
  stats.seconds = +((performance.now() - t0) / 1000).toFixed(2);
  stats.fps = Math.round(stats.frames / stats.seconds);
  stats.submitMsPerFrame = +(drawMs / Math.max(1, stats.frames)).toFixed(2);
  return stats;
}

(async () => {
  const results = [];
  const plan = [
    { name: 'warm-up decode', outputs: [] },
    { name: 'decode only (GPU)', outputs: [] },
    { name: 'decode only (CPU)', outputs: [], hardwareDecode: 'prefer-software' },
    { name: 'GPU decode, shader, GPU encode 720x1280', outputs: [[720, 1280]] },
    { name: 'GPU decode, shader, GPU encode 1080x1920', outputs: [[1080, 1920]] },
    { name: 'same, latencyMode realtime 1080x1920', outputs: [[1080, 1920]], latencyMode: 'realtime' },
    { name: 'CPU decode, shader, GPU encode 1080x1920', outputs: [[1080, 1920]], hardwareDecode: 'prefer-software' },
    { name: 'two formats at once 1080x1920 + 1080x1080', outputs: [[1080, 1920], [1080, 1080]] },
    { name: 'GPU decode, shader, any encoder 1080x1920', outputs: [[1080, 1920]], hardwareEncode: 'no-preference' }
  ];
  for (const step of plan) {
    try { results.push(await run(step)); } catch (e) { results.push({ name: step.name, error: String(e?.message || e) }); }
    console.log(JSON.stringify(results.at(-1)));
  }
  ipcRenderer.send('done', { results });
})().catch(e => ipcRenderer.send('done', { error: String(e?.stack || e) }));
