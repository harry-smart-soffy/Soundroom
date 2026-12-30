'use strict';
const app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return `${String(Math.floor(s/3600)).padStart(2,'0')}:${String(Math.floor(s/60)%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`; };
async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }, ...opts });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
  return d;
}
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00');
  return isNaN(d) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}
function programmeLine(r) {
  return [r.church, r.title, fmtDate(r.date), r.host ? 'Minister: ' + r.host : '',
    r.topic ? 'Topic: ' + r.topic : ''].filter(Boolean).join('  ✦  ');
}
function tickerHtml(r) {
  const line = programmeLine(r);
  if (!line) return '';
  return `<div class="ticker" aria-label="${esc(line)}"><div class="ticker-track">
    <span>${esc(line)}</span><span aria-hidden="true">${esc(line)}</span></div></div>`;
}
function copyText(t, btn) { navigator.clipboard.writeText(t).then(() => { if (btn) { const o = btn.textContent; btn.textContent = 'Copied ✓'; setTimeout(() => btn.textContent = o, 1500); } }); }

/* ================= HOME ================= */
function home() {
  app.innerHTML = `
  <h1>Church live meeting, made simple.</h1>
  <p>Create a room, share one link, meet every branch on video, preach live, then polish &amp; share the recording — all in one place. No account, no Google sign-in.</p>
  <div class="card"><h2>🎙️ Host a meeting</h2>
    <label>Church / branch name</label><input id="church" placeholder="e.g. The Whole Truth Tabernacle — Ikeja Branch">
    <label>Service / programme name</label><input id="title" placeholder="e.g. Sunday Service" value="Sunday Service">
    <div class="row"><div><label>Date</label><input id="date" type="date"></div>
    <div><label>Minister's name</label><input id="host" placeholder="Minister's name"></div></div>
    <label>Topic (optional — you can add/edit it live during the service)</label>
    <input id="topic" placeholder="e.g. Walking in Faith (leave blank if not known yet)">
    <label>Meeting mode</label>
    <select id="mode"><option value="meeting">🎥 Meeting — everyone can turn on camera &amp; mic</option>
    <option value="broadcast">📺 Broadcast — host only, others watch/listen</option></select>
    <label class="check"><input type="checkbox" id="locked"> Lock room (host admits people from waiting room)</label>
    <label class="check"><input type="checkbox" id="rec" checked> Record the meeting on the server (download after)</label>
    <button id="create">Create room</button><p class="small" id="msg"></p>
    <div id="created"></div>
  </div>
  <div class="card"><h2>🔊 Join a meeting</h2>
    <label>Room code (from the host)</label><input id="code" placeholder="e.g. K7P2QX" style="text-transform:uppercase">
    <button class="secondary" id="join">Join meeting</button>
  </div>
  <div class="card"><h2>🎚️ Recording studio</h2>
    <p>Trim, mark scriptures, clean volume, fade, and export MP3 / WAV / M4A / small WhatsApp MP3 — from a meeting recording or any audio file.</p>
    <a href="/studio"><button class="secondary">Open studio</button></a>
  </div>`;
  document.getElementById('date').value = new Date().toISOString().slice(0, 10);
  document.getElementById('join').onclick = () => {
    const c = document.getElementById('code').value.trim().toUpperCase();
    if (c) location.href = '/r/' + c;
  };
  document.getElementById('create').onclick = async () => {
    const msg = document.getElementById('msg'); msg.textContent = 'Creating…';
    try {
      const r = await api('/api/rooms', { method: 'POST', body: JSON.stringify({
        title: document.getElementById('title').value, minister: document.getElementById('host').value,
        church: document.getElementById('church').value, date: document.getElementById('date').value,
        topic: document.getElementById('topic').value, recording: document.getElementById('rec').checked,
        mode: document.getElementById('mode').value, locked: document.getElementById('locked').checked }) });
      const join = location.origin + r.joinPath;
      const hostUrl = location.origin + r.hostPath + '#token=' + r.token;
      localStorage.setItem('sr-host-' + r.id, r.token);
      document.getElementById('created').innerHTML = `
        <p>✅ Room <b>${esc(r.id)}</b> created.</p>
        <p><b>Share this listener link</b> (safe to share):<br><code>${esc(join)}</code>
        <button class="secondary" id="cpJoin">Copy join link</button>
        <button class="secondary" id="cpShare">Copy WhatsApp share text</button></p>
        <p class="warn"><b>Your private host link</b> — never share this:<br><code>${esc(hostUrl)}</code>
        <button class="secondary" id="cpHost">Copy host link</button><br>
        Host code (backup): <b>${esc(r.hostCode)}</b> — keep it private.</p>
        <a href="${esc(r.hostPath)}#token=${esc(r.token)}"><button class="live">Open host controls →</button></a>`;
      msg.textContent = '';
      document.getElementById('cpJoin').onclick = e => copyText(join, e.target);
      document.getElementById('cpHost').onclick = e => copyText(hostUrl, e.target);
      document.getElementById('cpShare').onclick = e => copyText(
        `🙏 ${programmeLine(r)}\nJoin the live meeting here:\n${join}\nRoom code: ${r.id}`, e.target);
    } catch (e) { msg.textContent = '⚠️ ' + e.message; }
  };
}

/* ================= LISTENER ================= */
async function listen(id) {
  app.innerHTML = `<div class="card"><h2 id="t">Loading room ${esc(id)}…</h2>
    <p id="meta" class="small"></p><div id="tickerBox"></div><p><span class="badge" id="status">…</span>
    <span class="badge" id="listeners"></span></p>
    <div id="meetingBox"></div>
    <details><summary><b>🔊 Listen only (low data, no camera)</b></summary>
    <div id="waiting"><p>⏳ Waiting — the host has not started the live broadcast yet. Stay on this page; it will update automatically.</p></div>
    <button id="play" class="live" disabled>▶ Play live</button>
    <audio id="audio" controls playsinline></audio>
    <p class="small">Tip: if sound stops, tap Play again. Live sound is a few seconds behind real time.</p></details></div>`;
  const audio = document.getElementById('audio'); const playBtn = document.getElementById('play');
  let hls = null, room = null;
  function attach() {
    const src = `/hls/${id}/live.m3u8`;
    if (audio.canPlayType('application/vnd.apple.mpegurl')) { audio.src = src; }
    else if (window.Hls && Hls.isSupported()) {
      if (hls) hls.destroy();
      hls = new Hls({ liveSyncDurationCount: 2 }); hls.loadSource(src); hls.attachMedia(audio);
    } else { audio.src = src; }
  }
  playBtn.onclick = () => { attach(); audio.play().catch(() => {}); };
  function render(r) {
    room = r;
    document.getElementById('t').textContent = r.title;
    document.getElementById('meta').textContent = [r.church, fmtDate(r.date),
      r.host ? 'Minister: ' + r.host : '', r.topic ? 'Topic: ' + r.topic : '', 'Room ' + r.id].filter(Boolean).join(' • ');
    const tb = document.getElementById('tickerBox');
    const html = tickerHtml(r);
    if (tb.dataset.line !== programmeLine(r)) { tb.innerHTML = html; tb.dataset.line = programmeLine(r); }
    const st = document.getElementById('status');
    const ds = r.displayStatus || r.status;
    st.textContent = ds === 'live' ? '🔴 LIVE' : ds === 'meeting' ? '🟢 In meeting — live now'
      : ds === 'ended' ? 'Meeting ended' : 'Waiting to start';
    st.className = 'badge' + (ds === 'live' || ds === 'meeting' ? ' live' : '');
    document.getElementById('listeners').textContent = '👥 ' + (r.participants || 0) + ' in meeting • ' + r.listeners + ' listening';
    const waitBox = document.getElementById('waiting');
    waitBox.style.display = r.status === 'live' ? 'none' : 'block';
    if (r.status === 'ended') waitBox.innerHTML = '<p>🙏 This meeting has ended. Thank you for joining.</p>';
    else if (ds === 'meeting') waitBox.innerHTML = '<p>🟢 The meeting is in session above — join it to hear and speak. Listen-only sound starts when the host taps Go live.</p>';
    else waitBox.innerHTML = '<p>⏳ Waiting — the host has not started yet. Stay on this page; it will update automatically.</p>';
    playBtn.disabled = r.status !== 'live';
  }
  try { const first = await api('/api/rooms/' + id); render(first);
    window.SoundRoomMeeting.mount(document.getElementById('meetingBox'),
      { roomId: id, role: 'participant', room: first });
  }
  catch (e) { document.getElementById('t').textContent = '⚠️ ' + e.message; return; }
  const es = new EventSource('/api/rooms/' + id + '/events');
  es.onmessage = ev => render(JSON.parse(ev.data));
}

/* ================= HOST ================= */
async function host(id) {
  let token = new URLSearchParams(location.hash.slice(1)).get('token') || localStorage.getItem('sr-host-' + id) || '';
  app.innerHTML = `<div class="card"><h2>Host controls — room ${esc(id)}</h2><div id="gate"></div><div id="panel"></div></div>`;
  const gate = document.getElementById('gate');
  async function tryEnter(tok) {
    const r = await api(`/api/rooms/${id}/verify`, { method: 'POST', body: JSON.stringify({ token: tok }) });
    token = tok; localStorage.setItem('sr-host-' + id, tok); gate.innerHTML = ''; panel(r.room);
  }
  if (token) { try { await tryEnter(token); return; } catch {} }
  gate.innerHTML = `<p>Enter your private host code (or open your private host link):</p>
    <input id="hc" inputmode="numeric" placeholder="6-digit host code">
    <button id="enter">Enter host controls</button><p class="small" id="gmsg"></p>`;
  document.getElementById('enter').onclick = async () => {
    try { await tryEnter(document.getElementById('hc').value.trim()); }
    catch (e) { document.getElementById('gmsg').textContent = '⚠️ ' + e.message; }
  };

  function panel(room) {
    const join = location.origin + '/r/' + id;
    document.getElementById('panel').innerHTML = `
      <h1 style="font-size:24px">${esc(room.title)}</h1>
      <p class="small">${esc([room.host, room.church].filter(Boolean).join(' • '))}</p>
      <p><span class="badge" id="status"></span> <span class="badge" id="listeners"></span>
      <span class="badge" id="elapsed"></span></p>
      <p>Listener link (safe to share): <code>${esc(join)}</code>
      <button class="secondary" id="cpJoin">Copy</button>
      <button class="secondary" id="cpShare">Copy WhatsApp share text</button></p>
      <div id="hostTicker"></div>
      <div class="card"><h2>📋 Programme information</h2>
        <p class="small">Edit anytime — even while live. Topic updates appear immediately on everyone's screen and ticker.</p>
        <label>Church / branch name</label><input id="pChurch" value="${esc(room.church || '')}">
        <label>Service / programme name</label><input id="pService" value="${esc(room.title || '')}">
        <div class="row"><div><label>Date</label><input id="pDate" type="date" value="${esc(room.date || '')}"></div>
        <div><label>Minister's name</label><input id="pMinister" value="${esc(room.host || '')}"></div></div>
        <label>Topic</label><input id="pTopic" placeholder="Add the topic when preaching starts…" value="${esc(room.topic || '')}">
        <button id="pSave">Save programme info</button><p class="small" id="pMsg"></p>
      </div>
      <div class="card"><div id="hostMeeting"></div>
      <p class="small">Join the video meeting here so branches can see and hear each other.
      “Go live” below joins this meeting automatically, sends your voice to listen-only people, and records it on the server — one button, two-way talk included.</p></div>
      <div class="card"><h2>🎤 Microphone test</h2>
        <button id="micBtn">Turn on microphone</button>
        <button class="secondary" id="camBtn">Camera preview (optional)</button>
        <label class="check"><input type="checkbox" id="audioOnly"> Audio-only mode (hide camera)</label>
        <video id="cam" autoplay muted playsinline style="display:none"></video>
        <label>Mic level</label><div class="meter"><div id="level"></div></div>
        <label>Gain / volume boost: <b id="gainVal">100%</b> (0–200%)</label>
        <input type="range" id="gain" min="0" max="200" value="100">
        <button class="secondary" id="test5" disabled>Record 5-second test</button>
        <button class="secondary" id="mute" disabled>Mute</button>
        <audio id="testAudio" controls style="display:none"></audio>
        <p class="small" id="micMsg">Use headphones if you can, to avoid echo. Speak and watch the level — aim for strong green/yellow, not constant red.</p>
      </div>
      <div class="card"><h2>🔴 Go live</h2>
        <label class="check"><input type="checkbox" id="recToggle" ${room.recording ? 'checked' : ''}> Record on server (download after the meeting)</label>
        <button id="goLive" class="live" disabled>▶ Go live</button>
        <button id="end" class="danger" disabled>■ End meeting</button>
        <p class="small" id="liveMsg"></p>
        <h3>📌 Markers during live (scripture / key moments)</h3>
        <div class="row"><input id="markerLabel" placeholder="e.g. John 3:16 — main scripture">
        <button class="secondary" id="addMarker">Add marker now</button></div>
        <div id="markers"></div>
      </div>
      <div class="card"><h2>💾 Recording</h2>
        <p class="warn small">⚠️ Free server disk is temporary — download immediately after ending. It can be erased on restart.</p>
        <button class="secondary" id="dlRec">Download recording MP3</button>
        <button class="secondary" id="openStudio">Open recording in Studio 🎚️</button>
        <p class="small" id="recMsg"></p><div id="studioBox"></div>
      </div>`;
    let stream = null, ctx = null, gainNode = null, dest = null, analyser = null, chain = null;
    let mixer = window.SoundRoomMixer ? SoundRoomMixer.load(id) : null;
    let muted = false, ws = null, recorder = null, liveStarted = null, elapsedTimer = null;
    let curRoom = room, meetingHandle = null;
    const $ = x => document.getElementById(x);
    $('cpJoin').onclick = e => copyText(join, e.target);
    $('cpShare').onclick = e => copyText(`🙏 ${curRoom.title}${curRoom.church ? ' — ' + curRoom.church : ''}\nJoin the live meeting here:\n${join}\nRoom code: ${id}`, e.target);

    function renderRoom(r) {
      curRoom = r;
      const st = $('status');
      const ds = r.displayStatus || r.status;
      st.textContent = ds === 'live' ? '🔴 LIVE' : ds === 'meeting' ? '🟢 In meeting' : ds === 'ended' ? 'Ended' : 'Waiting';
      st.className = 'badge' + (ds === 'live' || ds === 'meeting' ? ' live' : '');
      $('listeners').textContent = '👥 ' + (r.participants || 0) + ' in meeting • ' + r.listeners + ' listening';
      const ht = $('hostTicker');
      if (ht && ht.dataset.line !== programmeLine(r)) { ht.innerHTML = tickerHtml(r); ht.dataset.line = programmeLine(r); }
      const sync = (id2, v) => { const f = $(id2); if (f && document.activeElement !== f) f.value = v || ''; };
      sync('pChurch', r.church); sync('pService', r.title); sync('pDate', r.date);
      sync('pMinister', r.host); sync('pTopic', r.topic);
      $('markers').innerHTML = r.markers.map(mk =>
        `<div class="marker"><code>${fmt(mk.time)}</code><span>${esc(mk.label)}</span>
         <button class="secondary" data-del="${esc(mk.id)}">Delete</button></div>`).join('') || '<p class="small">No markers yet.</p>';
      document.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
        await api(`/api/rooms/${id}/markers/delete`, { method: 'POST', headers: { 'x-host-token': token }, body: JSON.stringify({ id: b.dataset.del }) });
      });
    }
    renderRoom(room);
    const es = new EventSource('/api/rooms/' + id + '/events');
    es.onmessage = ev => renderRoom(JSON.parse(ev.data));

    /* Host channel strip: raw mic / USB mixer -> noise gate -> 3-band EQ ->
       compressor -> gain -> limiter -> dest. dest feeds the meeting, the
       listen-only HLS stream, the 5s test, and the server recording, so
       mixer settings shape everything the branches hear. Node/dest identity
       is stable across device changes. */
    function applyHostMixer() {
      if (!chain || !mixer) return;
      const t = ctx.currentTime;
      chain.bass.gain.setTargetAtTime(mixer.bass, t, 0.03);
      chain.mid.gain.setTargetAtTime(mixer.mid, t, 0.03);
      chain.treble.gain.setTargetAtTime(mixer.treble, t, 0.03);
      chain.comp.threshold.setTargetAtTime(mixer.compressor ? mixer.compThreshold : 0, t, 0.03);
      chain.comp.ratio.setTargetAtTime(mixer.compressor ? 4 : 1, t, 0.03);
      gainNode.gain.setTargetAtTime(muted ? 0 : mixer.gain / 100, t, 0.03);
      if (window.SoundRoomMixer && SoundRoomMixer.engine.ctx)
        SoundRoomMixer.engine.applyMaster(mixer);
      if (!mixer.gate) chain.gate.gain.setTargetAtTime(1, t, 0.03);
      const g = $('gain');
      if (g && document.activeElement !== g) { g.value = mixer.gain; $('gainVal').textContent = mixer.gain + '%'; }
    }
    window.addEventListener('sr-mixer-change', async e => {
      if (!e.detail || e.detail.roomId !== id) return;
      const prev = mixer; mixer = e.detail.mixer;
      applyHostMixer();
      const deviceChanged = prev && (prev.inputId !== mixer.inputId
        || prev.echoCancellation !== mixer.echoCancellation
        || prev.noiseSuppression !== mixer.noiseSuppression
        || prev.autoGainControl !== mixer.autoGainControl);
      if (deviceChanged && stream) {
        try { await ensureMic(stream.getVideoTracks().length > 0, true);
          $('micMsg').textContent = '✅ Input reconnected with new mixer settings.'; }
        catch (err) { $('micMsg').textContent = '⚠️ Input reconnect failed: ' + err.message; }
      }
    });
    async function ensureMic(withCam, force) {
      if (stream && dest && !force && (!withCam || stream.getVideoTracks().length))
        return new MediaStream([...dest.stream.getAudioTracks(), ...stream.getVideoTracks()]);
      const mx = mixer || {};
      const s = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: mx.echoCancellation !== false,
          noiseSuppression: mx.noiseSuppression !== false, autoGainControl: !!mx.autoGainControl,
          channelCount: { ideal: 2 },
          ...(mx.inputId ? { deviceId: { exact: mx.inputId } } : {}) },
        video: !!withCam });
      if (stream) stream.getTracks().forEach(t => t.stop());
      stream = s;
      const eng = window.SoundRoomMixer && SoundRoomMixer.engine;
      ctx = (eng && eng.ctx) || ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (eng) eng.ensure(ctx);
      if (!chain) {
        const gate = ctx.createGain();
        const bass = ctx.createBiquadFilter(); bass.type = 'lowshelf'; bass.frequency.value = 200;
        const mid = ctx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 1000; mid.Q.value = 0.8;
        const treble = ctx.createBiquadFilter(); treble.type = 'highshelf'; treble.frequency.value = 4000;
        const comp = ctx.createDynamicsCompressor();
        gainNode = ctx.createGain();
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -3; limiter.ratio.value = 20; limiter.attack.value = 0.002;
        analyser = ctx.createAnalyser(); analyser.fftSize = 512;
        // Published track = multi-source mix bus: host mic + every added
        // sound source (USB mixer, music file, tone) reach the meeting,
        // listen-only HLS and the server recording through this one track.
        dest = eng ? eng.dest : ctx.createMediaStreamDestination();
        gate.connect(bass); bass.connect(mid); mid.connect(treble); treble.connect(comp);
        comp.connect(gainNode); gainNode.connect(limiter);
        limiter.connect(eng ? eng.primaryIn : dest);
        gainNode.connect(analyser);
        chain = { gate, bass, mid, treble, comp, limiter, src: null, rawAn: null };
        const data = new Uint8Array(analyser.frequencyBinCount);
        (function meter() { if (!analyser) return; analyser.getByteTimeDomainData(data);
          let peak = 0; for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128);
          const bar = $('level');
          if (bar) { bar.style.width = Math.min(100, peak * 140) + '%';
            bar.style.background = peak > 0.95 ? '#e5484d' : peak > 0.8 ? '#ffd166' : ''; }
          if (chain.rawAn && mixer && mixer.gate > 0) {
            chain.rawAn.getByteTimeDomainData(data);
            let rp = 0; for (const v of data) rp = Math.max(rp, Math.abs(v - 128) / 128);
            const open = rp * 100 >= mixer.gate;
            chain.gate.gain.setTargetAtTime(open ? 1 : 0, ctx.currentTime, open ? 0.01 : 0.12);
          }
          requestAnimationFrame(meter); })();
      }
      if (chain.src) { try { chain.src.disconnect(); } catch {} }
      chain.src = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
      chain.rawAn = ctx.createAnalyser(); chain.rawAn.fftSize = 512;
      chain.src.connect(chain.rawAn);
      chain.src.connect(chain.gate);
      applyHostMixer();
      if (stream.getVideoTracks().length && !$('audioOnly').checked) {
        $('cam').srcObject = stream; $('cam').style.display = 'block';
      }
      $('test5').disabled = false; $('mute').disabled = false; $('goLive').disabled = false;
      $('micMsg').textContent = '✅ Microphone on. Speak to test the level. Open 🎚️ Mixer in the meeting for EQ, presets, speaker and USB-mixer input.';
      return new MediaStream([...dest.stream.getAudioTracks(), ...stream.getVideoTracks()]);
    }
    $('micBtn').onclick = async () => { try { await ensureMic(false); } catch (e) { $('micMsg').textContent = '⚠️ Mic blocked: ' + e.message + ' — allow microphone permission in the browser.'; } };
    $('camBtn').onclick = async () => { try { await ensureMic(true); $('audioOnly').checked = false; $('cam').style.display = 'block'; } catch (e) { $('micMsg').textContent = '⚠️ Camera/mic blocked: ' + e.message; } };
    $('audioOnly').onchange = e => { $('cam').style.display = e.target.checked ? 'none' : (stream && stream.getVideoTracks().length ? 'block' : 'none'); };
    if (mixer) { $('gain').value = mixer.gain; $('gainVal').textContent = mixer.gain + '%'; }
    $('gain').oninput = e => { $('gainVal').textContent = e.target.value + '%';
      if (mixer) { mixer.gain = Number(e.target.value); mixer.preset = 'custom';
        mixer = SoundRoomMixer.save(id, mixer); }
      applyHostMixer(); };
    $('mute').onclick = () => { muted = !muted; applyHostMixer();
      $('mute').textContent = muted ? 'Unmute' : 'Mute'; };
    $('test5').onclick = () => {
      if (!dest && window.SoundRoomMixer && SoundRoomMixer.engine.ctx)
        dest = SoundRoomMixer.engine.dest;
      const chunks = []; const mr = new MediaRecorder(dest.stream);
      mr.ondataavailable = e => chunks.push(e.data);
      mr.onstop = () => { const a = $('testAudio'); a.src = URL.createObjectURL(new Blob(chunks, { type: mr.mimeType })); a.style.display = 'block'; a.play(); };
      mr.start(); $('test5').textContent = 'Recording test… speak now (5s)'; $('test5').disabled = true;
      setTimeout(() => { mr.stop(); $('test5').textContent = 'Record 5-second test'; $('test5').disabled = false; }, 5000);
    };
    $('pSave').onclick = async () => {
      try {
        renderRoom(await api(`/api/rooms/${id}/settings`, { method: 'POST', headers: { 'x-host-token': token },
          body: JSON.stringify({ church: $('pChurch').value, service: $('pService').value,
            date: $('pDate').value, minister: $('pMinister').value, topic: $('pTopic').value }) }));
        $('pMsg').textContent = '✅ Saved — everyone sees the update now, no need to rejoin.';
      } catch (err) { $('pMsg').textContent = '⚠️ ' + err.message; }
    };
    $('recToggle').onchange = async e => {
      try { renderRoom(await api(`/api/rooms/${id}/settings`, { method: 'POST', headers: { 'x-host-token': token }, body: JSON.stringify({ recording: e.target.checked }) })); }
      catch (err) { $('liveMsg').textContent = '⚠️ ' + err.message; }
    };
    $('goLive').onclick = async () => {
      try {
        if (meetingHandle && !meetingHandle.isJoined()) {
          $('liveMsg').textContent = 'Joining the video meeting so branches can hear and talk with you…';
          await meetingHandle.join();
        }
        try { await ensureMic(false); }
        catch (micErr) {
          const eng = window.SoundRoomMixer && SoundRoomMixer.engine;
          if (!eng || !eng.sources.size) throw micErr;
          dest = eng.dest; // sources-only programme (e.g. music + USB mixer)
          $('liveMsg').textContent = '🎛️ No main microphone — going live with added sound sources only.';
        }
        const proto = location.protocol === 'https:' ? 'wss' : 'ws';
        ws = new WebSocket(`${proto}://${location.host}/ws/host/${id}?token=${encodeURIComponent(token)}`);
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => {
          const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', ''].find(m => !m || MediaRecorder.isTypeSupported(m));
          recorder = new MediaRecorder(dest.stream, mime ? { mimeType: mime, audioBitsPerSecond: 128000 } : undefined);
          recorder.ondataavailable = async e => { if (e.data.size && ws.readyState === 1) ws.send(await e.data.arrayBuffer()); };
          recorder.start(250);
          liveStarted = Date.now();
          $('goLive').disabled = true; $('end').disabled = false;
          $('liveMsg').textContent = '🔴 You are LIVE. Listeners hear you a few seconds behind. Add markers at scriptures/key moments.';
          elapsedTimer = setInterval(() => { $('elapsed').textContent = '⏱ ' + fmt((Date.now() - liveStarted) / 1000); }, 500);
        };
        ws.onclose = () => { $('liveMsg').textContent = 'Connection closed. If the meeting should continue, tap Go live again.'; $('goLive').disabled = false; $('end').disabled = true; };
        ws.onerror = () => { $('liveMsg').textContent = '⚠️ Live connection error.'; };
      } catch (e) { $('liveMsg').textContent = '⚠️ ' + e.message; }
    };
    $('end').onclick = async () => {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      setTimeout(async () => {
        if (ws) ws.close();
        clearInterval(elapsedTimer);
        try { renderRoom(await api(`/api/rooms/${id}/end`, { method: 'POST', headers: { 'x-host-token': token }, body: '{}' })); } catch {}
        $('goLive').disabled = false; $('end').disabled = true;
        $('liveMsg').textContent = 'Meeting ended. Download the recording below now.';
      }, 600);
    };
    $('addMarker').onclick = async () => {
      const label = $('markerLabel').value.trim() || 'Marker';
      const time = liveStarted ? (Date.now() - liveStarted) / 1000 : undefined;
      await api(`/api/rooms/${id}/markers`, { method: 'POST', headers: { 'x-host-token': token }, body: JSON.stringify({ label, time }) });
      $('markerLabel').value = '';
    };
    async function fetchRecording() {
      const r = await fetch(`/api/rooms/${id}/recording`, { headers: { 'x-host-token': token } });
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || 'No recording'); }
      return r.blob();
    }
    $('dlRec').onclick = async () => {
      try { const blob = await fetchRecording();
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
        a.download = (curRoom.title || 'soundroom') + '.mp3'; a.click();
        $('recMsg').textContent = '✅ Download started.';
      } catch (e) { $('recMsg').textContent = '⚠️ ' + e.message; }
    };
    $('openStudio').onclick = async () => {
      try { $('recMsg').textContent = 'Loading recording into studio…';
        const blob = await fetchRecording();
        studio($('studioBox'), { blob, name: curRoom.title + '.mp3', title: curRoom.title,
          artist: curRoom.host || curRoom.church, album: curRoom.church, date: curRoom.date,
          topic: curRoom.topic, programme: programmeLine(curRoom), markers: curRoom.markers });
        $('recMsg').textContent = '';
      } catch (e) { $('recMsg').textContent = '⚠️ ' + e.message; }
    };
    meetingHandle = window.SoundRoomMeeting.mount($('hostMeeting'), {
      roomId: id, role: 'host', token, room,
      defaultName: room.host || 'Host', defaultBranch: room.church || '', defaultCam: false,
      acquireMedia: async ({ video }) => ensureMic(!!video),
    });
  }
}

/* ================= STUDIO ================= */
function studio(box, preset = {}) {
  box.innerHTML = `<div class="card"><h2>🎚️ Recording Studio</h2>
    ${preset.blob ? '' : '<label>Open an audio file (MP3/WAV/M4A/WebM)</label><input type="file" id="stFile" accept="audio/*">'}
    <p class="small" id="stMsg">${preset.blob ? esc(preset.name || 'Recording loaded') : 'Pick a file to begin.'}</p>
    <canvas id="wave" width="1200" height="150"></canvas>
    <p class="small">Click waveform to seek. Drag to select a part (for trim / clip export). <span id="stTime"></span></p>
    <audio id="stAudio" controls></audio>
    <div class="row">
      <div><label>Selection start (sec)</label><input id="selStart" type="number" step="0.1" value="0"></div>
      <div><label>Selection end (sec, 0 = to end)</label><input id="selEnd" type="number" step="0.1" value="0"></div>
    </div>
    <button class="secondary" id="playSel">▶ Play selection</button>
    <button class="secondary" id="clearSel">Clear selection (use whole file)</button>
    <h3>📌 Markers / chapters (scriptures)</h3>
    <div class="row"><input id="mkLabel" placeholder="e.g. Romans 8:28"><button class="secondary" id="mkAdd">Add marker at playhead</button></div>
    <div id="mkList"></div>
    <h3>✨ Clean up</h3>
    <div class="row">
      <div><label>Gain (dB, -24 to +24)</label><input id="gainDb" type="number" step="1" value="0"></div>
      <div><label>Fade in (sec)</label><input id="fadeIn" type="number" step="0.5" value="0"></div>
      <div><label>Fade out (sec)</label><input id="fadeOut" type="number" step="0.5" value="0"></div>
    </div>
    <label class="check"><input type="checkbox" id="normalize"> Normalize loudness (even volume, good for preaching)</label>
    <label class="check"><input type="checkbox" id="silenceTrim"> Trim silence at start/end</label>
    <h3>🏷️ Title / metadata</h3>
    <div class="row"><div><label>Service / programme (title)</label><input id="metaTitle" value="${esc(preset.title || '')}"></div>
    <div><label>Minister</label><input id="metaArtist" value="${esc(preset.artist || '')}"></div></div>
    <div class="row"><div><label>Church / branch (album)</label><input id="metaAlbum" value="${esc(preset.album || '')}"></div>
    <div><label>Date</label><input id="metaDate" type="date" value="${esc(preset.date || '')}"></div></div>
    <label>Topic</label><input id="metaTopic" value="${esc(preset.topic || '')}">
    <h3>⬇️ Export</h3>
    <button data-exp="mp3">Export MP3</button>
    <button data-exp="wav" class="secondary">Export WAV</button>
    <button data-exp="m4a" class="secondary">Export M4A</button>
    <button data-exp="whatsapp" class="secondary">Small WhatsApp MP3</button>
    <button data-exp="clip" class="secondary">Extract clip (selection)</button>
    <button data-exp="pack" class="secondary">Export pack (MP3 + markers + share text)</button>
    <button id="shareText" class="secondary">Copy share text</button>
    <p class="small">Trim = set a selection, then Export. Clip around a marker: click “Clip ±30s” on the marker. Chapters are written into MP3/M4A exports.</p>
    <p class="small" id="expMsg"></p>
    <div class="card"><h3>🗺️ Coming next (roadmap)</h3>
    <p class="small">Automatic transcript, sermon highlights &amp; scripture detection, TURN relay for strict networks, permanent cloud storage, and host accounts. These need extra services/keys, so they are not faked in this version.</p></div>
  </div>`;
  const $ = x => box.querySelector('#' + x);
  let blob = preset.blob || null, duration = 0, peaks = [];
  let markers = (preset.markers || []).map(m => ({ ...m }));
  const audio = $('stAudio');

  async function loadBlob(b, name) {
    blob = b; audio.src = URL.createObjectURL(b);
    $('stMsg').textContent = 'Loading waveform… ' + (name || '');
    try {
      const buf = await b.arrayBuffer();
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      const decoded = await ac.decodeAudioData(buf.slice(0));
      duration = decoded.duration;
      const ch = decoded.getChannelData(0); const N = 600; peaks = [];
      const step = Math.floor(ch.length / N) || 1;
      for (let i = 0; i < N; i++) { let mx = 0;
        for (let j = 0; j < step; j += Math.max(1, Math.floor(step / 50))) mx = Math.max(mx, Math.abs(ch[i * step + j] || 0));
        peaks.push(mx); }
      draw();
      $('stMsg').textContent = `${name || 'Audio'} — ${fmt(duration)} long.`;
    } catch (e) { $('stMsg').textContent = '⚠️ Could not read waveform (file may still export): ' + e.message; }
  }
  function draw() {
    const c = $('wave'), g = c.getContext('2d');
    g.fillStyle = '#0f141f'; g.fillRect(0, 0, c.width, c.height);
    const s = parseFloat($('selStart').value) || 0, e = parseFloat($('selEnd').value) || 0;
    if (duration && e > s) { g.fillStyle = 'rgba(255,209,102,.18)';
      g.fillRect(s / duration * c.width, 0, (e - s) / duration * c.width, c.height); }
    g.fillStyle = '#ffd166';
    const w = c.width / Math.max(1, peaks.length);
    peaks.forEach((p, i) => { const h = Math.max(2, p * c.height); g.fillRect(i * w, (c.height - h) / 2, Math.max(1, w - 1), h); });
    g.fillStyle = '#30a46c';
    markers.forEach(m => { if (duration) g.fillRect(m.time / duration * c.width - 1, 0, 3, c.height); });
    if (duration && audio.currentTime) { g.fillStyle = '#e5484d';
      g.fillRect(audio.currentTime / duration * c.width - 1, 0, 2, c.height); }
  }
  audio.ontimeupdate = () => { $('stTime').textContent = fmt(audio.currentTime) + ' / ' + fmt(duration || audio.duration); draw(); };
  audio.onloadedmetadata = () => { if (!duration) duration = audio.duration; };
  let dragStart = null;
  const posTime = ev => { const r = $('wave').getBoundingClientRect();
    return Math.max(0, Math.min(duration || 0, (ev.clientX - r.left) / r.width * (duration || 0))); };
  $('wave').addEventListener('pointerdown', ev => { dragStart = posTime(ev); });
  $('wave').addEventListener('pointerup', ev => {
    const t = posTime(ev);
    if (dragStart !== null && Math.abs(t - dragStart) > 0.5) {
      $('selStart').value = Math.min(dragStart, t).toFixed(1);
      $('selEnd').value = Math.max(dragStart, t).toFixed(1);
    } else { audio.currentTime = t; }
    dragStart = null; draw();
  });
  $('selStart').oninput = draw; $('selEnd').oninput = draw;
  $('clearSel').onclick = () => { $('selStart').value = 0; $('selEnd').value = 0; draw(); };
  $('playSel').onclick = () => {
    const s = parseFloat($('selStart').value) || 0, e = parseFloat($('selEnd').value) || 0;
    audio.currentTime = s; audio.play();
    if (e > s) { const iv = setInterval(() => { if (audio.currentTime >= e) { audio.pause(); clearInterval(iv); } }, 200); }
  };
  function renderMarkers() {
    $('mkList').innerHTML = markers.slice().sort((a, b) => a.time - b.time).map((m, i) =>
      `<div class="marker"><code>${fmt(m.time)}</code><span>${esc(m.label)}</span>
       <button class="secondary" data-go="${i}">Play</button>
       <button class="secondary" data-clip="${i}">Clip ±30s</button>
       <button class="secondary" data-del="${i}">Delete</button></div>`).join('') || '<p class="small">No markers yet.</p>';
    const sorted = markers.slice().sort((a, b) => a.time - b.time);
    box.querySelectorAll('[data-go]').forEach(b => b.onclick = () => { audio.currentTime = sorted[+b.dataset.go].time; audio.play(); });
    box.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { markers = markers.filter(m => m !== sorted[+b.dataset.del]); renderMarkers(); draw(); });
    box.querySelectorAll('[data-clip]').forEach(b => b.onclick = () => {
      const m = sorted[+b.dataset.clip];
      $('selStart').value = Math.max(0, m.time - 30).toFixed(1);
      $('selEnd').value = (m.time + 30).toFixed(1); draw();
      doExport('mp3', '-clip');
    });
    draw();
  }
  $('mkAdd').onclick = () => {
    markers.push({ time: Math.round(audio.currentTime * 10) / 10, label: $('mkLabel').value.trim() || 'Marker' });
    $('mkLabel').value = ''; renderMarkers();
  };
  if ($('stFile')) $('stFile').onchange = e => { if (e.target.files[0]) loadBlob(e.target.files[0], e.target.files[0].name); };
  $('shareText').onclick = e => {
    const mk = markers.slice().sort((a, b) => a.time - b.time).map(m => `${fmt(m.time)}  ${m.label}`).join('\n');
    copyText(`🙏 ${[$('metaAlbum').value, $('metaTitle').value || 'Church recording', fmtDate($('metaDate').value),
      $('metaArtist').value ? 'Minister: ' + $('metaArtist').value : '',
      $('metaTopic').value ? 'Topic: ' + $('metaTopic').value : ''].filter(Boolean).join(' ✦ ')}\n${mk ? '\nMarkers:\n' + mk : ''}`, e.target);
  };
  async function doExport(kind, suffix = '') {
    if (!blob) { $('expMsg').textContent = '⚠️ Load an audio file / recording first.'; return; }
    const format = kind === 'clip' || kind === 'pack' ? 'mp3' : kind;
    if (kind === 'clip' && !(parseFloat($('selEnd').value) > parseFloat($('selStart').value))) {
      $('expMsg').textContent = '⚠️ Select a part on the waveform first (drag), then extract the clip.'; return; }
    const q = new URLSearchParams({ format, start: $('selStart').value || 0, end: $('selEnd').value || 0,
      gainDb: $('gainDb').value || 0, fadeIn: $('fadeIn').value || 0, fadeOut: $('fadeOut').value || 0,
      normalize: $('normalize').checked ? 1 : 0, silenceTrim: $('silenceTrim').checked ? 1 : 0,
      title: $('metaTitle').value, artist: $('metaArtist').value, album: $('metaAlbum').value,
      date: $('metaDate').value, topic: $('metaTopic').value, duration: duration || 0,
      markers: JSON.stringify(markers), pack: kind === 'pack' ? 1 : 0 });
    $('expMsg').textContent = 'Processing on server… (long files can take a minute)';
    try {
      const r = await fetch('/api/export?' + q, { method: 'POST', body: blob });
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || 'Export failed'); }
      const out = await r.blob();
      const cd = r.headers.get('Content-Disposition') || '';
      const name = (cd.match(/filename="([^"]+)"/) || [])[1] || ('soundroom' + suffix + '.' + format);
      const a = document.createElement('a'); a.href = URL.createObjectURL(out); a.download = name; a.click();
      $('expMsg').textContent = '✅ Exported ' + name + ' (' + Math.round(out.size / 1024) + ' KB).';
    } catch (e) { $('expMsg').textContent = '⚠️ ' + e.message; }
  }
  box.querySelectorAll('[data-exp]').forEach(b => b.onclick = () => doExport(b.dataset.exp));
  renderMarkers();
  if (blob) loadBlob(blob, preset.name);
}

/* ================= ROUTER ================= */
const path = location.pathname;
if (path === '/') home();
else if (path === '/studio') { app.innerHTML = '<div id="st"></div>'; studio(document.getElementById('st')); }
else if (path.startsWith('/r/')) listen(path.slice(3).toUpperCase());
else if (path.startsWith('/host/')) host(path.slice(6).toUpperCase());
else home();
