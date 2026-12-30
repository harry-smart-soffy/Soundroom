'use strict';
/* SoundRoom audio mixer / media-engine settings.
   Shared by the meeting layer (participant + host) and the host broadcast
   chain in app.js, so one set of channel-strip settings drives what the
   host sends to the meeting, the listen-only HLS stream, and the server
   recording. Physical USB mixers/interfaces appear as ordinary input
   devices; their own faders still act before the USB feed reaches here. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.SoundRoomMixer = api;
})(typeof window !== 'undefined' ? window : null, function () {
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));

  // Church presets: gain %, 3-band EQ dB, compressor, noise-gate threshold
  // (0..100, 0 = gate off), and browser processing toggles.
  const PRESETS = {
    preaching: { label: '🎤 Preaching', gain: 110, bass: -2, mid: 3, treble: 2,
      compressor: true, compThreshold: -18, gate: 8,
      echoCancellation: true, noiseSuppression: true, autoGainControl: false },
    worship: { label: '🎶 Worship / Choir', gain: 90, bass: 3, mid: 0, treble: 2,
      compressor: true, compThreshold: -14, gate: 0,
      echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    prayer: { label: '🙏 Prayer', gain: 120, bass: 1, mid: 2, treble: 0,
      compressor: true, compThreshold: -24, gate: 5,
      echoCancellation: true, noiseSuppression: true, autoGainControl: false },
    podcast: { label: '🎧 Podcast / Audio-only', gain: 100, bass: 0, mid: 2, treble: 3,
      compressor: true, compThreshold: -16, gate: 10,
      echoCancellation: true, noiseSuppression: true, autoGainControl: false },
    branch: { label: '🏛️ Branch Meeting', gain: 100, bass: 0, mid: 1, treble: 1,
      compressor: true, compThreshold: -18, gate: 6,
      echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  };

  function defaults() {
    return { preset: 'preaching', master: 100, programmeMaster: 100, inputId: '', outputId: '',
      channels: {}, sources: [], ...PRESETS.preaching };
  }
  function sanitize(s) {
    const d = defaults(); const o = { ...d, ...(s || {}) };
    o.master = clamp(o.master, 0, 150);
    o.programmeMaster = clamp(o.programmeMaster == null ? 100 : o.programmeMaster, 0, 150);
    o.sources = sanitizeSources(o.sources);
    o.gain = clamp(o.gain, 0, 200);
    o.bass = clamp(o.bass, -15, 15); o.mid = clamp(o.mid, -15, 15); o.treble = clamp(o.treble, -15, 15);
    o.compThreshold = clamp(o.compThreshold, -48, 0);
    o.gate = clamp(o.gate, 0, 60);
    o.compressor = o.compressor !== false;
    o.echoCancellation = o.echoCancellation !== false;
    o.noiseSuppression = o.noiseSuppression !== false;
    o.autoGainControl = !!o.autoGainControl;
    if (!o.channels || typeof o.channels !== 'object') o.channels = {};
    for (const k of Object.keys(o.channels)) {
      const c = o.channels[k] || {};
      o.channels[k] = { volume: clamp(c.volume == null ? 100 : c.volume, 0, 150),
        muted: !!c.muted, solo: !!c.solo };
    }
    return o;
  }
  function applyPreset(state, name) {
    const p = PRESETS[name];
    if (!p) return sanitize(state);
    return sanitize({ ...state, ...p, preset: name });
  }

  /* ---- many simultaneous local sound sources ---- */
  const SOURCE_TYPES = ['device', 'file', 'tone'];
  let srcSeq = 0;
  function sanitizeSource(c) {
    c = c || {};
    const type = SOURCE_TYPES.includes(c.type) ? c.type : 'device';
    return {
      id: String(c.id || ('src' + (++srcSeq) + Date.now().toString(36))).slice(0, 40),
      type,
      label: String(c.label || '').slice(0, 60),
      deviceId: String(c.deviceId || '').slice(0, 200),
      fileName: String(c.fileName || '').slice(0, 120),
      // 'mic' = echo/noise processing on; 'mixer' = clean feed (USB mixer,
      // line-in, music) with browser processing off so it is not mangled.
      processing: c.processing === 'mic' ? 'mic' : 'mixer',
      gain: clamp(c.gain == null ? 100 : c.gain, 0, 200),
      bass: clamp(c.bass, -15, 15), mid: clamp(c.mid, -15, 15), treble: clamp(c.treble, -15, 15),
      muted: !!c.muted, solo: !!c.solo, loop: c.loop !== false,
      freq: clamp(c.freq || 440, 50, 4000),
    };
  }
  function sanitizeSources(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set(); const out = [];
    for (const c of list.slice(0, 12)) {
      const s2 = sanitizeSource(c);
      if (seen.has(s2.id)) s2.id = s2.id + '-' + (++srcSeq);
      seen.add(s2.id); out.push(s2);
    }
    return out;
  }
  // Effective gain (0..2) for one added source. Solo anywhere (source or
  // primary channel) isolates soloed channels so Harry can test one by one.
  function sourceGain(sources, id, primarySolo) {
    const list = sanitizeSources(sources);
    const src = list.find(x => x.id === id);
    if (!src || src.muted) return 0;
    const anySolo = !!primarySolo || list.some(x => x.solo);
    if (anySolo && !src.solo) return 0;
    return src.gain / 100;
  }
  function primaryGain(sources, primarySolo, primaryMuted) {
    if (primaryMuted) return 0;
    const list = sanitizeSources(sources);
    const anySolo = !!primarySolo || list.some(x => x.solo);
    return anySolo && !primarySolo ? 0 : 1;
  }
  // Same physical device picked twice (or same as the main input) can echo /
  // phase. Warn, never block: some interfaces legitimately appear twice.
  function duplicateDevices(sources, primaryInputId) {
    const list = sanitizeSources(sources).filter(x => x.type === 'device' && x.deviceId);
    const dup = new Set();
    const seen = new Map();
    if (primaryInputId) seen.set(primaryInputId, 'main input');
    for (const x of list) {
      if (seen.has(x.deviceId)) { dup.add(x.id); }
      else seen.set(x.deviceId, x.id);
    }
    return [...dup];
  }
  function nextSourceLabel(sources, type) {
    const base = type === 'file' ? 'Music' : type === 'tone' ? 'Test tone' : 'Source';
    const labels = new Set(sanitizeSources(sources).map(x => x.label));
    for (let n = 1; n < 99; n++) {
      const label = base + ' ' + n;
      if (!labels.has(label)) return label;
    }
    return base;
  }

  // Effective gain (0..~2.25) for one remote channel strip.
  function channelGain(state, peerId) {
    const s = sanitize(state);
    const ch = s.channels[peerId] || { volume: 100, muted: false, solo: false };
    const anySolo = Object.values(s.channels).some(c => c.solo);
    if (ch.muted || (anySolo && !ch.solo)) return 0;
    return (s.master / 100) * (ch.volume / 100);
  }
  const key = roomId => 'sr-mixer-' + (roomId || 'global');
  function load(roomId) {
    try { return sanitize(JSON.parse(localStorage.getItem(key(roomId)) || 'null')); }
    catch { return defaults(); }
  }
  function save(roomId, state) {
    try { localStorage.setItem(key(roomId), JSON.stringify(sanitize(state))); } catch {}
    return sanitize(state);
  }

  /* ---- multi-source mix engine (browser only) ----
     One master bus -> compressor -> limiter -> ONE published track.
     The existing primary mic chain (host app.js / participant meeting.js)
     feeds engine.primaryIn; every added source gets its own strip
     (EQ -> gain -> analyser) into the same bus. Adding/removing sources
     never changes the published track identity, so peers, the HLS
     recorder and the server recording never renegotiate or drop. */
  const engine = {
    ctx: null, bus: null, primaryIn: null, masterGain: null, comp: null, monitorGain: null,
    limiter: null, dest: null, masterAn: null,
    sources: new Map(), primarySolo: false, primaryMuted: false, publishMuted: false,
    ensure(ctx) {
      if (typeof window === 'undefined') return null;
      if (!this.ctx) {
        this.ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
        const c = this.ctx;
        this.bus = c.createGain();
        this.primaryIn = c.createGain();
        this.masterGain = c.createGain();
        this.comp = c.createDynamicsCompressor();
        this.limiter = c.createDynamicsCompressor();
        this.limiter.threshold.value = -3; this.limiter.ratio.value = 20;
        this.limiter.attack.value = 0.002;
        this.masterAn = c.createAnalyser(); this.masterAn.fftSize = 512;
        this.dest = c.createMediaStreamDestination();
        this.primaryIn.connect(this.bus);
        this.bus.connect(this.comp); this.comp.connect(this.masterGain);
        this.masterGain.connect(this.limiter); this.limiter.connect(this.dest);
        this.masterGain.connect(this.masterAn);
        // Local monitor (off by default): hear the programme mix in your
        // own speaker/headphones while testing sources. Feedback risk with
        // open speakers near mics, so it is an explicit toggle.
        this.monitorGain = c.createGain(); this.monitorGain.gain.value = 0;
        this.masterGain.connect(this.monitorGain);
        this.monitorGain.connect(c.destination);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return this;
    },
    track() { return this.dest ? this.dest.stream.getAudioTracks()[0] : null; },
    setMonitor(on) {
      if (!this.ctx) return;
      this.monitorGain.gain.setTargetAtTime(on ? 0.9 : 0, this.ctx.currentTime, 0.03);
      this.monitorOn = !!on;
    },
    applyMaster(mixer) {
      if (!this.ctx || !mixer) return;
      const t = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime((mixer.programmeMaster == null ? 100 : mixer.programmeMaster) / 100, t, 0.03);
      this.comp.threshold.setTargetAtTime(mixer.compressor ? mixer.compThreshold : 0, t, 0.03);
      this.comp.ratio.setTargetAtTime(mixer.compressor ? 3 : 1, t, 0.03);
      this.applyGains();
    },
    configs() { return [...this.sources.values()].map(s2 => ({ ...s2.cfg })); },
    applyGains() {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      const list = this.configs();
      this.primaryIn.gain.setTargetAtTime(this.publishMuted ? 0 :
        primaryGain(list, this.primarySolo, this.primaryMuted), t, 0.03);
      for (const s2 of this.sources.values()) {
        s2.gainNode.gain.setTargetAtTime(this.publishMuted ? 0 : sourceGain(list, s2.cfg.id, this.primarySolo), t, 0.03);
        s2.bass.gain.setTargetAtTime(s2.cfg.bass, t, 0.03);
        s2.mid.gain.setTargetAtTime(s2.cfg.mid, t, 0.03);
        s2.treble.gain.setTargetAtTime(s2.cfg.treble, t, 0.03);
      }
    },
    setPrimary(opts) {
      if (opts.solo != null) this.primarySolo = !!opts.solo;
      if (opts.muted != null) this.primaryMuted = !!opts.muted;
      this.applyGains();
    },
    _strip(cfg) {
      const c = this.ctx;
      const bass = c.createBiquadFilter(); bass.type = 'lowshelf'; bass.frequency.value = 200;
      const mid = c.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 1000; mid.Q.value = 0.8;
      const treble = c.createBiquadFilter(); treble.type = 'highshelf'; treble.frequency.value = 4000;
      const gainNode = c.createGain();
      const an = c.createAnalyser(); an.fftSize = 512;
      bass.connect(mid); mid.connect(treble); treble.connect(gainNode);
      gainNode.connect(this.bus); gainNode.connect(an);
      return { cfg, bass, mid, treble, gainNode, an, input: null, stream: null,
        el: null, osc: null, url: null, status: 'connecting', error: '' };
    },
    async addSource(rawCfg, file) {
      this.ensure();
      const cfg = sanitizeSource(rawCfg);
      if (this.sources.has(cfg.id)) this.removeSource(cfg.id);
      const s2 = this._strip(cfg);
      this.sources.set(cfg.id, s2);
      try {
        if (cfg.type === 'device') {
          const mic = cfg.processing === 'mic';
          s2.stream = await navigator.mediaDevices.getUserMedia({ audio: {
            echoCancellation: mic, noiseSuppression: mic, autoGainControl: false,
            channelCount: { ideal: 2 },
            ...(cfg.deviceId ? { deviceId: { exact: cfg.deviceId } } : {}) } });
          s2.input = this.ctx.createMediaStreamSource(s2.stream);
          s2.input.connect(s2.bass);
          const track = s2.stream.getAudioTracks()[0];
          if (track && track.label && !cfg.label) cfg.label = track.label.slice(0, 60);
          s2.status = 'live';
        } else if (cfg.type === 'file') {
          if (!file) throw new Error('Choose an audio file first');
          cfg.fileName = file.name || cfg.fileName;
          if (!cfg.label) cfg.label = cfg.fileName.replace(/\.[^.]+$/, '').slice(0, 60);
          s2.url = URL.createObjectURL(file);
          s2.el = new Audio(s2.url);
          s2.el.loop = cfg.loop; s2.el.preload = 'auto';
          s2.input = this.ctx.createMediaElementSource(s2.el);
          s2.input.connect(s2.bass);
          s2.status = 'ready';
        } else { // tone
          s2.osc = this.ctx.createOscillator();
          s2.osc.type = 'sine'; s2.osc.frequency.value = cfg.freq;
          const tg = this.ctx.createGain(); tg.gain.value = 0.15;
          s2.osc.connect(tg); tg.connect(s2.bass);
          s2.toneGain = tg; s2.status = 'ready';
        }
      } catch (e) {
        s2.status = 'error'; s2.error = e.message || String(e);
      }
      this.applyGains();
      return s2;
    },
    updateSource(id, patch) {
      const s2 = this.sources.get(id); if (!s2) return null;
      s2.cfg = sanitizeSource({ ...s2.cfg, ...patch, id });
      if (s2.el) s2.el.loop = s2.cfg.loop;
      if (s2.osc) s2.osc.frequency.setTargetAtTime(s2.cfg.freq, this.ctx.currentTime, 0.03);
      this.applyGains();
      return s2;
    },
    async playSource(id) {
      const s2 = this.sources.get(id); if (!s2) return;
      this.ensure();
      if (s2.el) { await s2.el.play(); s2.status = 'playing'; }
      else if (s2.osc && s2.status !== 'playing') {
        try { s2.osc.start(); } catch {}
        s2.status = 'playing';
      }
    },
    pauseSource(id) {
      const s2 = this.sources.get(id); if (!s2) return;
      if (s2.el) { s2.el.pause(); s2.status = 'ready'; }
      else if (s2.osc && s2.status === 'playing') {
        // Oscillator cannot restart; rebuild it so Play works again.
        try { s2.osc.stop(); } catch {}
        const osc = this.ctx.createOscillator();
        osc.type = 'sine'; osc.frequency.value = s2.cfg.freq;
        osc.connect(s2.toneGain); s2.osc = osc; s2.status = 'ready';
      }
    },
    removeSource(id) {
      const s2 = this.sources.get(id); if (!s2) return;
      this.pauseSource(id);
      try { s2.input && s2.input.disconnect(); } catch {}
      try { s2.gainNode.disconnect(); } catch {}
      if (s2.stream) s2.stream.getTracks().forEach(t => t.stop());
      if (s2.url) URL.revokeObjectURL(s2.url);
      this.sources.delete(id);
      this.applyGains();
    },
    levelOf(an) {
      if (!an) return 0;
      const data = new Uint8Array(an.frequencyBinCount);
      an.getByteTimeDomainData(data);
      let peak = 0;
      for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128);
      return peak;
    },
    levels() {
      const out = {};
      for (const s2 of this.sources.values()) out[s2.cfg.id] = this.levelOf(s2.an);
      out.__master = this.levelOf(this.masterAn);
      return out;
    },
    list() {
      return [...this.sources.values()].map(s2 => ({
        ...s2.cfg, status: s2.status, error: s2.error,
        playing: s2.status === 'playing',
        currentTime: s2.el ? s2.el.currentTime : 0,
        duration: s2.el && isFinite(s2.el.duration) ? s2.el.duration : 0,
      }));
    },
  };

  return { PRESETS, defaults, sanitize, applyPreset, channelGain, load, save, clamp,
    SOURCE_TYPES, sanitizeSource, sanitizeSources, sourceGain, primaryGain,
    duplicateDevices, nextSourceLabel, engine };
});
