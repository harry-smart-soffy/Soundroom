'use strict';
/* Smoke test: health, room create, host verify, synthetic live stream -> HLS + recording, exports. */
const { spawn, execFileSync } = require('child_process');
const http = require('http'); const net = require('net'); const crypto = require('crypto');
const fs = require('fs'); const os = require('os'); const path = require('path');
const PORT = 3457; const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-data-'));
let failures = 0;
const ok = (name, cond, extra = '') => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' — ' + extra : '')); if (!cond) failures++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function wsSend(port, p, chunks) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect(port, '127.0.0.1', () => {
      sock.write(`GET ${p} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let handshook = false;
    sock.on('data', async d => {
      if (handshook) return;
      if (!String(d).includes('101')) return reject(new Error('WS handshake failed: ' + String(d).slice(0, 120)));
      handshook = true;
      for (const c of chunks) {
        const mask = crypto.randomBytes(4);
        const masked = Buffer.from(c.map((b, i) => b ^ mask[i % 4]));
        let head;
        if (c.length < 126) head = Buffer.from([0x82, 0x80 | c.length]);
        else if (c.length < 65536) { head = Buffer.alloc(4); head[0] = 0x82; head[1] = 0x80 | 126; head.writeUInt16BE(c.length, 2); }
        else { head = Buffer.alloc(10); head[0] = 0x82; head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(c.length), 2); }
        sock.write(Buffer.concat([head, mask, masked]));
        await sleep(120);
      }
      await sleep(800);
      sock.write(Buffer.from([0x88, 0x80, 0, 0, 0, 0])); sock.end(); resolve();
    });
    sock.on('error', reject);
  });
}

(async () => {
  const srv = spawn('node', ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT, DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', d => process.stderr.write('[srv] ' + d));
  try {
    for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
    const health = await (await fetch(BASE + '/healthz')).json();
    ok('healthz', health.ok === true);
    const home = await (await fetch(BASE + '/')).text();
    ok('homepage', home.includes('SoundRoom'));

    const room = await (await fetch(BASE + '/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Test Service', host: 'Pastor Test', church: 'Test Church', recording: true }) })).json();
    ok('room created', !!room.id && !!room.token && !!room.hostCode, room.id);
    const pub = await (await fetch(BASE + '/api/rooms/' + room.id)).json();
    ok('public room hides token/code', !pub.token && !pub.hostCode && !pub.tokenHash);
    const bad = await fetch(BASE + `/api/rooms/${room.id}/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'wrong' }) });
    ok('wrong host code rejected', bad.status === 403);
    const good = await fetch(BASE + `/api/rooms/${room.id}/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: room.hostCode }) });
    ok('host code accepted', good.status === 200);

    // synthetic 6s webm/opus tone, like MediaRecorder output
    const webm = path.join(dataDir, 'tone.webm');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
      '-c:a', 'libopus', '-b:a', '64k', webm]);
    const buf = fs.readFileSync(webm);
    const chunks = []; for (let i = 0; i < buf.length; i += 4096) chunks.push(buf.subarray(i, i + 4096));
    await wsSend(PORT, `/ws/host/${room.id}?token=${room.token}`, chunks);
    await sleep(1500);
    const live = await (await fetch(BASE + '/api/rooms/' + room.id)).json();
    console.log('room after stream:', live.status, 'hasRecording:', live.hasRecording);
    const m3u8 = await fetch(`${BASE}/hls/${room.id}/live.m3u8`);
    const m3u8Text = await m3u8.text();
    ok('HLS playlist generated', m3u8.ok && m3u8Text.includes('#EXTM3U'), m3u8Text.split('\n').slice(0, 3).join(' '));

    await fetch(BASE + `/api/rooms/${room.id}/markers`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-host-token': room.token },
      body: JSON.stringify({ label: 'John 3:16', time: 2 }) });
    await fetch(BASE + `/api/rooms/${room.id}/end`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-host-token': room.token }, body: '{}' });
    await sleep(1200);
    const rec = await fetch(BASE + `/api/rooms/${room.id}/recording`, { headers: { 'x-host-token': room.token } });
    const recBuf = Buffer.from(await rec.arrayBuffer());
    ok('server recording downloadable MP3', rec.ok && recBuf.length > 5000, recBuf.length + ' bytes');

    // exports from synthetic wav
    const wav = path.join(dataDir, 'tone.wav');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=5', wav]);
    const wavBuf = fs.readFileSync(wav);
    for (const [fmt, magic] of [['mp3', null], ['wav', 'RIFF'], ['m4a', null], ['whatsapp', null]]) {
      const q = new URLSearchParams({ format: fmt, start: 1, end: 4, gainDb: 3, normalize: 1, fadeIn: 0.5, fadeOut: 0.5,
        title: 'Test Sermon', artist: 'Pastor Test', duration: 5,
        markers: JSON.stringify([{ time: 2, label: 'Romans 8:28' }]) });
      const r = await fetch(BASE + '/api/export?' + q, { method: 'POST', body: wavBuf });
      const b = Buffer.from(await r.arrayBuffer());
      ok(`export ${fmt}`, r.ok && b.length > 1000 && (!magic || b.subarray(0, 4).toString() === magic), b.length + ' bytes');
    }
    const packQ = new URLSearchParams({ format: 'mp3', pack: 1, title: 'Test Sermon', artist: 'Pastor Test',
      markers: JSON.stringify([{ time: 2, label: 'Romans 8:28' }]) });
    const pack = await fetch(BASE + '/api/export?' + packQ, { method: 'POST', body: wavBuf });
    const packBuf = Buffer.from(await pack.arrayBuffer());
    ok('export pack zip', pack.ok && packBuf.subarray(0, 2).toString() === 'PK' && packBuf.includes('markers.txt'), packBuf.length + ' bytes');
  } catch (e) { console.error('ERROR', e); failures++; }
  finally { srv.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); }
  console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL TESTS PASSED');
  process.exit(failures ? 1 : 0);
})();
