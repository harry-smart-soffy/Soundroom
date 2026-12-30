'use strict';
/* SoundRoom — church live meeting/broadcast + recording studio.
   Zero-dependency Node server. Host audio: MediaRecorder -> WebSocket -> ffmpeg -> HLS.
   Room-code MVP (no accounts, no Google auth). Admin concept: ADMIN_EMAIL env. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { URL } = require('url');

const PORT = process.env.PORT || 3000;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC = path.join(__dirname, 'public');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || '';
const MAX_UPLOAD = 200 * 1024 * 1024;
fs.mkdirSync(DATA, { recursive: true });

const rooms = new Map(); // id -> room
const sseClients = new Map(); // id -> Set<res>
const peers = new Map(); // room id -> Map peerId -> peer (runtime only, never persisted)
const roomRuntime = new Map(); // room id -> { spotlightId }

function sha(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function randId() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let id; do { id = Array.from(crypto.randomBytes(6), b => chars[b % chars.length]).join(''); } while (rooms.has(id));
  return id;
}
function roomDir(id) { return path.join(DATA, 'rooms', id); }
function peerList(id) {
  return [...(peers.get(id) || new Map()).values()].map(p => ({
    id: p.id, name: p.name, branch: p.branch, role: p.role, mic: p.mic, camera: p.camera,
    hand: p.hand, screen: p.screen, admitted: p.admitted, joinedAt: p.joinedAt }));
}
function publicRoom(r) {
  const list = peerList(r.id);
  const admitted = list.filter(p => p.admitted);
  const hostPresent = admitted.some(p => p.role === 'host');
  const meetingActive = r.status !== 'ended' && admitted.length > 0;
  // Broadcast (HLS) status is r.status; a meeting can be in session before/
  // without the HLS pipeline, so expose an effective display status too.
  const displayStatus = r.status === 'ended' ? 'ended'
    : r.status === 'live' ? 'live'
    : meetingActive ? 'meeting' : 'waiting';
  return { id: r.id, title: r.title, service: r.title, host: r.host, minister: r.host,
    church: r.church, date: r.date || '', topic: r.topic || '', status: r.status,
    displayStatus, meetingActive, hostPresent, broadcastLive: r.status === 'live',
    mode: r.mode || 'meeting', locked: !!r.locked,
    recording: r.recording, createdAt: r.createdAt, startedAt: r.startedAt, endedAt: r.endedAt,
    listeners: (sseClients.get(r.id) || new Set()).size,
    participants: list.filter(p => p.admitted).length,
    waiting: list.filter(p => !p.admitted).length,
    hasRecording: !!(r.recordingFile && fs.existsSync(r.recordingFile)),
    markers: r.markers, take: r.take };
}
function saveRoom(r) {
  try { fs.mkdirSync(roomDir(r.id), { recursive: true });
    const { ffmpeg, ws, ...rest } = r;
    fs.writeFileSync(path.join(roomDir(r.id), 'room.json'), JSON.stringify(rest, null, 2));
  } catch (e) { console.error('saveRoom', e.message); }
}
function loadRooms() {
  const base = path.join(DATA, 'rooms');
  if (!fs.existsSync(base)) return;
  for (const id of fs.readdirSync(base)) {
    try { const r = JSON.parse(fs.readFileSync(path.join(base, id, 'room.json'), 'utf8'));
      if (r.status === 'live') r.status = 'ended';
      r.mode = r.mode === 'broadcast' ? 'broadcast' : 'meeting';
      r.locked = !!r.locked; r.date = r.date || ''; r.topic = r.topic || '';
      rooms.set(r.id, r); } catch {}
  }
}
loadRooms();

function broadcast(id) {
  const r = rooms.get(id); if (!r) return;
  const msg = `data: ${JSON.stringify(publicRoom(r))}\n\n`;
  for (const res of (sseClients.get(id) || [])) { try { res.write(msg); } catch {} }
}
function isHost(r, token) { return token && (sha(token) === r.tokenHash || String(token) === r.hostCode); }
function hostToken(req, url, body) {
  return req.headers['x-host-token'] || url.searchParams.get('token') || (body && body.token) || '';
}
function json(res, code, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) });
  res.end(b);
}
function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) { const b = await readBody(req); return b.length ? JSON.parse(b.toString()) : {}; }
function clean(s, max = 120) { return String(s || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, max); }

/* ---------- ffmpeg live pipeline ---------- */
function startPipeline(r) {
  const dir = roomDir(r.id); const hlsDir = path.join(dir, 'hls');
  fs.rmSync(hlsDir, { recursive: true, force: true }); fs.mkdirSync(hlsDir, { recursive: true });
  r.take = (r.take || 0) + 1;
  const recFile = path.join(dir, `recording-take${r.take}.mp3`);
  const args = ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
    '-map', '0:a', '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-ar', '48000',
    '-f', 'hls', '-hls_time', '2', '-hls_list_size', '8',
    '-hls_flags', 'delete_segments+append_list+independent_segments',
    '-hls_segment_filename', path.join(hlsDir, 'seg%05d.ts'), path.join(hlsDir, 'live.m3u8')];
  if (r.recording) {
    args.push('-map', '0:a', '-c:a', 'libmp3lame', '-b:a', '128k', '-ac', '2', '-ar', '48000',
      '-metadata', `title=${r.title}`, '-metadata', `artist=${r.host || r.church || 'SoundRoom'}`,
      '-metadata', `album=${r.church || 'SoundRoom'}`,
      ...(r.date ? ['-metadata', `date=${r.date}`] : []),
      ...(r.topic ? ['-metadata', `comment=Topic: ${r.topic}`] : []), recFile);
    r.recordingFile = recFile;
  }
  const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
  ff.stderr.on('data', d => console.error(`[ffmpeg ${r.id}]`, String(d).slice(0, 300)));
  ff.stdin.on('error', () => {});
  ff.on('exit', code => { console.log(`[ffmpeg ${r.id}] exit ${code}`);
    if (r.ffmpeg === ff) { r.ffmpeg = null; if (r.status === 'live') { r.status = 'ended'; r.endedAt = Date.now(); saveRoom(r); broadcast(r.id); } } });
  r.ffmpeg = ff;
  return ff;
}
function stopPipeline(r) {
  if (r.ffmpeg) { try { r.ffmpeg.stdin.end(); } catch {} }
}

/* ---------- WebSocket (minimal RFC6455 server) ---------- */
function wsAccept(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return false; }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  return true;
}
function wsSend(socket, text) {
  if (socket.destroyed || !socket.writable) return;
  const payload = Buffer.from(text);
  let head;
  if (payload.length < 126) head = Buffer.from([0x81, payload.length]);
  else if (payload.length < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(payload.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(payload.length), 2); }
  try { socket.write(Buffer.concat([head, payload])); } catch {}
}
function wsParse(socket, onFrame, onClose) {
  let buf = Buffer.alloc(0); let fragments = [];
  socket.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f; const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f; let off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > 8 * 1024 * 1024) { socket.destroy(); return; }
      const maskLen = masked ? 4 : 0;
      if (buf.length < off + maskLen + len) return;
      let payload = buf.subarray(off + maskLen, off + maskLen + len);
      if (masked) { const mask = buf.subarray(off, off + 4); payload = Buffer.from(payload.map((b, i) => b ^ mask[i % 4])); }
      buf = buf.subarray(off + maskLen + len);
      if (opcode === 0x8) { try { socket.end(); } catch {} if (onClose) onClose(); return; }
      else if (opcode === 0x9) { try { socket.write(Buffer.from([0x8a, 0])); } catch {} }
      else if (opcode === 0x0) { fragments.push(payload); if (fin) { onFrame(0x1, Buffer.concat(fragments)); fragments = []; } }
      else if (fin) onFrame(opcode, payload);
      else fragments = [payload];
    }
  });
  socket.on('close', () => { if (onClose) onClose(); });
  socket.on('error', () => { if (onClose) onClose(); });
}

/* ---------- Meeting signaling (WebRTC mesh) ---------- */
function runtime(id) {
  if (!roomRuntime.has(id)) roomRuntime.set(id, { spotlightId: null });
  return roomRuntime.get(id);
}
function sendPeer(peer, obj) { wsSend(peer.socket, JSON.stringify(obj)); }
function rosterMsg(r, selfId) {
  return { type: 'roster', selfId, room: publicRoom(r), peers: peerList(r.id),
    spotlightId: runtime(r.id).spotlightId };
}
function broadcastRoster(r) {
  for (const peer of (peers.get(r.id) || new Map()).values()) {
    const msg = rosterMsg(r, peer.id);
    if (!peer.admitted) msg.peers = msg.peers.filter(p => p.id === peer.id);
    sendPeer(peer, msg);
  }
  broadcast(r.id);
}
function broadcastMeeting(r, obj, exceptId) {
  for (const peer of (peers.get(r.id) || new Map()).values())
    if (peer.admitted && peer.id !== exceptId) sendPeer(peer, obj);
}
function handleMeetingSocket(req, socket, url, r) {
  const q = url.searchParams;
  const role = q.get('role') === 'host' && isHost(r, q.get('token')) ? 'host' : 'participant';
  if (q.get('role') === 'host' && role !== 'host') {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return;
  }
  if (!wsAccept(req, socket)) return;
  if (!peers.has(r.id)) peers.set(r.id, new Map());
  const map = peers.get(r.id);
  let peerId = clean(q.get('peerId'), 40).replace(/[^\w-]/g, '');
  if (!peerId || map.has(peerId)) peerId = crypto.randomBytes(8).toString('hex');
  const peer = { id: peerId, socket, role,
    name: clean(q.get('name'), 60) || (role === 'host' ? (r.host || 'Host') : 'Guest'),
    branch: clean(q.get('branch'), 60) || (role === 'host' ? r.church : ''),
    mic: q.get('mic') === '1', camera: q.get('camera') === '1',
    hand: false, screen: false,
    admitted: role === 'host' || !r.locked, joinedAt: Date.now() };
  map.set(peerId, peer);
  sendPeer(peer, { type: 'welcome', selfId: peerId, role, admitted: peer.admitted });
  broadcastRoster(r);
  let closed = false;
  const cleanup = () => {
    if (closed) return; closed = true;
    if (map.get(peerId) === peer) map.delete(peerId);
    if (runtime(r.id).spotlightId === peerId) runtime(r.id).spotlightId = null;
    broadcastMeeting(r, { type: 'peer-left', peerId });
    broadcastRoster(r);
  };
  wsParse(socket, (opcode, payload) => {
    if (opcode !== 0x1) return;
    let msg; try { msg = JSON.parse(payload.toString()); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'ping') { sendPeer(peer, { type: 'pong', t: msg.t }); return; }
    if (!peer.admitted && msg.type !== 'leave') {
      sendPeer(peer, { type: 'waiting', message: 'Waiting for the host to admit you.' }); return;
    }
    switch (msg.type) {
      case 'signal': {
        const target = map.get(String(msg.to || ''));
        if (target && target.admitted) sendPeer(target, { type: 'signal', from: peerId, data: msg.data });
        break;
      }
      case 'state': {
        if (typeof msg.mic === 'boolean') peer.mic = msg.mic;
        if (typeof msg.camera === 'boolean') peer.camera = msg.camera;
        if (typeof msg.hand === 'boolean') peer.hand = msg.hand;
        if (typeof msg.screen === 'boolean') peer.screen = msg.screen;
        broadcastRoster(r); break;
      }
      case 'chat': {
        const text = clean(msg.text, 500); if (!text) break;
        broadcastMeeting(r, { type: 'chat', msgId: clean(msg.msgId, 80), from: peerId, name: peer.name, branch: peer.branch, text, at: Date.now() });
        break;
      }
      case 'reaction': {
        const emoji = clean(msg.emoji, 8); if (!emoji) break;
        broadcastMeeting(r, { type: 'reaction', from: peerId, name: peer.name, emoji, at: Date.now() });
        break;
      }
      case 'host-control': {
        if (peer.role !== 'host') { sendPeer(peer, { type: 'error', message: 'Host controls only.' }); break; }
        const action = String(msg.action || '');
        const target = map.get(String(msg.target || ''));
        if (action === 'set-mode') {
          r.mode = msg.mode === 'broadcast' ? 'broadcast' : 'meeting';
          saveRoom(r); broadcastRoster(r);
          broadcastMeeting(r, { type: 'mode', mode: r.mode });
        } else if (action === 'set-locked') {
          r.locked = !!msg.locked; saveRoom(r); broadcastRoster(r);
        } else if (action === 'spotlight') {
          runtime(r.id).spotlightId = target ? target.id : null; broadcastRoster(r);
        } else if (target && ['mute', 'ask-unmute', 'camera-off', 'remove', 'admit'].includes(action)) {
          if (action === 'admit') {
            target.admitted = true; sendPeer(target, { type: 'admitted' }); broadcastRoster(r);
          } else if (action === 'remove') {
            sendPeer(target, { type: 'removed', message: 'The host removed you from this meeting.' });
            try { target.socket.end(); } catch {}
            if (map.get(target.id) === target) map.delete(target.id);
            broadcastMeeting(r, { type: 'peer-left', peerId: target.id }); broadcastRoster(r);
          } else {
            sendPeer(target, { type: 'control', action, from: peerId });
          }
        }
        break;
      }
      case 'leave': cleanup(); try { socket.end(); } catch {} break;
    }
  }, cleanup);
}

function handleUpgrade(req, socket) {
  const url = new URL(req.url, 'http://x');
  let m = url.pathname.match(/^\/ws\/room\/([A-Z0-9]+)$/);
  if (m) {
    const r = rooms.get(m[1]);
    if (!r) { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return; }
    handleMeetingSocket(req, socket, url, r); return;
  }
  m = url.pathname.match(/^\/ws\/host\/([A-Z0-9]+)$/);
  if (!m) { socket.destroy(); return; }
  const r = rooms.get(m[1]);
  if (!r || !isHost(r, url.searchParams.get('token'))) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return; }
  if (!wsAccept(req, socket)) return;
  if (r.ffmpeg) stopPipeline(r);
  const ff = startPipeline(r);
  r.status = 'live'; r.startedAt = Date.now(); r.endedAt = null; saveRoom(r); broadcast(r.id);
  let doneOnce = false;
  const done = () => { if (!doneOnce) { doneOnce = true; if (r.ffmpeg === ff) stopPipeline(r); } };
  wsParse(socket, (opcode, payload) => {
    if (opcode !== 0x1 && ff.stdin.writable) ff.stdin.write(payload);
  }, done);
}

/* ---------- export / studio processing ---------- */
const CRC_TABLE = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xFFFFFFFF; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function zipStore(files) { // files: [{name, data:Buffer}] store-only zip
  const parts = []; const central = []; let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name); const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(f.data.length, 18); local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, f.data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(f.data.length, 20); cen.writeUInt32LE(f.data.length, 24);
    cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += 30 + name.length + f.data.length;
  }
  const cenBuf = Buffer.concat(central); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cenBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cenBuf, end]);
}
function fmtTime(s) { s = Math.max(0, Math.floor(s || 0));
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; }

function runExport(inputBuf, opts) {
  return new Promise((resolve, reject) => {
    const tmp = fs.mkdtempSync(path.join(DATA, 'exp-'));
    const inFile = path.join(tmp, 'in.audio'); fs.writeFileSync(inFile, inputBuf);
    const format = ['mp3', 'wav', 'm4a', 'whatsapp'].includes(opts.format) ? opts.format : 'mp3';
    const ext = format === 'whatsapp' ? 'mp3' : format;
    const outFile = path.join(tmp, 'out.' + ext);
    const filters = [];
    const start = Math.max(0, parseFloat(opts.start) || 0);
    const end = parseFloat(opts.end) || 0;
    if (start > 0 || end > start) filters.push(`atrim=start=${start}${end > start ? ':end=' + end : ''}`, 'asetpts=PTS-STARTPTS');
    if (opts.silenceTrim === '1') filters.push('silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.3:stop_periods=-1:stop_threshold=-45dB:stop_silence=0.3');
    const gain = Math.max(-24, Math.min(24, parseFloat(opts.gainDb) || 0));
    if (gain) filters.push(`volume=${gain}dB`);
    if (opts.normalize === '1') filters.push('loudnorm=I=-16:TP=-1.5:LRA=11');
    const dur = (end > start ? end - start : parseFloat(opts.duration) || 0);
    const fadeIn = Math.max(0, Math.min(10, parseFloat(opts.fadeIn) || 0));
    const fadeOut = Math.max(0, Math.min(10, parseFloat(opts.fadeOut) || 0));
    if (fadeIn) filters.push(`afade=t=in:st=0:d=${fadeIn}`);
    if (fadeOut && dur > fadeOut) filters.push(`afade=t=out:st=${(dur - fadeOut).toFixed(2)}:d=${fadeOut}`);
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', inFile];
    let metaFile = null;
    let markers = [];
    try { markers = JSON.parse(opts.markers || '[]'); } catch {}
    markers = markers.filter(mk => mk && isFinite(mk.time)).sort((a, b) => a.time - b.time)
      .filter(mk => mk.time >= start && (!end || mk.time < end));
    if (markers.length && (ext === 'mp3' || ext === 'm4a')) {
      metaFile = path.join(tmp, 'meta.txt');
      let txt = ';FFMETADATA1\n';
      markers.forEach((mk, i) => {
        const s = Math.round((mk.time - start) * 1000);
        const e = i + 1 < markers.length ? Math.round((markers[i + 1].time - start) * 1000)
          : Math.round(((end > start ? end : mk.time + 60) - start) * 1000);
        txt += `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${s}\nEND=${Math.max(e, s + 1000)}\ntitle=${clean(mk.label || 'Marker', 80).replace(/[=;#\\]/g, ' ')}\n`;
      });
      fs.writeFileSync(metaFile, txt);
      args.push('-i', metaFile, '-map_metadata', '1', '-map_chapters', '1');
    }
    if (filters.length) args.push('-af', filters.join(','));
    if (format === 'mp3') args.push('-c:a', 'libmp3lame', '-b:a', '128k');
    else if (format === 'whatsapp') args.push('-c:a', 'libmp3lame', '-b:a', '64k', '-ac', '1', '-ar', '44100');
    else if (format === 'm4a') args.push('-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart');
    else args.push('-c:a', 'pcm_s16le');
    const title = clean(opts.title, 100), artist = clean(opts.artist, 100);
    if (title) args.push('-metadata', `title=${title}`);
    if (artist) args.push('-metadata', `artist=${artist}`);
    if (opts.album) args.push('-metadata', `album=${clean(opts.album, 100)}`);
    if (opts.date) args.push('-metadata', `date=${clean(opts.date, 20)}`);
    if (opts.topic) args.push('-metadata', `comment=Topic: ${clean(opts.topic, 160)}`);
    else if (opts.comment) args.push('-metadata', `comment=${clean(opts.comment, 160)}`);
    args.push(outFile);
    const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; ff.stderr.on('data', d => err += d);
    ff.on('error', reject);
    ff.on('exit', code => {
      try {
        if (code !== 0 || !fs.existsSync(outFile)) return reject(new Error('ffmpeg export failed: ' + err.slice(0, 300)));
        const data = fs.readFileSync(outFile);
        resolve({ data, ext, markers, start });
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    });
  });
}

/* ---------- HTTP ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t', '.mp3': 'audio/mpeg', '.svg': 'image/svg+xml' };
function serveFile(res, file) {
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': file.endsWith('.m3u8') ? 'no-cache' : 'public, max-age=300' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); const p = url.pathname;
  try {
    if (p === '/healthz') return json(res, 200, { ok: true, service: 'soundroom', rooms: rooms.size, time: new Date().toISOString() });
    if (p === '/api/rooms' && req.method === 'POST') {
      const b = await readJson(req);
      const title = clean(b.title) || 'Church Live Meeting';
      const token = crypto.randomBytes(24).toString('hex');
      const r = { id: randId(), title, host: clean(b.minister || b.host, 80), church: clean(b.church, 80),
        date: /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : '', topic: clean(b.topic, 160),
        mode: b.mode === 'broadcast' ? 'broadcast' : 'meeting', locked: !!b.locked,
        recording: b.recording !== false, status: 'waiting', createdAt: Date.now(), startedAt: null, endedAt: null,
        tokenHash: sha(token), hostCode: String(crypto.randomInt(100000, 1000000)), markers: [], take: 0, recordingFile: null };
      rooms.set(r.id, r); saveRoom(r);
      return json(res, 201, { ...publicRoom(r), token, hostCode: r.hostCode,
        joinPath: `/r/${r.id}`, hostPath: `/host/${r.id}` });
    }
    let m = p.match(/^\/api\/rooms\/([A-Z0-9]+)(\/.*)?$/);
    if (m) {
      const r = rooms.get(m[1]); const sub = m[2] || '';
      if (!r) return json(res, 404, { error: 'Room not found. Check the code.' });
      if (sub === '' && req.method === 'GET') return json(res, 200, publicRoom(r));
      if (sub === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        if (!sseClients.has(r.id)) sseClients.set(r.id, new Set());
        sseClients.get(r.id).add(res); broadcast(r.id);
        const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
        req.on('close', () => { clearInterval(ping); sseClients.get(r.id).delete(res); broadcast(r.id); });
        return;
      }
      const body = req.method === 'POST' ? await readJson(req).catch(() => ({})) : {};
      if (sub === '/verify' && req.method === 'POST')
        return json(res, isHost(r, body.token) ? 200 : 403, isHost(r, body.token) ? { ok: true, room: publicRoom(r) } : { error: 'Wrong host code/link.' });
      if (!isHost(r, hostToken(req, url, body))) return json(res, 403, { error: 'Host access required.' });
      if (sub === '/settings' && req.method === 'POST') {
        if (typeof body.recording === 'boolean' && r.status !== 'live') r.recording = body.recording;
        if (body.title || body.service) r.title = clean(body.service || body.title);
        if (body.church !== undefined) r.church = clean(body.church, 80);
        if (body.minister !== undefined || body.host !== undefined) r.host = clean(body.minister ?? body.host, 80);
        if (body.topic !== undefined) r.topic = clean(body.topic, 160);
        if (body.date !== undefined) r.date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : '';
        if (body.mode === 'meeting' || body.mode === 'broadcast') r.mode = body.mode;
        if (typeof body.locked === 'boolean') r.locked = body.locked;
        saveRoom(r); broadcastRoster(r); return json(res, 200, publicRoom(r));
      }
      if (sub === '/end' && req.method === 'POST') {
        stopPipeline(r); r.status = 'ended'; r.endedAt = Date.now(); saveRoom(r);
        broadcastMeeting(r, { type: 'meeting-ended' }); broadcastRoster(r);
        return json(res, 200, publicRoom(r));
      }
      if (sub === '/markers' && req.method === 'POST') {
        const time = isFinite(body.time) ? Math.max(0, body.time)
          : (r.startedAt ? (Date.now() - r.startedAt) / 1000 : 0);
        const marker = { id: crypto.randomBytes(4).toString('hex'), time: Math.round(time * 10) / 10, label: clean(body.label, 100) || 'Marker' };
        r.markers.push(marker); r.markers.sort((a, b) => a.time - b.time); saveRoom(r); broadcast(r.id);
        return json(res, 201, marker);
      }
      if (sub === '/markers/delete' && req.method === 'POST') {
        r.markers = r.markers.filter(x => x.id !== body.id); saveRoom(r); broadcast(r.id);
        return json(res, 200, { markers: r.markers });
      }
      if (sub === '/recording' && req.method === 'GET') {
        // wait briefly for ffmpeg to flush after end
        for (let i = 0; i < 20 && r.ffmpeg; i++) await new Promise(s => setTimeout(s, 250));
        if (!r.recordingFile || !fs.existsSync(r.recordingFile)) return json(res, 404, { error: 'No recording yet. Recording must be ON before going live.' });
        res.writeHead(200, { 'Content-Type': 'audio/mpeg',
          'Content-Disposition': `attachment; filename="${r.title.replace(/[^\w -]/g, '') || 'soundroom'}.mp3"` });
        return fs.createReadStream(r.recordingFile).pipe(res);
      }
      return json(res, 404, { error: 'unknown room action' });
    }
    if (p === '/api/export' && req.method === 'POST') {
      const buf = await readBody(req, MAX_UPLOAD);
      if (!buf.length) return json(res, 400, { error: 'No audio received.' });
      const opts = Object.fromEntries(url.searchParams);
      const out = await runExport(buf, opts);
      const base = (clean(opts.title, 60) || 'soundroom').replace(/[^\w -]/g, '').trim() || 'soundroom';
      if (opts.pack === '1') {
        const markerTxt = out.markers.length
          ? out.markers.map(mk => `${fmtTime(mk.time - out.start)}  ${mk.label}`).join('\n')
          : 'No markers.';
        const share = `${opts.title || 'Church Live Meeting'}\n${opts.artist || ''}\n\nListen / download the recording attached.\nMarkers:\n${markerTxt}\n`;
        const zip = zipStore([
          { name: `${base}.${out.ext}`, data: out.data },
          { name: 'markers.txt', data: Buffer.from(markerTxt + '\n') },
          { name: 'share.txt', data: Buffer.from(share) }]);
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${base}-pack.zip"` });
        return res.end(zip);
      }
      const types = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4' };
      res.writeHead(200, { 'Content-Type': types[out.ext], 'Content-Disposition': `attachment; filename="${base}${opts.format === 'whatsapp' ? '-whatsapp' : ''}.${out.ext}"` });
      return res.end(out.data);
    }
    m = p.match(/^\/hls\/([A-Z0-9]+)\/([\w.-]+)$/);
    if (m) return serveFile(res, path.join(roomDir(m[1]), 'hls', path.basename(m[2])));
    if (p === '/' || p === '/studio' || /^\/r\/[A-Z0-9]+$/.test(p) || /^\/host\/[A-Z0-9]+$/.test(p))
      return serveFile(res, path.join(PUBLIC, 'index.html'));
    if (/^\/(app\.js|meeting\.js|mixer\.js|style\.css|meeting\.css)$/.test(p)) return serveFile(res, path.join(PUBLIC, p.slice(1)));
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found');
  } catch (e) { console.error(e); json(res, 500, { error: e.message || 'server error' }); }
});
server.on('upgrade', handleUpgrade);
server.listen(PORT, () => console.log(`SoundRoom listening on ${PORT} admin=${ADMIN_EMAIL ? 'set' : 'unset'}`));
