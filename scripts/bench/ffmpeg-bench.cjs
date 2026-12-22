'use strict';
/* FFmpeg variants for one clip. node ffmpeg-bench.cjs <clip> <out.json> <label>=<ffmpeg> [<label>=<ffmpeg> …]
   Every variant writes an MP4 next to the JSON (deleted afterwards) and is timed by wall clock. */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const [clip, out, ...bins] = process.argv.slice(2);
const dir = path.dirname(path.resolve(out));
const jitter = 'hue=s=1.02:h=0.8,eq=contrast=1.03';
const cover = (w, h) => `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`;
const x264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28'];
const amf = ['-c:v', 'h264_amf', '-rc', 'cqp', '-qp_i', '28', '-qp_p', '28', '-quality', 'speed'];
const amfBr = ['-c:v', 'h264_amf', '-rc', 'cbr', '-b:v', '10M', '-maxrate', '10M', '-bufsize', '10M', '-quality', 'speed'];
const gpuIn = ['-hwaccel', 'd3d11va', '-hwaccel_output_format', 'd3d11'];
const amfIn = ['-hwaccel', 'amf', '-hwaccel_output_format', 'amf'];
const vkDev = ['-init_hw_device', 'vulkan=vk', '-filter_hw_device', 'vk'];
const vkIn = ['-init_hw_device', 'vulkan=vk', '-hwaccel', 'vulkan', '-hwaccel_device', 'vk', '-hwaccel_output_format', 'vulkan', '-filter_hw_device', 'vk'];
const placebo = (w, h) => `libplacebo=w=${w}:h=${h}:format=yuv420p:contrast=1.03:saturation=1.02:hue=0.014:upscaler=bilinear:downscaler=bilinear:dithering=none`;
const variants = [
  ['now, CPU: colour at full size, 720p, x264', [], ['-vf', `${jitter},${cover(720, 1280)},setsar=1,fps=25,format=yuv420p`, ...x264]],
  ['now, GPU: colour at full size, 720p, AMF', [], ['-vf', `${jitter},${cover(720, 1280)},setsar=1,fps=25,format=yuv420p`, ...amf]],
  ['scale first, 720p, x264', [], ['-vf', `${cover(720, 1280)},setsar=1,${jitter},format=yuv420p`, ...x264]],
  ['1080p, colour, x264', [], ['-vf', `${cover(1080, 1920)},setsar=1,${jitter},format=yuv420p`, ...x264]],
  ['1080p, colour, AMF', [], ['-vf', `${cover(1080, 1920)},setsar=1,${jitter},format=yuv420p`, ...amf]],
  ['1080p, colour nv12, AMF', [], ['-vf', `${cover(1080, 1920)},setsar=1,${jitter},format=nv12`, ...amf]],
  ['1080p, colour, hwupload d3d11, AMF', ['-init_hw_device', 'd3d11va=d3', '-filter_hw_device', 'd3'], ['-vf', `${cover(1080, 1920)},setsar=1,${jitter},format=nv12,hwupload`, ...amf]],
  ['1080p, untouched frames, zero copy AMF', gpuIn, ['', '', ...amfBr]],
  ['720p, vpp_amf scale, zero copy AMF', gpuIn, ['-vf', 'vpp_amf=w=720:h=1280', ...amf], 'vpp_amf'],
  ['720p, AMF decoder + vpp_amf + AMF', amfIn, ['-vf', 'vpp_amf=w=720:h=1280', ...amf], 'vpp_amf'],
  ['1080p, Vulkan decode + libplacebo colour + h264_vulkan', vkIn, ['-vf', placebo(1080, 1920).replace('format=yuv420p', 'format=nv12'), '-c:v', 'h264_vulkan', '-qp', '28'], 'libplacebo'],
  ['1080p, CPU decode + libplacebo + h264_vulkan', vkDev, ['-vf', 'hwupload,' + placebo(1080, 1920).replace('format=yuv420p', 'format=nv12'), '-c:v', 'h264_vulkan', '-qp', '28'], 'libplacebo'],
  ['1080p, CPU decode + libplacebo + x264', vkDev, ['-vf', 'hwupload,' + placebo(1080, 1920) + ',hwdownload,format=yuv420p', ...x264], 'libplacebo'],
  ['two formats, one decode, x264 1080x1920 + 1080x1080', [], ['split', `[0:v]split=2[a][b];[a]${cover(1080, 1920)},setsar=1,${jitter},format=yuv420p[va];[b]${cover(1080, 1080)},setsar=1,${jitter},format=yuv420p[vb]`, ...x264]],
  ['two formats, one decode, AMF 1080x1920 + 1080x1080', [], ['split', `[0:v]split=2[a][b];[a]${cover(1080, 1920)},setsar=1,${jitter},format=yuv420p[va];[b]${cover(1080, 1080)},setsar=1,${jitter},format=yuv420p[vb]`, ...amf]],
  ['decode only, CPU', [], ['null']],
  ['decode only, d3d11va kept on the GPU', gpuIn, ['null']]
];
const only = process.env.BENCH_ONLY ? new RegExp(process.env.BENCH_ONLY) : null;
const limit = process.env.BENCH_SECONDS ? ['-t', process.env.BENCH_SECONDS] : [];
const results = [];
for (const bin of bins) {
  const at = bin.indexOf('='), label = bin.slice(0, at), exe = bin.slice(at + 1);
  const filters = spawnSync(exe, ['-hide_banner', '-filters'], { encoding: 'utf8' }).stdout || '';
  const version = (spawnSync(exe, ['-version'], { encoding: 'utf8' }).stdout || '').split('\n')[0];
  console.log('\n== ' + label + ' · ' + version);
  for (const [name, inputFlags, tail, needs] of variants) {
    if (only && !only.test(name)) continue;
    if (needs && !filters.includes(' ' + needs + ' ')) { results.push({ label, name, skipped: 'no ' + needs }); continue; }
    const file = path.join(dir, 'bench-out.mp4'), second = path.join(dir, 'bench-out2.mp4');
    const args = ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...inputFlags, ...limit, '-i', clip];
    if (tail[0] === 'null') args.push('-map', '0:v:0', '-f', 'null', '-');
    else if (tail[0] === 'split') args.push('-filter_complex', tail[1], '-map', '[va]', ...tail.slice(2), file, '-map', '[vb]', ...tail.slice(2), second);
    else args.push('-map', '0:v:0', ...tail.filter(Boolean), '-an', '-movflags', '+faststart', file);
    const start = performance.now();
    const run = spawnSync(exe, args, { encoding: 'utf8', timeout: 180000 });
    const seconds = +((performance.now() - start) / 1000).toFixed(2);
    const row = { label, name, seconds };
    if (run.status !== 0) { row.error = String(run.stderr || run.error || '').trim().split('\n').slice(0, 3).join(' | ').slice(0, 400); }
    else if (tail[0] !== 'null') row.mb = +(fs.statSync(file).size / 1e6).toFixed(1);
    results.push(row);
    console.log(JSON.stringify(row));
    for (const f of [file, second]) fs.rmSync(f, { force: true });
  }
}
fs.writeFileSync(out, JSON.stringify(results, null, 2));
