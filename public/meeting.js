'use strict';
/* SoundRoom meeting layer: WebRTC mesh video meeting (Zoom/Meet-style) over
   the SoundRoom signaling WebSocket. Public STUN only — no paid TURN.
   Mesh suits small groups (branches); see README for guidance. */
(function () {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];

  function mount(el, opts) {
    const role = opts.role === 'host' ? 'host' : 'participant';
    const S = {
      room: opts.room || {}, peers: new Map(), pcs: new Map(), tiles: new Map(),
      selfId: sessionStorage.getItem('sr-peer-' + opts.roomId) || Math.random().toString(36).slice(2, 12),
      ws: null, joined: false, admitted: false, leaving: false, reconnectMs: 1000,
      wantMic: opts.defaultMic !== false, wantCam: opts.defaultCam !== false, hand: false, screenStream: null,
      mediaTried: false, chatIds: new Set(),
      localStream: null, layout: 'gallery', pinnedId: null, spotlightId: null,
      activeSpeaker: null, levels: new Map(), analysers: new Map(),
      audioCtx: null, composite: null, chatOpen: false, peopleOpen: false,
      name: opts.defaultName || '', branch: opts.defaultBranch || '',
      mixer: window.SoundRoomMixer ? SoundRoomMixer.load(opts.roomId) : null,
      mixerOpen: false, rawStream: null, chain: null, remoteAudio: new Map(),
    };
    sessionStorage.setItem('sr-peer-' + opts.roomId, S.selfId);

    el.innerHTML = `
    <div class="srm">
      <div class="lobby">
        <h2>${role === 'host' ? '🎥 Host video meeting' : '🎥 Join the video meeting'}</h2>
        <p class="small">Turn on your camera and microphone, see every branch, and speak together.
        ${role === 'participant' ? 'Prefer low data? Use “Listen only” below instead.' : ''}</p>
        <div class="row">
          <div><label>Your name</label><input class="f-name" placeholder="e.g. Pastor John" value="${esc(S.name)}"></div>
          <div><label>Church / branch (optional)</label><input class="f-branch" placeholder="e.g. Ikeja Branch" value="${esc(S.branch)}"></div>
        </div>
        <div class="lobby-preview"><video class="preview" autoplay muted playsinline></video>
          <div class="lobby-off" style="display:none">📷</div></div>
        <div class="toggle-row">
          <button class="t-mic" type="button">🎤 Mic on</button>
          <button class="t-cam" type="button">📷 Camera on</button>
        </div>
        <label>Microphone level</label><div class="meter"><div class="level"></div></div>
        <div class="row dev-row">
          <div><label>Microphone</label><select class="dev-mic"><option value="">Default microphone</option></select></div>
          <div><label>Camera</label><select class="dev-cam"><option value="">Default camera</option></select></div>
        </div>
        <p class="small msg">Tap “Test camera &amp; mic”, allow permission, check yourself, then join.</p>
        <button class="secondary test-btn" type="button">Test camera &amp; mic</button>
        <button class="live join-btn" type="button">${role === 'host' ? 'Join meeting as host' : 'Join meeting'}</button>
      </div>
      <div class="meeting" style="display:none">
        <p><span class="badge m-status">Connecting…</span> <span class="badge m-count"></span>
        <span class="badge m-mode"></span></p>
        <p class="small m-diag" aria-live="polite">🔎 Audio diagnostics: waiting to join…</p>
        <div class="banner m-banner" style="display:none"></div>
        ${role === 'host' ? `<div class="host-tools">
          <label style="margin:0">Mode</label>
          <select class="h-mode"><option value="meeting">Meeting — everyone can speak</option>
          <option value="broadcast">Broadcast — host only, others watch/listen</option></select>
          <button class="secondary h-lock" type="button">🔓 Lock room (waiting room)</button>
          <button class="secondary h-record" type="button">⏺ Record meeting video (this device)</button>
        </div>` : ''}
        <div class="meeting-flex">
          <div class="stage-wrap">
            <div class="reactions"></div>
            <div class="stage count-1"></div>
            <div class="toolbar">
              <button class="b-mic" type="button">🎤 Mic</button>
              <button class="b-cam" type="button">📷 Camera</button>
              <button class="b-share secondary" type="button">🖥 Share</button>
              <button class="b-hand secondary" type="button">✋ Hand</button>
              <button class="b-react secondary" type="button">🙏 Amen</button>
              <button class="b-tone secondary" type="button">🔔 Test sound</button>
              <button class="b-mixer secondary" type="button">🎚️ Mixer</button>
              <button class="b-people secondary" type="button">👥 People</button>
              <button class="b-chat secondary" type="button">💬 Chat</button>
              <button class="b-layout secondary" type="button">⭐ Spotlight</button>
              <button class="b-full secondary" type="button">⛶ Full screen</button>
              <button class="b-pip secondary" type="button">🗔 PiP</button>
              <button class="b-leave danger" type="button">Leave</button>
            </div>
          </div>
          <aside class="sidebar" style="display:none">
            <div class="people-box"><h3>👥 People</h3><div class="people"></div></div>
            <div class="chat-box" style="display:none"><h3>💬 Chat</h3>
              <div class="chat-log"></div>
              <div class="row"><input class="chat-input" placeholder="Type a message…" maxlength="500">
              <button class="chat-send" type="button">Send</button></div>
            </div>
          </aside>
        </div>
        <div class="mixer-panel" style="display:none"></div>
        <p class="small">Best for small groups of branches (about 2–8 cameras). On strict networks a
        connection may fail without a TURN relay — if someone cannot connect, they can still use
        “Listen only” below. Use headphones to avoid echo.</p>
      </div>
    </div>`;
    const $ = sel => el.querySelector(sel);
    const msg = t => { $('.msg').textContent = t; };
    const banner = (html, ms) => {
      const b = $('.m-banner'); b.innerHTML = html; b.style.display = html ? 'block' : 'none';
      if (ms) setTimeout(() => { if (b.innerHTML === html) b.style.display = 'none'; }, ms);
    };
    const publishAllowed = () => role === 'host' || (S.room.mode || 'meeting') === 'meeting';
    const hasMic = () => !!(((S.rawStream || S.localStream) || {}).getAudioTracks && (S.rawStream || S.localStream).getAudioTracks().some(t => t.readyState === 'live'));
    const hasCam = () => !!(S.localStream && S.localStream.getVideoTracks().some(t => t.readyState === 'live'));
    const effMic = () => S.wantMic && hasMic() && publishAllowed();
    const effCam = () => S.wantCam && hasCam() && publishAllowed();

    /* ---------- local media ---------- */
    async function acquire() {
      if (opts.acquireMedia) {
        try { S.localStream = await opts.acquireMedia({ video: S.wantCam }); }
        catch (e) { S.localStream = new MediaStream();
          msg('No microphone/camera available (' + e.message + '). You can still join to watch/listen; allow permission, then tap “No mic — tap to retry”.'); }
        return S.localStream;
      }
      const micId = (S.mixer && S.mixer.inputId) || $('.dev-mic').value, camId = $('.dev-cam').value;
      const mx = S.mixer || {};
      const audio = { echoCancellation: mx.echoCancellation !== false,
        noiseSuppression: mx.noiseSuppression !== false, autoGainControl: !!mx.autoGainControl,
        channelCount: { ideal: 2 },
        ...(micId ? { deviceId: { exact: micId } } : {}) };
      const video = { width: { ideal: 1280 }, height: { ideal: 720 },
        ...(camId ? { deviceId: { exact: camId } } : {}) };
      try { S.localStream = await navigator.mediaDevices.getUserMedia({ audio, video }); }
      catch (e1) {
        try { S.localStream = await navigator.mediaDevices.getUserMedia({ audio }); msg('Camera unavailable — joining with microphone only.'); }
        catch (e2) {
          try { S.localStream = await navigator.mediaDevices.getUserMedia({ video }); msg('Microphone unavailable — joining with camera only.'); }
          catch (e3) { S.localStream = new MediaStream(); msg('No camera/mic permission — you can still join to watch and listen. Allow permission in the browser address bar to speak.'); }
        }
      }
      buildChain();
      return S.localStream;
    }
    /* Local channel strip: raw mic -> noise gate -> 3-band EQ -> compressor
       -> gain -> limiter -> published track. The destination track identity
       stays stable across device/preset changes, so peers never renegotiate.
       Hosts skip this: app.js runs the same chain for meeting+HLS+recording
       and listens for 'sr-mixer-change'. */
    function buildChain() {
      if (opts.acquireMedia || !S.localStream) return;
      const rawAudio = S.localStream.getAudioTracks();
      if (!rawAudio.length) { S.rawStream = S.localStream; return; }
      S.rawStream = S.localStream;
      try {
        S.audioCtx = S.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        const ctx = S.audioCtx;
        if (!S.chain) {
          const gate = ctx.createGain();
          const bass = ctx.createBiquadFilter(); bass.type = 'lowshelf'; bass.frequency.value = 200;
          const mid = ctx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 1000; mid.Q.value = 0.8;
          const treble = ctx.createBiquadFilter(); treble.type = 'highshelf'; treble.frequency.value = 4000;
          const comp = ctx.createDynamicsCompressor();
          const gain = ctx.createGain();
          const limiter = ctx.createDynamicsCompressor();
          limiter.threshold.value = -3; limiter.ratio.value = 20; limiter.attack.value = 0.002;
          const dest = ctx.createMediaStreamDestination();
          gate.connect(bass); bass.connect(mid); mid.connect(treble); treble.connect(comp);
          comp.connect(gain); gain.connect(limiter); limiter.connect(dest);
          S.chain = { gate, bass, mid, treble, comp, gain, limiter, dest, src: null, rawAn: null };
        }
        if (S.chain.src) { try { S.chain.src.disconnect(); } catch {} }
        S.chain.src = ctx.createMediaStreamSource(new MediaStream(rawAudio));
        S.chain.rawAn = ctx.createAnalyser(); S.chain.rawAn.fftSize = 512;
        S.chain.src.connect(S.chain.rawAn);
        S.chain.src.connect(S.chain.gate);
        S.localStream = new MediaStream([...S.chain.dest.stream.getAudioTracks(),
          ...S.rawStream.getVideoTracks()]);
        applyMixerToChain();
      } catch (e) { console.warn('mixer chain', e); }
    }
    function applyMixerToChain() {
      if (!S.chain || !S.mixer) return;
      const m = S.mixer, c = S.chain, t = S.audioCtx.currentTime;
      c.bass.gain.setTargetAtTime(m.bass, t, 0.03);
      c.mid.gain.setTargetAtTime(m.mid, t, 0.03);
      c.treble.gain.setTargetAtTime(m.treble, t, 0.03);
      c.comp.threshold.setTargetAtTime(m.compressor ? m.compThreshold : 0, t, 0.03);
      c.comp.ratio.setTargetAtTime(m.compressor ? 4 : 1, t, 0.03);
      c.gain.gain.setTargetAtTime(m.gain / 100, t, 0.03);
      if (!m.gate) c.gate.gain.setTargetAtTime(1, t, 0.03);
    }
    function saveMixer() {
      if (!S.mixer) return;
      S.mixer = SoundRoomMixer.save(opts.roomId, S.mixer);
      applyMixerToChain(); applyRemoteGains();
      window.dispatchEvent(new CustomEvent('sr-mixer-change',
        { detail: { roomId: opts.roomId, role, mixer: S.mixer } }));
    }
    function applyTracks() {
      if (!S.localStream) return;
      S.localStream.getAudioTracks().forEach(t => { t.enabled = effMic(); });
      if (!S.screenStream) S.localStream.getVideoTracks().forEach(t => { t.enabled = effCam(); });
      const pv = $('.preview');
      if (pv.srcObject !== S.localStream) pv.srcObject = S.localStream;
      $('.lobby-off').style.display = effCam() ? 'none' : 'flex';
      syncButtons(); sendState();
      const self = S.peers.get(S.selfId);
      if (self) { self.mic = effMic(); self.camera = effCam() || !!S.screenStream; }
      renderTiles(); renderPeople();
    }
    function syncButtons() {
      const set = (sel, on, label) => { const b = $(sel); if (!b) return;
        b.textContent = label; b.classList.toggle('off', !on); };
      const micLabel = !S.mediaTried ? '🎤 Mic — not tested' : !hasMic() ? '🚫 No mic — tap to retry'
        : effMic() ? '🎤 Mic on' : '🔇 Mic off';
      const camLabel = !S.mediaTried ? '📷 Camera — not tested' : !hasCam() ? '🚫 No camera — tap to retry'
        : effCam() ? '📷 Camera on' : '🚫 Camera off';
      set('.t-mic', effMic(), micLabel); set('.t-cam', effCam(), camLabel);
      set('.b-mic', effMic(), micLabel); set('.b-cam', effCam(), camLabel);
      const hb = $('.b-hand'); if (hb) hb.classList.toggle('on', S.hand);
      const sb = $('.b-share'); if (sb) { sb.classList.toggle('on', !!S.screenStream);
        sb.textContent = S.screenStream ? '🖥 Stop share' : '🖥 Share'; }
    }
    async function listDevices() {
      $('.dev-row').style.display = opts.acquireMedia ? 'none' : '';
      try { S.devices = await navigator.mediaDevices.enumerateDevices(); renderMixerDevices(); } catch {}
      if (opts.acquireMedia) return;
      try {
        const devs = await navigator.mediaDevices.enumerateDevices();
        const fill = (sel, kind, label) => {
          const s = $(sel); const cur = s.value;
          s.innerHTML = `<option value="">Default ${label}</option>` + devs.filter(d => d.kind === kind)
            .map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || label + ' ' + (i + 1))}</option>`).join('');
          s.value = cur;
        };
        fill('.dev-mic', 'audioinput', 'microphone'); fill('.dev-cam', 'videoinput', 'camera');
        S.devices = devs; renderMixerDevices();
      } catch {}
    }
    function levelMeter() {
      if (!S.localStream || !S.localStream.getAudioTracks().length) return;
      S.audioCtx = S.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const src = S.audioCtx.createMediaStreamSource(new MediaStream(S.localStream.getAudioTracks()));
      const an = S.audioCtx.createAnalyser(); an.fftSize = 512; src.connect(an);
      const data = new Uint8Array(an.frequencyBinCount);
      (function tick() {
        if (!document.body.contains(el)) return;
        an.getByteTimeDomainData(data);
        let peak = 0; for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128);
        const bar = $('.level'); if (bar) bar.style.width = Math.min(100, peak * 140) + '%';
        requestAnimationFrame(tick);
      })();
    }
    async function testMedia() {
      msg('Asking for camera & microphone permission…');
      await acquire(); S.mediaTried = true; applyTracks(); await listDevices(); levelMeter();
      if (hasMic() && hasCam()) msg('✅ Camera and microphone working. Check your picture and mic level, then join.');
      else if (hasMic()) msg('🎤 Microphone working, no camera. You can join and speak; tap “No camera” to retry camera permission.');
      else if (hasCam()) msg('📷 Camera working, no microphone. Others will see but not hear you; tap “No mic” to retry.');
      else if (!msg) {}
      syncButtons();
    }
    $('.test-btn').onclick = testMedia;
    $('.t-mic').onclick = async () => { if (!hasMic()) { S.wantMic = true; await testMedia(); }
      else { S.wantMic = !S.wantMic; applyTracks(); } };
    $('.t-cam').onclick = async () => { if (!hasCam()) { S.wantCam = true; await testMedia(); }
      else { S.wantCam = !S.wantCam; applyTracks(); } };
    $('.dev-mic').onchange = $('.dev-cam').onchange = async () => {
      const old = S.localStream; await acquire();
      if (old) old.getTracks().forEach(t => t.stop());
      replaceTracks(); applyTracks(); levelMeter();
    };

    /* ---------- signaling ---------- */
    function send(obj) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(obj)); }
    function sendState() {
      send({ type: 'state', mic: effMic(), camera: effCam() || !!S.screenStream,
        hand: S.hand, screen: !!S.screenStream });
    }
    function connect() {
      const q = new URLSearchParams({ peerId: S.selfId, role, name: S.name, branch: S.branch,
        mic: effMic() ? 1 : 0, camera: effCam() ? 1 : 0 });
      if (role === 'host') q.set('token', opts.token || '');
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      S.ws = new WebSocket(`${proto}://${location.host}/ws/room/${opts.roomId}?${q}`);
      S.ws.onopen = () => { S.reconnectMs = 1000; $('.m-status').textContent = 'Connected'; sendState(); };
      S.ws.onmessage = ev => { try { onSignal(JSON.parse(ev.data)); } catch {} };
      S.ws.onclose = () => {
        if (S.leaving) return;
        $('.m-status').textContent = 'Reconnecting…';
        closeAllPcs();
        setTimeout(() => { if (!S.leaving && S.joined) connect(); }, S.reconnectMs);
        S.reconnectMs = Math.min(8000, S.reconnectMs * 2);
      };
      S.ws.onerror = () => { try { S.ws.close(); } catch {} };
    }
    function onSignal(m) {
      if (m.type === 'welcome') {
        S.selfId = m.selfId; S.admitted = m.admitted;
        sessionStorage.setItem('sr-peer-' + opts.roomId, S.selfId);
        if (!m.admitted) banner('⏳ You are in the waiting room. The host will admit you shortly — stay on this page.');
      } else if (m.type === 'admitted') {
        S.admitted = true; banner('✅ The host admitted you. Welcome!', 4000); ensurePcs();
      } else if (m.type === 'roster') {
        S.room = m.room;
        if (m.spotlightId && m.spotlightId !== S.spotlightId) S.layout = 'spotlight';
        S.spotlightId = m.spotlightId;
        const before = new Set(S.peers.keys());
        S.peers = new Map(m.peers.map(p => [p.id, p]));
        for (const id of before) if (!S.peers.has(id)) dropPc(id);
        renderHeader(); renderTiles(); renderPeople(); renderMixer();
        if (S.admitted) ensurePcs();
        applyTracksSoft();
      } else if (m.type === 'signal') {
        handlePeerSignal(m.from, m.data);
      } else if (m.type === 'peer-left') {
        dropPc(m.peerId); S.peers.delete(m.peerId); renderTiles(); renderPeople();
      } else if (m.type === 'chat') {
        addChat(m);
      } else if (m.type === 'reaction') {
        floatReaction(m.emoji, m.name);
      } else if (m.type === 'mode') {
        S.room.mode = m.mode; renderHeader(); applyTracks();
        banner(m.mode === 'broadcast'
          ? '📺 Broadcast mode: host only — your mic/camera are off, watch and listen.'
          : '🎥 Meeting mode: everyone can turn mic/camera on.', 6000);
      } else if (m.type === 'control') {
        if (m.action === 'mute') { S.wantMic = false; applyTracks(); banner('🔇 The host muted your microphone.', 5000); }
        if (m.action === 'camera-off') { S.wantCam = false; applyTracks(); banner('🚫 The host turned your camera off.', 5000); }
        if (m.action === 'ask-unmute') {
          banner('🎤 The host is asking you to unmute. <button class="secondary unmute-yes" type="button">Unmute me</button>');
          const b = $('.unmute-yes'); if (b) b.onclick = () => { S.wantMic = true; applyTracks(); banner(''); };
        }
      } else if (m.type === 'removed') {
        S.leaving = true; banner('🚪 ' + esc(m.message || 'You were removed.'));
        closeAllPcs(); try { S.ws.close(); } catch {}
      } else if (m.type === 'meeting-ended') {
        banner('🙏 The host ended the meeting. Thank you for joining.');
        if (role !== 'host') { S.leaving = true; closeAllPcs(); try { S.ws.close(); } catch {} }
      } else if (m.type === 'error') {
        banner('⚠️ ' + esc(m.message || 'Error'), 5000);
      }
    }
    function applyTracksSoft() { // mode may have changed publish permission
      if (!S.localStream) return;
      S.localStream.getAudioTracks().forEach(t => { t.enabled = effMic(); });
      if (!S.screenStream) S.localStream.getVideoTracks().forEach(t => { t.enabled = effCam(); });
      syncButtons();
    }
    function renderHeader() {
      const admitted = [...S.peers.values()].filter(p => p.admitted);
      if (S.joined && S.admitted && !admitted.some(p => p.id === S.selfId))
        admitted.push({ id: S.selfId, admitted: true });
      const waiting = [...S.peers.values()].filter(p => !p.admitted);
      $('.m-count').textContent = `👥 ${admitted.length} in meeting` + (waiting.length ? ` • ⏳ ${waiting.length} waiting` : '');
      $('.m-mode').textContent = (S.room.mode === 'broadcast' ? '📺 Broadcast mode' : '🎥 Meeting mode')
        + (S.room.locked ? ' • 🔒 Locked' : '');
      const ds = S.room.displayStatus || S.room.status;
      $('.m-status').textContent = !S.admitted ? '⏳ Waiting room'
        : ds === 'live' ? '🔴 LIVE • In meeting' : '🟢 In meeting • live now';
      $('.m-status').className = 'badge m-status live';
      renderDiag();
      if (role === 'host') {
        $('.h-mode').value = S.room.mode || 'meeting';
        $('.h-lock').textContent = S.room.locked ? '🔒 Room locked — tap to unlock' : '🔓 Lock room (waiting room)';
      }
    }

    /* ---------- WebRTC mesh (perfect negotiation) ---------- */
    function ensurePcs() {
      for (const p of S.peers.values()) {
        if (p.id === S.selfId || !p.admitted) continue;
        if (!S.pcs.has(p.id)) createPc(p.id);
      }
    }
    function createPc(peerId) {
      const pc = new RTCPeerConnection({ iceServers: ICE });
      const entry = { pc, stream: new MediaStream(), makingOffer: false, ignoreOffer: false,
        polite: S.selfId < peerId, quality: '' };
      S.pcs.set(peerId, entry);
      if (S.localStream) S.localStream.getTracks().forEach(t => pc.addTrack(t, S.localStream));
      if (S.screenStream) {
        const vs = pc.getSenders().find(s => s.track && s.track.kind === 'video');
        if (vs) vs.replaceTrack(S.screenStream.getVideoTracks()[0]);
      }
      pc.ontrack = ev => {
        const incoming = ev.streams && ev.streams[0] ? ev.streams[0].getTracks() : [ev.track];
        incoming.forEach(t => {
          if (t && !entry.stream.getTracks().includes(t)) entry.stream.addTrack(t);
          if (t) t.onunmute = () => { attachRemote(peerId); renderDiag(); };
        });
        entry.remoteAudio = entry.stream.getAudioTracks().some(t => t.readyState === 'live');
        entry.remoteVideo = entry.stream.getVideoTracks().some(t => t.readyState === 'live');
        attachRemote(peerId); watchLevel(peerId, entry.stream); routeRemoteAudio(peerId, entry.stream); renderDiag();
      };
      pc.onicecandidate = ev => {
        if (ev.candidate) send({ type: 'signal', to: peerId, data: { candidate: ev.candidate } });
      };
      pc.onnegotiationneeded = async () => {
        try {
          entry.makingOffer = true;
          await pc.setLocalDescription();
          send({ type: 'signal', to: peerId, data: { description: pc.localDescription } });
        } catch {} finally { entry.makingOffer = false; }
      };
      pc.onconnectionstatechange = () => {
        const tile = S.tiles.get(peerId);
        if (tile) tile.querySelector('.quality').textContent =
          pc.connectionState === 'connected' ? (entry.quality || '● connected') : '● ' + pc.connectionState;
        if (pc.connectionState === 'disconnected') setTimeout(() => {
          if (pc.connectionState === 'disconnected') { try { pc.restartIce(); } catch {} }
        }, 3000);
        if (pc.connectionState === 'failed') { try { pc.restartIce(); } catch {} }
        renderDiag();
      };
      return entry;
    }
    async function handlePeerSignal(from, data) {
      if (!data) return;
      let entry = S.pcs.get(from);
      if (!entry) entry = createPc(from);
      const pc = entry.pc;
      try {
        if (data.description) {
          const offerCollision = data.description.type === 'offer' &&
            (entry.makingOffer || pc.signalingState !== 'stable');
          entry.ignoreOffer = !entry.polite && offerCollision;
          if (entry.ignoreOffer) return;
          await pc.setRemoteDescription(data.description);
          if (data.description.type === 'offer') {
            await pc.setLocalDescription();
            send({ type: 'signal', to: from, data: { description: pc.localDescription } });
          }
        } else if (data.candidate) {
          try { await pc.addIceCandidate(data.candidate); }
          catch (e) { if (!entry.ignoreOffer) throw e; }
        }
      } catch (e) { console.warn('signal', e); }
    }
    function dropPc(peerId) {
      const entry = S.pcs.get(peerId);
      if (entry) { try { entry.pc.close(); } catch {} S.pcs.delete(peerId); }
      S.analysers.delete(peerId); S.levels.delete(peerId);
      const ra = S.remoteAudio.get(peerId);
      if (ra) { try { ra.src.disconnect(); ra.gain.disconnect(); } catch {} S.remoteAudio.delete(peerId); }
    }
    function closeAllPcs() { [...S.pcs.keys()].forEach(dropPc); }
    function replaceTracks() {
      if (!S.localStream) return;
      for (const { pc } of S.pcs.values()) {
        for (const kind of ['audio', 'video']) {
          const track = kind === 'video' && S.screenStream
            ? S.screenStream.getVideoTracks()[0]
            : S.localStream.getTracks().find(t => t.kind === kind);
          const sender = pc.getSenders().find(s => s.track && s.track.kind === kind);
          if (sender && track) sender.replaceTrack(track);
          else if (!sender && track) pc.addTrack(track, S.localStream);
        }
      }
    }
    setInterval(async () => { // connection quality badges
      if (!S.joined) return;
      for (const [id, entry] of S.pcs) {
        try {
          const stats = await entry.pc.getStats();
          let loss = null, rtt = null;
          stats.forEach(s => {
            if (s.type === 'inbound-rtp' && s.packetsReceived > 0)
              loss = Math.round(100 * (s.packetsLost || 0) / (s.packetsReceived + (s.packetsLost || 0)));
            if (s.type === 'candidate-pair' && s.state === 'succeeded' && s.currentRoundTripTime != null)
              rtt = Math.round(s.currentRoundTripTime * 1000);
          });
          entry.quality = loss == null ? '● connected'
            : (loss > 8 || (rtt && rtt > 600) ? '● weak connection' : loss > 2 ? '● fair' : '● good')
              + (rtt != null ? ` ${rtt}ms` : '');
          const tile = S.tiles.get(id);
          if (tile && entry.pc.connectionState === 'connected')
            tile.querySelector('.quality').textContent = entry.quality;
        } catch {}
      }
    }, 5000);

    /* ---------- speaking indicator ---------- */
    function watchLevel(id, stream) {
      if (!stream || !stream.getAudioTracks().length) return;
      const prev = S.analysers.get(id);
      if (prev && prev.streamId === stream.id) return;
      try {
        S.audioCtx = S.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        if (S.audioCtx.state === 'suspended') S.audioCtx.resume().catch(() => {});
        if (prev && prev.src) { try { prev.src.disconnect(); } catch {} }
        const src = S.audioCtx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
        const an = S.audioCtx.createAnalyser(); an.fftSize = 512; src.connect(an);
        an.src = src; an.streamId = stream.id;
        S.analysers.set(id, an);
      } catch {}
    }
    function renderDiag() {
      const box = $('.m-diag'); if (!box) return;
      if (!S.joined) { box.textContent = '🔎 Audio diagnostics: waiting to join…'; return; }
      const remotes = [...S.pcs.entries()];
      if (!remotes.length) {
        box.textContent = '🔎 Audio diagnostics: no other participant connected yet — when a branch/host joins, their audio-track status and level will show here and on their tile.';
        return;
      }
      box.textContent = '🔎 Audio diagnostics: ' + remotes.map(([id, e]) => {
        const peer = S.peers.get(id);
        const name = peer ? peer.name : 'Participant';
        const lvl = Math.round((S.levels.get(id) || 0) * 100);
        return `${name}: ${e.pc.connectionState}, audio track ${e.remoteAudio ? 'received 🔊' : 'NOT received 🔇'}, level ${lvl}%`;
      }).join(' • ');
    }
    setInterval(() => {
      if (!S.joined) return;
      let best = null, bestLevel = 0.12;
      const data = new Uint8Array(256);
      for (const [id, an] of S.analysers) {
        an.getByteTimeDomainData(data);
        let peak = 0; for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128);
        S.levels.set(id, peak);
        const tile = S.tiles.get(id);
        if (tile) {
          tile.classList.toggle('speaking', peak > 0.12);
          const bar = tile.querySelector('.level-fill');
          if (bar) bar.style.width = Math.min(100, peak * 160) + '%';
          const diag = tile.querySelector('.diag');
          if (diag && id !== S.selfId) {
            const e = S.pcs.get(id);
            diag.textContent = e && e.remoteAudio
              ? `🔊 audio received • level ${Math.round(peak * 100)}%`
              : '🔇 no audio track yet';
          }
        }
        if (peak > bestLevel) { bestLevel = peak; best = id; }
      }
      // mixer meters + clipping + noise gate
      if (S.mixerOpen) {
        el.querySelectorAll('.mx-meter-fill').forEach(bar => {
          const lvl = S.levels.get(bar.dataset.meter === 'self' ? S.selfId : bar.dataset.meter) || 0;
          bar.style.width = Math.min(100, lvl * 160) + '%';
          bar.classList.toggle('hot', lvl > 0.85);
        });
        const clip = $('.mx-clip');
        if (clip) clip.classList.toggle('clipping', (S.levels.get(S.selfId) || 0) > 0.95);
      }
      if (S.chain && S.chain.rawAn && S.mixer && S.mixer.gate > 0) {
        S.chain.rawAn.getByteTimeDomainData(data);
        let peak = 0; for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128);
        const open = peak * 100 >= S.mixer.gate;
        S.chain.gate.gain.setTargetAtTime(open ? 1 : 0, S.audioCtx.currentTime, open ? 0.01 : 0.12);
      }
      renderDiag();
      if (best && best !== S.activeSpeaker) { S.activeSpeaker = best; if (S.layout === 'spotlight') renderTiles(); }
    }, 250);


    /* ---------- audio mixer / media engine ---------- */
    const chanKey = p => ((p.name || 'Guest') + '|' + (p.branch || '')).toLowerCase();
    function renderMixerDevices() {
      const devs = S.devices || [];
      const fill = (sel, kind, label, cur) => {
        const elx = $(sel); if (!elx) return;
        elx.innerHTML = `<option value="">Default ${label}</option>` + devs.filter(d => d.kind === kind)
          .map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || label + ' ' + (i + 1))}</option>`).join('');
        elx.value = cur || '';
      };
      if (S.mixer) {
        fill('.mx-input', 'audioinput', 'microphone / USB mixer', S.mixer.inputId);
        fill('.mx-output', 'audiooutput', 'speaker', S.mixer.outputId);
      }
    }
    async function applyOutputDevice() {
      const id = S.mixer && S.mixer.outputId;
      let ok = false;
      try {
        if (S.audioCtx && S.audioCtx.setSinkId) { await S.audioCtx.setSinkId(id || ''); ok = true; }
      } catch {}
      for (const tile of S.tiles.values()) {
        const v = tile.querySelector('video');
        if (v && v.setSinkId) { try { await v.setSinkId(id || ''); ok = true; } catch {} }
      }
      const note = $('.mx-sink-note');
      if (note) note.textContent = id
        ? (ok ? '🔊 Speaker output selected.' : '⚠️ This browser cannot choose a speaker output (setSinkId unsupported) — sound uses the system default speaker.')
        : '🔊 Using the default speaker. Pick a speaker above if your browser supports output selection.';
    }
    function applyRemoteGains() {
      if (!S.mixer) return;
      for (const [peerId, ra] of S.remoteAudio) {
        const peer = S.peers.get(peerId);
        const key = peer ? chanKey(peer) : peerId;
        ra.gain.gain.setTargetAtTime(SoundRoomMixer.channelGain(S.mixer, key),
          S.audioCtx ? S.audioCtx.currentTime : 0, 0.03);
      }
    }
    function routeRemoteAudio(peerId, stream) {
      // Per-participant volume/mute/solo + master, via WebAudio. The tile
      // <video> is muted so audio plays once, through the mixer.
      try {
        S.audioCtx = S.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        if (S.audioCtx.state === 'suspended') S.audioCtx.resume().catch(() => {});
        const prev = S.remoteAudio.get(peerId);
        if (prev && prev.streamId === stream.id) { applyRemoteGains(); return; }
        if (prev) { try { prev.src.disconnect(); prev.gain.disconnect(); } catch {} }
        if (!stream.getAudioTracks().length) return;
        const src = S.audioCtx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
        const gain = S.audioCtx.createGain();
        src.connect(gain); gain.connect(S.audioCtx.destination);
        S.remoteAudio.set(peerId, { src, gain, streamId: stream.id });
        applyRemoteGains(); applyOutputDevice();
      } catch (e) { console.warn('remote mixer routing', e); }
    }
    function sliderRow(label, cls, min, max, val, unit) {
      return `<label class="mx-row"><span>${label}</span>
        <input type="range" class="${cls}" min="${min}" max="${max}" value="${val}">
        <b class="${cls}-val">${val}${unit}</b></label>`;
    }
    function renderMixer() {
      const panel = $('.mixer-panel'); if (!panel || !S.mixer) return;
      panel.style.display = S.mixerOpen ? 'block' : 'none';
      if (!S.mixerOpen) return;
      const m = S.mixer;
      const remotes = [...S.peers.values()].filter(p => p.admitted && p.id !== S.selfId);
      panel.innerHTML = `
      <div class="mixer">
        <h3>🎚️ Audio mixer <span class="small">(media engine — speaker &amp; mixer control)</span></h3>
        <div class="row">
          <div><label>Church preset</label><select class="mx-preset">
            ${Object.entries(SoundRoomMixer.PRESETS).map(([k, v]) =>
              `<option value="${k}" ${m.preset === k ? 'selected' : ''}>${v.label}</option>`).join('')}
            <option value="custom" ${m.preset === 'custom' ? 'selected' : ''}>🎛️ Custom</option></select></div>
          <div>${sliderRow('🔊 Master volume', 'mx-master', 0, 150, m.master, '%')}</div>
        </div>
        <div class="row">
          <div><label>🎙️ Input — microphone / USB mixer or interface</label>
            <select class="mx-input"><option value="">Default microphone / USB mixer</option></select></div>
          <div><label>🔊 Output — speaker / monitor</label>
            <select class="mx-output"><option value="">Default speaker</option></select></div>
        </div>
        <p class="small mx-sink-note"></p>
        <button class="secondary mx-test-speaker" type="button">🔔 Test speaker</button>
        <p class="small">🎛️ <b>Physical mixer?</b> Plug the USB mixer/interface into this device, allow
        microphone permission, then choose it as the Input above (it may show its brand name).
        Its own channel faders/EQ still work before the USB feed; this board then shapes the sound
        sent to branches, listen-only people, and the recording. ⚠️ Feedback: if the speaker is near
        the microphone, lower Master or use headphones / point speakers away from mics.</p>
        <div class="mx-strips">
          <div class="mx-strip mx-local">
            <h4>${role === 'host' ? '👑 Host channel' : '🎤 Your channel'} <span class="mx-clip" title="Clipping">●</span></h4>
            <div class="mx-meter"><div class="mx-meter-fill" data-meter="self"></div></div>
            ${sliderRow('Gain', 'mx-gain', 0, 200, m.gain, '%')}
            ${sliderRow('Bass', 'mx-bass', -15, 15, m.bass, ' dB')}
            ${sliderRow('Mid', 'mx-mid', -15, 15, m.mid, ' dB')}
            ${sliderRow('Treble', 'mx-treble', -15, 15, m.treble, ' dB')}
            ${sliderRow('Noise gate', 'mx-gate', 0, 60, m.gate, '')}
            <label class="check"><input type="checkbox" class="mx-comp" ${m.compressor ? 'checked' : ''}> Compressor (evens loud/soft)</label>
            ${sliderRow('Comp. threshold', 'mx-compth', -48, 0, m.compThreshold, ' dB')}
            <label class="check"><input type="checkbox" class="mx-ec" ${m.echoCancellation ? 'checked' : ''}> Echo cancellation</label>
            <label class="check"><input type="checkbox" class="mx-ns" ${m.noiseSuppression ? 'checked' : ''}> Noise suppression</label>
            <label class="check"><input type="checkbox" class="mx-agc" ${m.autoGainControl ? 'checked' : ''}> Auto gain (browser)</label>
            <p class="small">Red ● = clipping: lower Gain or the physical mixer fader. Limiter protects the stream.</p>
          </div>
          ${remotes.map(p => {
            const key = chanKey(p); const ch = m.channels[key] || { volume: 100, muted: false, solo: false };
            return `<div class="mx-strip" data-key="${esc(key)}">
              <h4>${esc(p.name)}${p.branch ? ' • ' + esc(p.branch) : ''}${p.role === 'host' ? ' 👑' : ''}</h4>
              <div class="mx-meter"><div class="mx-meter-fill" data-meter="${esc(p.id)}"></div></div>
              <label class="mx-row"><span>Volume</span>
                <input type="range" class="mx-chan-vol" min="0" max="150" value="${ch.volume}">
                <b class="mx-chan-vol-val">${ch.volume}%</b></label>
              <div class="mx-btns">
                <button class="secondary mx-chan-mute ${ch.muted ? 'on' : ''}" type="button">${ch.muted ? '🔇 Muted' : 'Mute'}</button>
                <button class="secondary mx-chan-solo ${ch.solo ? 'on' : ''}" type="button">${ch.solo ? '⭐ Solo on' : 'Solo'}</button>
              </div></div>`;
          }).join('') || '<p class="small">Branch channels appear here when people join — each gets volume, mute, solo and a level meter.</p>'}
        </div>
      </div>`;
      renderMixerDevices(); applyOutputDevice();
      const bind = (cls, fn) => { const e = $('.' + cls); if (e) e.oninput = ev => fn(ev.target); };
      const num = (cls, field, unit) => bind(cls, t => {
        S.mixer[field] = Number(t.value); S.mixer.preset = 'custom';
        const v = $('.' + cls + '-val'); if (v) v.textContent = t.value + unit;
        const ps = $('.mx-preset'); if (ps) ps.value = 'custom';
        saveMixer();
      });
      num('mx-master', 'master', '%'); num('mx-gain', 'gain', '%');
      num('mx-bass', 'bass', ' dB'); num('mx-mid', 'mid', ' dB'); num('mx-treble', 'treble', ' dB');
      num('mx-gate', 'gate', ''); num('mx-compth', 'compThreshold', ' dB');
      $('.mx-preset').onchange = e => {
        if (e.target.value !== 'custom') {
          S.mixer = SoundRoomMixer.applyPreset(S.mixer, e.target.value);
          saveMixer(); renderMixer(); reacquireForProcessing();
          banner('🎚️ Preset applied: ' + SoundRoomMixer.PRESETS[e.target.value].label, 4000);
        }
      };
      const check = (cls, field, reacq) => { const e = $('.' + cls);
        if (e) e.onchange = ev => { S.mixer[field] = ev.target.checked; S.mixer.preset = 'custom';
          saveMixer(); if (reacq) reacquireForProcessing(); }; };
      check('mx-comp', 'compressor', false);
      check('mx-ec', 'echoCancellation', true);
      check('mx-ns', 'noiseSuppression', true);
      check('mx-agc', 'autoGainControl', true);
      $('.mx-input').onchange = async e => {
        S.mixer.inputId = e.target.value; saveMixer();
        const dev = $('.dev-mic'); if (dev) dev.value = e.target.value;
        banner('🎙️ Input selected. Reconnecting microphone / USB mixer…', 4000);
        await reacquireForProcessing(true);
      };
      $('.mx-output').onchange = e => { S.mixer.outputId = e.target.value; saveMixer(); applyOutputDevice(); };
      $('.mx-test-speaker').onclick = async () => {
        try {
          S.audioCtx = S.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
          await S.audioCtx.resume(); await applyOutputDevice();
          const osc = S.audioCtx.createOscillator(), g = S.audioCtx.createGain();
          osc.frequency.value = 660;
          g.gain.setValueAtTime(0.0001, S.audioCtx.currentTime);
          g.gain.exponentialRampToValueAtTime(0.25 * (S.mixer.master / 100), S.audioCtx.currentTime + 0.05);
          g.gain.exponentialRampToValueAtTime(0.0001, S.audioCtx.currentTime + 1);
          osc.connect(g); g.connect(S.audioCtx.destination);
          osc.start(); osc.stop(S.audioCtx.currentTime + 1.05);
          banner('🔔 Speaker test playing — you should hear a beep from the selected speaker.', 4000);
        } catch (err) { banner('⚠️ Speaker test failed: ' + err.message, 5000); }
      };
      panel.querySelectorAll('.mx-strip[data-key]').forEach(strip => {
        const key = strip.dataset.key;
        const ch = () => (S.mixer.channels[key] = S.mixer.channels[key] || { volume: 100, muted: false, solo: false });
        const vol = strip.querySelector('.mx-chan-vol');
        vol.oninput = () => { ch().volume = Number(vol.value);
          strip.querySelector('.mx-chan-vol-val').textContent = vol.value + '%'; saveMixer(); };
        strip.querySelector('.mx-chan-mute').onclick = () => { ch().muted = !ch().muted; saveMixer(); renderMixer(); };
        strip.querySelector('.mx-chan-solo').onclick = () => { ch().solo = !ch().solo; saveMixer(); renderMixer(); };
      });
    }
    async function reacquireForProcessing(force) {
      // Echo/noise/auto-gain and input device live in getUserMedia constraints,
      // so changing them re-acquires the mic. Processed-track identity is kept.
      if (!S.mediaTried && !force) return;
      if (opts.acquireMedia) return; // host: app.js listens for sr-mixer-change
      const oldRaw = S.rawStream;
      await acquire(); S.mediaTried = true;
      if (oldRaw && oldRaw !== S.rawStream) oldRaw.getTracks().forEach(t => t.stop());
      replaceTracks(); applyTracks(); levelMeter();
      if (S.localStream) watchLevel(S.selfId, S.localStream);
    }

    /* ---------- tiles / stage ---------- */
    function initials(name) {
      const letters = (name || '').split(/\s+/).map(w => (w.match(/[\p{L}\p{N}]/u) || [''])[0]).filter(Boolean);
      return letters.slice(0, 2).join('').toUpperCase() || '?';
    }
    function tileFor(p) {
      let tile = S.tiles.get(p.id);
      if (!tile) {
        tile = document.createElement('div');
        tile.className = 'tile'; tile.dataset.peer = p.id;
        tile.innerHTML = `<video autoplay playsinline ${p.id === S.selfId ? 'muted' : ''}></video>
          <div class="avatar"><div class="ini"></div></div>
          <span class="quality"></span><div class="icons"></div>
          <div class="diag">${p.id === S.selfId ? '🎤 your audio' : '🔇 no audio track yet'}</div>
          <div class="level-track"><div class="level-fill"></div></div>
          <div class="label"></div>`;
        tile.onclick = () => { S.pinnedId = S.pinnedId === p.id ? null : p.id; S.layout = 'spotlight'; renderTiles(); };
        S.tiles.set(p.id, tile);
      }
      const isSelf = p.id === S.selfId;
      const showVideo = p.camera || p.screen;
      tile.querySelector('.avatar').style.display = showVideo ? 'none' : 'flex';
      tile.querySelector('.ini').textContent = initials(p.name);
      tile.querySelector('.label').textContent =
        `${p.name}${p.branch ? ' • ' + p.branch : ''}${isSelf ? ' (you)' : ''}${p.role === 'host' ? ' 👑' : ''}`;
      tile.querySelector('.icons').innerHTML =
        `<span>${p.mic ? '🎤' : '🔇'}</span>${p.hand ? '<span>✋</span>' : ''}${p.screen ? '<span>🖥</span>' : ''}`;
      if (isSelf) {
        const v = tile.querySelector('video');
        const stream = S.screenStream || S.localStream;
        if (stream && v.srcObject !== stream) v.srcObject = stream;
      }
      return tile;
    }
    function attachRemote(peerId) {
      const entry = S.pcs.get(peerId); const tile = S.tiles.get(peerId);
      if (entry && tile) {
        const v = tile.querySelector('video');
        v.muted = true; v.volume = 1; // audio plays through the mixer gain node
        if (v.srcObject !== entry.stream) v.srcObject = entry.stream;
        const diag = tile.querySelector('.diag');
        if (diag) diag.textContent = entry.remoteAudio ? '🔊 audio track received' : '🔇 no audio track yet';
        v.play().catch(() => {
          // Autoplay-with-sound can be blocked until a tap; surface it honestly.
          banner('🔇 Sound is blocked by the browser. <button class="secondary enable-sound" type="button">Tap to enable sound</button>');
          const b = $('.enable-sound');
          if (b) b.onclick = () => {
            for (const t of S.tiles.values()) { const rv = t.querySelector('video'); rv.play().catch(() => {}); }
            if (S.audioCtx) S.audioCtx.resume().catch(() => {});
            banner('🔊 Sound enabled.', 3000);
          };
        });
      }
    }
    function renderTiles() {
      if (!S.joined) return;
      const stage = $('.stage');
      const admitted = [...S.peers.values()].filter(p => p.admitted);
      if (!admitted.some(p => p.id === S.selfId)) {
        admitted.unshift({ id: S.selfId, name: S.name || 'You', branch: S.branch, role,
          mic: effMic(), camera: effCam(), hand: S.hand, screen: !!S.screenStream, admitted: true });
      }
      // host first, then screen-sharers, then join order
      admitted.sort((a, b) => (b.role === 'host') - (a.role === 'host') || (b.screen ? 1 : 0) - (a.screen ? 1 : 0));
      const mainId = S.pinnedId || S.spotlightId
        || (admitted.find(p => p.screen) || {}).id
        || S.activeSpeaker
        || (admitted.find(p => p.role === 'host') || admitted[0] || {}).id;
      stage.className = 'stage ' + (S.layout === 'spotlight' && admitted.length > 1
        ? 'spotlight' : 'count-' + Math.min(admitted.length, 3));
      stage.innerHTML = '';
      if (S.layout === 'spotlight' && admitted.length > 1) {
        const main = admitted.find(p => p.id === mainId) || admitted[0];
        const mainTile = tileFor(main); mainTile.classList.add('main');
        stage.appendChild(mainTile);
        const strip = document.createElement('div'); strip.className = 'strip';
        admitted.filter(p => p.id !== main.id).forEach(p => {
          const t = tileFor(p); t.classList.remove('main'); strip.appendChild(t);
        });
        stage.appendChild(strip);
      } else {
        admitted.forEach(p => { const t = tileFor(p); t.classList.remove('main'); stage.appendChild(t); });
      }
      admitted.forEach(p => { if (p.id !== S.selfId) attachRemote(p.id); });
      for (const id of [...S.tiles.keys()]) if (!admitted.some(p => p.id === id)) S.tiles.delete(id);
    }

    /* ---------- people / chat / reactions ---------- */
    function renderPeople() {
      if (!S.joined) return;
      const list = [...S.peers.values()].sort((a, b) => (b.role === 'host') - (a.role === 'host'));
      $('.people').innerHTML = list.map(p => `
        <div class="person"><div class="who"><b>${esc(p.name)}</b>${p.id === S.selfId ? ' (you)' : ''}
          ${p.role === 'host' ? ' 👑 Host' : ''}<br><span class="small">${esc(p.branch || '')}
          ${p.admitted ? '' : '⏳ waiting'} ${p.mic ? '🎤' : '🔇'} ${p.camera ? '📷' : ''} ${p.hand ? '✋' : ''}</span></div>
        ${role === 'host' && p.id !== S.selfId ? `
          ${p.admitted ? `
            <button class="secondary" data-ctl="mute" data-id="${esc(p.id)}">Mute</button>
            <button class="secondary" data-ctl="ask-unmute" data-id="${esc(p.id)}">Ask unmute</button>
            <button class="secondary" data-ctl="camera-off" data-id="${esc(p.id)}">Camera off</button>
            <button class="secondary" data-ctl="spotlight" data-id="${esc(p.id)}">Spotlight</button>
            <button class="danger" data-ctl="remove" data-id="${esc(p.id)}">Remove</button>`
          : `<button data-ctl="admit" data-id="${esc(p.id)}">Admit</button>
             <button class="danger" data-ctl="remove" data-id="${esc(p.id)}">Decline</button>`}` : ''}
        </div>`).join('') || '<p class="small">No one yet.</p>';
      el.querySelectorAll('[data-ctl]').forEach(b => b.onclick = () => {
        send({ type: 'host-control', action: b.dataset.ctl, target: b.dataset.id });
        if (b.dataset.ctl === 'spotlight') { S.layout = 'spotlight'; renderTiles(); }
      });
    }
    function addChat(m) {
      if (m.msgId) { if (S.chatIds.has(m.msgId)) return; S.chatIds.add(m.msgId); }
      const log = $('.chat-log');
      const div = document.createElement('div');
      div.className = 'chat-msg';
      div.innerHTML = `<b>${esc(m.name)}${m.branch ? ' • ' + esc(m.branch) : ''}</b><br>${esc(m.text)}`;
      log.appendChild(div); log.scrollTop = log.scrollHeight;
      if (!S.chatOpen && m.from !== S.selfId) banner(`💬 ${esc(m.name)}: ${esc(m.text.slice(0, 80))}`, 4000);
    }
    function floatReaction(emoji, name) {
      const box = $('.reactions');
      const s = document.createElement('span');
      s.className = 'reaction-float'; s.textContent = emoji; s.title = name || '';
      s.style.left = (10 + Math.random() * 80) + '%';
      box.appendChild(s); setTimeout(() => s.remove(), 3200);
    }

    /* ---------- toolbar ---------- */
    $('.b-mic').onclick = async () => {
      if (!publishAllowed()) return banner('📺 Broadcast mode — only the host can speak. Raise your hand or use chat.', 5000);
      if (!hasMic()) { S.wantMic = true; await testMedia(); replaceTracks(); applyTracks();
        banner(hasMic() ? '🎤 Microphone connected — you can speak now.' : '🚫 Still no microphone. Allow mic permission in the browser address bar, check the device, then tap again. You can use 🔔 Test sound meanwhile.', 7000); return; }
      S.wantMic = !S.wantMic; applyTracks();
    };
    $('.b-cam').onclick = async () => {
      if (!publishAllowed()) return banner('📺 Broadcast mode — only the host is on camera.', 5000);
      if (!hasCam()) { S.wantCam = true; await testMedia(); replaceTracks(); applyTracks();
        banner(hasCam() ? '📷 Camera connected.' : '🚫 Still no camera. Allow camera permission in the browser address bar, then tap again.', 7000); return; }
      S.wantCam = !S.wantCam; applyTracks();
    };
    $('.b-hand').onclick = () => { S.hand = !S.hand; syncButtons(); sendState(); renderTiles(); renderPeople(); };
    $('.b-react').onclick = () => { send({ type: 'reaction', emoji: '🙏' }); floatReaction('🙏', S.name); };
    $('.b-tone').onclick = async () => {
      if (!publishAllowed()) return banner('📺 Broadcast mode — only the host can send sound.', 5000);
      try {
        S.audioCtx = S.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        await S.audioCtx.resume();
        const dest = S.audioCtx.createMediaStreamDestination();
        if (hasMic() && S.wantMic) S.audioCtx.createMediaStreamSource(new MediaStream(S.localStream.getAudioTracks())).connect(dest);
        const osc = S.audioCtx.createOscillator(), g = S.audioCtx.createGain();
        const localG = S.audioCtx.createGain(); localG.gain.value = 0.12;
        osc.frequency.value = 880; g.gain.setValueAtTime(0.0001, S.audioCtx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.35, S.audioCtx.currentTime + 0.05);
        g.gain.exponentialRampToValueAtTime(0.0001, S.audioCtx.currentTime + 1.4);
        osc.connect(g); g.connect(dest); g.connect(localG); localG.connect(S.audioCtx.destination);
        const toneTrack = dest.stream.getAudioTracks()[0];
        toneTrack.enabled = true;
        // Publish to every peer: replace existing audio sender, else addTrack
        // (addTrack triggers negotiationneeded -> offer to that peer).
        let published = 0;
        for (const { pc } of S.pcs.values()) {
          const sender = pc.getSenders().find(x => x.track && x.track.kind === 'audio')
            || pc.getSenders().find(x => x.track === null);
          if (sender) await sender.replaceTrack(toneTrack); else pc.addTrack(toneTrack, dest.stream);
          published++;
        }
        // Local confirmation: hear it, flash own tile, analyse the tone stream
        // (watchLevel now replaces the mic analyser instead of ignoring tone).
        watchLevel(S.selfId, dest.stream);
        const selfTile = S.tiles.get(S.selfId);
        if (selfTile) {
          selfTile.classList.add('speaking');
          const bar = selfTile.querySelector('.level-fill'); if (bar) bar.style.width = '80%';
          const diag = selfTile.querySelector('.diag');
          if (diag) diag.textContent = '🔔 test sound playing…';
        }
        osc.start(); osc.stop(S.audioCtx.currentTime + 1.45);
        banner(published
          ? `🔔 Test sound playing here and sent to ${published} participant${published === 1 ? '' : 's'} — they should hear a beep and see your tile light up.`
          : '🔔 Test sound playing here — no other participant is connected yet, so nobody else can hear it. Join from a second device/branch and try again.', 6000);
        setTimeout(() => {
          if (selfTile) {
            selfTile.classList.remove('speaking');
            const diag = selfTile.querySelector('.diag'); if (diag) diag.textContent = '🎤 your audio';
          }
          // Restore mic track (or remove tone sender if no mic) on every peer.
          for (const { pc } of S.pcs.values()) {
            const sender = pc.getSenders().find(x => x.track === toneTrack);
            if (!sender) continue;
            const micTrack = hasMic() ? S.localStream.getAudioTracks()[0] : null;
            if (micTrack) sender.replaceTrack(micTrack).catch(() => {});
            else { try { pc.removeTrack(sender); } catch { sender.replaceTrack(null).catch(() => {}); } }
          }
          if (S.localStream) watchLevel(S.selfId, S.localStream);
          try { toneTrack.stop(); } catch {}
        }, 1600);
      } catch (e) { banner('⚠️ Test sound failed: ' + e.message, 5000); }
    };
    $('.b-mixer').onclick = async () => {
      S.mixerOpen = !S.mixerOpen;
      $('.b-mixer').classList.toggle('on', S.mixerOpen);
      renderMixer();
      if (S.mixerOpen) { await listDevices(); renderMixer(); }
    };
    $('.b-people').onclick = () => {
      S.peopleOpen = !S.peopleOpen; S.chatOpen = false;
      $('.sidebar').style.display = S.peopleOpen ? 'block' : 'none';
      $('.people-box').style.display = 'block'; $('.chat-box').style.display = 'none';
      renderPeople();
    };
    $('.b-chat').onclick = () => {
      S.chatOpen = !S.chatOpen; S.peopleOpen = false;
      $('.sidebar').style.display = S.chatOpen ? 'block' : 'none';
      $('.people-box').style.display = 'none'; $('.chat-box').style.display = 'block';
    };
    const sendChat = () => {
      const input = $('.chat-input'); const text = input.value.trim();
      if (!text) return; input.value = '';
      const msgId = S.selfId + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      send({ type: 'chat', text, msgId });
      addChat({ msgId, from: S.selfId, name: S.name || 'You', branch: S.branch, text });
    };
    $('.chat-send').onclick = sendChat;
    $('.chat-input').addEventListener('keydown', e => { if (e.key === 'Enter') sendChat(); });
    $('.b-layout').onclick = () => {
      S.layout = S.layout === 'gallery' ? 'spotlight' : 'gallery';
      $('.b-layout').textContent = S.layout === 'gallery' ? '⭐ Spotlight' : '▦ Gallery';
      renderTiles();
    };
    $('.b-full').onclick = () => {
      const wrap = $('.stage-wrap');
      if (document.fullscreenElement) document.exitFullscreen();
      else if (wrap.requestFullscreen) wrap.requestFullscreen().catch(() => {});
    };
    $('.b-pip').onclick = async () => {
      const v = $('.stage .tile.main video') || $('.stage .tile video');
      try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else if (v && v.requestPictureInPicture) await v.requestPictureInPicture();
        else banner('Picture-in-picture is not supported in this browser.', 4000);
      } catch { banner('Picture-in-picture could not start.', 4000); }
    };
    $('.b-share').onclick = async () => {
      if (S.screenStream) return stopShare();
      if (!publishAllowed()) return banner('📺 Broadcast mode — only the host can share a screen.', 5000);
      try {
        S.screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      } catch { return banner('Screen share was cancelled or is not supported on this device.', 4000); }
      S.screenStream.getVideoTracks()[0].onended = stopShare;
      replaceTracks(); syncButtons(); sendState(); renderTiles();
      banner('🖥 You are sharing your screen.', 4000);
    };
    function stopShare() {
      if (S.screenStream) S.screenStream.getTracks().forEach(t => t.stop());
      S.screenStream = null; replaceTracks(); applyTracks();
    }
    if (role === 'host') {
      $('.h-mode').onchange = e => send({ type: 'host-control', action: 'set-mode', mode: e.target.value });
      $('.h-lock').onclick = () => send({ type: 'host-control', action: 'set-locked', locked: !S.room.locked });
      $('.h-record').onclick = () => S.composite ? stopComposite() : startComposite();
    }

    /* ---------- host composite recording (this device) ---------- */
    function startComposite() {
      const canvas = document.createElement('canvas'); canvas.width = 1280; canvas.height = 720;
      const g = canvas.getContext('2d');
      S.audioCtx = S.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const mix = S.audioCtx.createMediaStreamDestination();
      const sources = [];
      const addAudio = stream => {
        if (stream && stream.getAudioTracks().length) {
          const src = S.audioCtx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
          src.connect(mix); sources.push(src);
        }
      };
      addAudio(S.localStream);
      for (const { stream } of S.pcs.values()) addAudio(stream);
      const out = new MediaStream([...canvas.captureStream(15).getVideoTracks(), ...mix.stream.getAudioTracks()]);
      const mime = ['video/webm;codecs=vp8,opus', 'video/webm', ''].find(m => !m || MediaRecorder.isTypeSupported(m));
      const rec = new MediaRecorder(out, mime ? { mimeType: mime } : undefined);
      const chunks = [];
      rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        const blob = new Blob(chunks, { type: rec.mimeType || 'video/webm' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = ((S.room.title || 'soundroom-meeting').replace(/[^\w -]/g, '') || 'soundroom-meeting') + '.webm';
        a.click();
        banner('✅ Meeting video downloaded (WebM). The server MP3 recording is still in Host controls → Recording.', 8000);
      };
      const draw = () => {
        if (!S.composite) return;
        g.fillStyle = '#10131a'; g.fillRect(0, 0, 1280, 720);
        const tiles = [...el.querySelectorAll('.stage .tile')].slice(0, 9);
        const cols = Math.ceil(Math.sqrt(tiles.length || 1));
        const rows = Math.ceil((tiles.length || 1) / cols);
        tiles.forEach((tile, i) => {
          const v = tile.querySelector('video');
          const x = (i % cols) * (1280 / cols), y = Math.floor(i / cols) * (720 / rows);
          const w = 1280 / cols, h = 720 / rows;
          if (v && v.readyState >= 2 && v.videoWidth) {
            const scale = Math.max(w / v.videoWidth, h / v.videoHeight);
            const dw = v.videoWidth * scale, dh = v.videoHeight * scale;
            g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
            g.drawImage(v, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh); g.restore();
          } else {
            g.fillStyle = '#24304a'; g.fillRect(x + 4, y + 4, w - 8, h - 8);
          }
          g.fillStyle = 'rgba(0,0,0,.65)'; g.fillRect(x + 8, y + h - 42, Math.min(w - 16, 420), 32);
          g.fillStyle = '#fff'; g.font = '20px system-ui';
          g.fillText(tile.querySelector('.label').textContent.slice(0, 42), x + 16, y + h - 20);
        });
        S.composite.raf = requestAnimationFrame(draw);
      };
      S.composite = { rec, sources, raf: 0 };
      rec.start(1000); draw();
      $('.h-record').textContent = '⏹ Stop & download meeting video';
      banner('⏺ Recording the meeting video on this device (what you see + hear). Keep this tab open.', 6000);
    }
    function stopComposite() {
      if (!S.composite) return;
      const { rec, sources, raf } = S.composite;
      S.composite = null; cancelAnimationFrame(raf);
      sources.forEach(s => { try { s.disconnect(); } catch {} });
      if (rec.state !== 'inactive') rec.stop();
      $('.h-record').textContent = '⏺ Record meeting video (this device)';
    }

    /* ---------- join / leave ---------- */
    async function joinMeeting() {
      if (S.joined) return;
      S.name = $('.f-name').value.trim() || S.name || (role === 'host' ? 'Host' : 'Guest');
      S.branch = $('.f-branch').value.trim() || S.branch;
      if (!S.localStream) await testMedia();
      S.joined = true; S.leaving = false; S.admitted = true;
      $('.lobby').style.display = 'none';
      $('.meeting').style.display = 'block';
      if (S.localStream) watchLevel(S.selfId, S.localStream);
      connect(); renderHeader(); renderTiles(); syncButtons(); renderMixer(); listDevices();
      if (!publishAllowed()) banner('📺 Broadcast mode: watch and listen. Raise your hand or chat to respond.', 6000);
    }
    $('.join-btn').onclick = joinMeeting;
    function leave() {
      S.leaving = true; S.joined = false;
      stopComposite(); stopShare();
      send({ type: 'leave' });
      closeAllPcs();
      try { S.ws && S.ws.close(); } catch {}
      if (!opts.acquireMedia && S.localStream) S.localStream.getTracks().forEach(t => t.stop());
      S.localStream = null;
      $('.meeting').style.display = 'none';
      $('.lobby').style.display = 'block';
      msg('You left the meeting. Join again anytime.');
    }
    $('.b-leave').onclick = leave;
    window.addEventListener('beforeunload', () => { if (S.joined) send({ type: 'leave' }); });
    syncButtons();
    return { leave, state: S, join: joinMeeting, isJoined: () => S.joined };
  }

  window.SoundRoomMeeting = { mount };
})();
