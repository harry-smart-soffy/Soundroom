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

function wsFrame(opcode, payload) {
  const mask = crypto.randomBytes(4);
  const masked = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
  let head;
  if (payload.length < 126) head = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
  else if (payload.length < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 0x80 | 126; head.writeUInt16BE(payload.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(payload.length), 2); }
  return Buffer.concat([head, mask, masked]);
}
function wsClient(port, p) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect(port, '127.0.0.1', () => {
      sock.write(`GET ${p} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    const client = { sock, messages: [], waiters: [],
      send(obj) { sock.write(wsFrame(0x1, Buffer.from(JSON.stringify(obj)))); },
      waitFor(pred, ms = 4000) {
        const found = client.messages.find(pred);
        if (found) return Promise.resolve(found);
        return new Promise((res, rej) => {
          const w = { pred, res }; client.waiters.push(w);
          setTimeout(() => rej(new Error('ws waitFor timeout; got ' + JSON.stringify(client.messages.map(m => m.type)))), ms);
        });
      },
      close() { try { sock.write(wsFrame(0x8, Buffer.alloc(0))); } catch {} sock.end(); } };
    let buf = Buffer.alloc(0), handshook = false;
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      if (!handshook) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        if (!String(buf.subarray(0, idx)).includes('101')) return reject(new Error('WS handshake failed: ' + String(buf).slice(0, 160)));
        handshook = true; buf = buf.subarray(idx + 4); resolve(client);
      }
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f; let len = buf[1] & 0x7f; let off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + len) return;
        const payload = buf.subarray(off, off + len); buf = buf.subarray(off + len);
        if (opcode === 0x1) {
          let m; try { m = JSON.parse(payload.toString()); } catch { continue; }
          client.messages.push(m);
          client.waiters = client.waiters.filter(w => { if (w.pred(m)) { w.res(m); return false; } return true; });
        }
      }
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
    const meetingJs = await (await fetch(BASE + '/meeting.js')).text();
    ok('diagnostics + test sound UI served', meetingJs.includes('Audio diagnostics')
      && meetingJs.includes('audio track received') && meetingJs.includes('Test sound playing'));
    const mixerJs = await (await fetch(BASE + '/mixer.js')).text();
    ok('mixer engine served with church presets', mixerJs.includes('Worship / Choir')
      && mixerJs.includes('Branch Meeting') && mixerJs.includes('channelGain'));
    const meetingFull = meetingJs;
    ok('mixer panel UI served (strips, speaker, USB mixer)',
      meetingFull.includes('Audio mixer') && meetingFull.includes('USB mixer')
      && meetingFull.includes('Test speaker') && meetingFull.includes('Noise gate')
      && meetingFull.includes('setSinkId'));
    const Mixer = require('../public/mixer.js');
    const preaching = Mixer.applyPreset(Mixer.defaults(), 'preaching');
    ok('preset preaching values', preaching.preset === 'preaching' && preaching.mid === 3 && preaching.gate === 8);
    const worship = Mixer.applyPreset(preaching, 'worship');
    ok('preset worship: no gate/echo processing for choir', worship.gate === 0
      && worship.echoCancellation === false && worship.bass === 3);
    const st = Mixer.sanitize({ master: 999, gain: -5, channels: {
      a: { volume: 50 }, b: { volume: 100, solo: true }, c: { volume: 100, muted: true } } });
    ok('mixer state clamped', st.master === 150 && st.gain === 0);
    ok('channel gain: solo isolates, mute silences',
      Mixer.channelGain(st, 'a') === 0 && Mixer.channelGain(st, 'c') === 0
      && Math.abs(Mixer.channelGain(st, 'b') - 1.5) < 0.001);
    ok('unknown preset keeps state', Mixer.applyPreset(st, 'nope').master === 150);
    // many simultaneous sound sources: mix-bus math + state
    const srcs = Mixer.sanitizeSources([
      { id: 'mic1', type: 'device', deviceId: 'dev-a', label: 'Mic 1', gain: 100 },
      { id: 'usb', type: 'device', deviceId: 'dev-b', label: 'USB mixer', gain: 50, processing: 'mic' },
      { id: 'music', type: 'file', label: 'Music 1', gain: 80, solo: true },
      { id: 'bad', type: 'bogus', gain: 999 },
    ]);
    ok('sources sanitized + clamped', srcs.length === 4 && srcs[3].type === 'device'
      && srcs[3].gain === 200 && srcs[1].processing === 'mic' && srcs[0].processing === 'mixer');
    ok('source solo isolates other sources and primary',
      Mixer.sourceGain(srcs, 'mic1') === 0 && Mixer.sourceGain(srcs, 'music') === 0.8
      && Mixer.primaryGain(srcs, false, false) === 0
      && Mixer.primaryGain(srcs, true, false) === 1);
    const noSolo = srcs.map(x => ({ ...x, solo: false }));
    ok('sources mix together when no solo',
      Mixer.sourceGain(noSolo, 'mic1') === 1 && Mixer.sourceGain(noSolo, 'usb') === 0.5
      && Mixer.primaryGain(noSolo, false, false) === 1
      && Mixer.primaryGain(noSolo, false, true) === 0);
    ok('muted source silent, others keep playing',
      Mixer.sourceGain(noSolo.map(x => x.id === 'usb' ? { ...x, muted: true } : x), 'usb') === 0);
    ok('duplicate device detection (incl. main input)',
      Mixer.duplicateDevices(srcs, 'dev-a').join() === 'mic1'
      && Mixer.duplicateDevices([...srcs, { id: 'dup', type: 'device', deviceId: 'dev-b' }], '').join() === 'dup');
    ok('source labels auto-number', Mixer.nextSourceLabel(srcs, 'device') === 'Source 1'
      && Mixer.nextSourceLabel([{ label: 'Music 1' }], 'file') === 'Music 2');
    ok('programme master clamped + sources persist in state',
      Mixer.sanitize({ programmeMaster: 999, sources: srcs }).programmeMaster === 150
      && Mixer.sanitize({ sources: srcs }).sources.length === 4);
    ok('multi-source UI served (add/test-all/music/tone)',
      meetingFull.includes('Add sound source') && meetingFull.includes('Test all sources')
      && meetingFull.includes('Music / backing-track') && meetingFull.includes('Test tone source')
      && meetingFull.includes('Programme master') && mixerJs.includes('primaryIn')
      && mixerJs.includes('createMediaElementSource'));
    const appJs = await (await fetch(BASE + '/app.js')).text();
    ok('host chain applies mixer (EQ/comp/limiter to HLS+recording)',
      appJs.includes('sr-mixer-change') && appJs.includes('createBiquadFilter')
      && appJs.includes('limiter'));
    ok('header uses displayStatus (no stale Waiting)', appJs.includes('displayStatus') && appJs.includes('In meeting — live now'));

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

    // ---- meeting signaling: roster, signal relay, chat, host controls, lock/admit ----
    const mroom = await (await fetch(BASE + '/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Sunday Service', minister: 'Minister Test', church: 'HQ Branch',
        date: '2026-12-21', topic: '', mode: 'meeting' }) })).json();
    ok('meeting room mode', mroom.mode === 'meeting' && mroom.locked === false);
    ok('programme fields stored', mroom.church === 'HQ Branch' && mroom.minister === 'Minister Test'
      && mroom.date === '2026-12-21' && mroom.service === 'Sunday Service');
    const edited = await (await fetch(BASE + `/api/rooms/${mroom.id}/settings`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-host-token': mroom.token },
      body: JSON.stringify({ topic: 'Walking in Faith' }) })).json();
    ok('topic editable live by host', edited.topic === 'Walking in Faith');
    const pubTopic = await (await fetch(BASE + '/api/rooms/' + mroom.id)).json();
    ok('topic visible to participants without rejoin', pubTopic.topic === 'Walking in Faith');
    const hostWs = await wsClient(PORT, `/ws/room/${mroom.id}?role=host&token=${mroom.token}&peerId=hostpeer&name=Pastor%20Test&branch=HQ&mic=1&camera=1`);
    const hostWelcome = await hostWs.waitFor(m => m.type === 'welcome');
    ok('host admitted to meeting', hostWelcome.admitted === true && hostWelcome.role === 'host');
    const guestWs = await wsClient(PORT, `/ws/room/${mroom.id}?role=participant&peerId=guestpeer&name=Branch%20A&branch=Ikeja&mic=1&camera=1`);
    const guestWelcome = await guestWs.waitFor(m => m.type === 'welcome');
    ok('participant admitted (unlocked)', guestWelcome.admitted === true);
    const roster = await hostWs.waitFor(m => m.type === 'roster' && m.peers.length === 2);
    ok('roster shows host + branch with labels', roster.peers.some(p => p.branch === 'Ikeja' && p.camera));
    guestWs.send({ type: 'signal', to: 'hostpeer', data: { description: { type: 'offer', sdp: 'fake-sdp' } } });
    const relayed = await hostWs.waitFor(m => m.type === 'signal');
    ok('WebRTC signal relayed peer-to-peer', relayed.from === 'guestpeer' && relayed.data.description.sdp === 'fake-sdp');
    guestWs.send({ type: 'chat', text: 'Amen from Ikeja', msgId: 'guestpeer-1-abc' });
    const chat = await hostWs.waitFor(m => m.type === 'chat');
    ok('chat broadcast with branch', chat.text === 'Amen from Ikeja' && chat.branch === 'Ikeja');
    const chatEcho = await guestWs.waitFor(m => m.type === 'chat');
    ok('chat echo carries msgId for client dedupe (no duplicates)', chatEcho.msgId === 'guestpeer-1-abc');
    guestWs.send({ type: 'host-control', action: 'mute', target: 'hostpeer' });
    const denied = await guestWs.waitFor(m => m.type === 'error');
    ok('participant cannot use host controls', /Host controls/.test(denied.message));
    hostWs.send({ type: 'host-control', action: 'mute', target: 'guestpeer' });
    const muteCtl = await guestWs.waitFor(m => m.type === 'control' && m.action === 'mute');
    ok('host mute reaches participant', !!muteCtl);
    hostWs.send({ type: 'host-control', action: 'set-mode', mode: 'broadcast' });
    const modeMsg = await guestWs.waitFor(m => m.type === 'mode');
    ok('broadcast mode broadcast to participants', modeMsg.mode === 'broadcast');
    hostWs.send({ type: 'host-control', action: 'set-mode', mode: 'meeting' });
    hostWs.send({ type: 'host-control', action: 'set-locked', locked: true });
    await hostWs.waitFor(m => m.type === 'roster' && m.room.locked === true);
    const lateWs = await wsClient(PORT, `/ws/room/${mroom.id}?role=participant&peerId=latepeer&name=Late%20Branch`);
    const lateWelcome = await lateWs.waitFor(m => m.type === 'welcome');
    ok('locked room puts newcomer in waiting room', lateWelcome.admitted === false);
    lateWs.send({ type: 'chat', text: 'can anyone hear me' });
    const waitingMsg = await lateWs.waitFor(m => m.type === 'waiting');
    ok('waiting participant cannot chat/signal yet', !!waitingMsg);
    hostWs.send({ type: 'host-control', action: 'admit', target: 'latepeer' });
    const admittedMsg = await lateWs.waitFor(m => m.type === 'admitted');
    ok('host admits from waiting room', !!admittedMsg);
    const pubMeeting = await (await fetch(BASE + '/api/rooms/' + mroom.id)).json();
    ok('public room counts participants, hides secrets', pubMeeting.participants === 3 && !pubMeeting.token && !pubMeeting.hostCode);
    ok('meeting-active status not stale Waiting', pubMeeting.displayStatus === 'meeting' && pubMeeting.meetingActive === true
      && pubMeeting.hostPresent === true && pubMeeting.broadcastLive === false,
      pubMeeting.displayStatus);
    const rosterRoom = await hostWs.waitFor(m => m.type === 'roster' && m.room.displayStatus === 'meeting');
    ok('roster room carries displayStatus for header', !!rosterRoom);
    hostWs.close(); guestWs.close(); lateWs.close();
    await sleep(300);
  } catch (e) { console.error('ERROR', e); failures++; }
  finally { srv.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); }
  console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL TESTS PASSED');
  process.exit(failures ? 1 : 0);
})();
