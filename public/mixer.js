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
    return { preset: 'preaching', master: 100, inputId: '', outputId: '',
      channels: {}, ...PRESETS.preaching };
  }
  function sanitize(s) {
    const d = defaults(); const o = { ...d, ...(s || {}) };
    o.master = clamp(o.master, 0, 150);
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
  return { PRESETS, defaults, sanitize, applyPreset, channelGain, load, save, clamp };
});
