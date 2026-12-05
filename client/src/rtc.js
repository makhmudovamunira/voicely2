// Live voice for calls: every participant's microphone goes peer to peer
// (WebRTC) to everyone else in the call, so you hear the real voice the
// moment it is spoken, like a phone call. The translation arrives on top of
// it a moment later; while it plays, the original voice is turned down.
// Signalling (offer/answer/ICE) goes through the server ('call:signal').

const DEFAULT_ICE = [{ urls: ['stun:stun.l.google.com:19302'] }];

export const canLiveVoice = typeof window !== 'undefined'
  && typeof window.RTCPeerConnection === 'function'
  && Boolean(navigator.mediaDevices?.getUserMedia);

/**
 * Who sends the offer between two participants: the one with the smaller id.
 * Both sides compute the same answer, so exactly one offer is made per pair.
 */
export function isOfferer(myId, otherId) {
  return Number(myId) < Number(otherId);
}

/**
 * How loud the original voice plays. It is quieter than the translation so the
 * translation is easy to follow, and nearly silent while the translation plays.
 */
export function originalVolume({ enabled, ducked }) {
  if (!enabled) return 0;
  return ducked ? 0.12 : 0.6;
}

/**
 * Tracks when the other side's voice was audible, so a phrase our own speech
 * recogniser produced while they were talking out of our loudspeaker can be
 * recognised as an echo of them, not something we said.
 */
export class ActivityLog {
  constructor(keepMs = 30_000) {
    this.spans = []; // [start, end]
    this.keepMs = keepMs;
    this.activeSince = null;
  }

  set(active, now = Date.now()) {
    if (active && this.activeSince == null) this.activeSince = now;
    if (!active && this.activeSince != null) {
      this.spans.push([this.activeSince, now]);
      this.activeSince = null;
    }
    this.spans = this.spans.filter(([, end]) => now - end < this.keepMs);
  }

  /** Fraction (0..1) of the time between from and to during which the other side was audible. */
  overlap(from, to, now = Date.now()) {
    if (to <= from) return 0;
    const spans = this.activeSince != null ? [...this.spans, [this.activeSince, now]] : this.spans;
    let total = 0;
    for (const [s, e] of spans) total += Math.max(0, Math.min(e, to) - Math.max(s, from));
    return Math.min(1, total / (to - from));
  }
}

export class VoiceLink {
  /**
   * @param {object} o
   * @param {import('socket.io-client').Socket} o.socket
   * @param {string} o.callId
   * @param {number} o.myId
   * @param {RTCIceServer[]} [o.iceServers]
   * @param {(state: 'off'|'connecting'|'connected'|'failed') => void} [o.onState]
   */
  constructor({ socket, callId, myId, iceServers, onState }) {
    this.socket = socket;
    this.callId = callId;
    this.myId = Number(myId);
    this.iceServers = iceServers?.length ? iceServers : DEFAULT_ICE;
    this.onState = onState;
    this.peers = new Map(); // otherId -> { pc, audio, pendingIce: [] }
    this.stream = null;
    this.streamPromise = null;
    this.sending = true;
    this.muted = false;
    this.enabled = true;
    this.ducked = false;
    this.activity = new ActivityLog();
    this.levelTimer = null;
    this.ctx = null;
    this.analysers = new Map();
    this.destroyed = false;
  }

  /** The microphone, opened once and shared by every peer connection. */
  getStream() {
    if (!this.streamPromise) {
      this.streamPromise = navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      }).then((stream) => {
        if (this.destroyed) { stream.getTracks().forEach((t) => t.stop()); return null; }
        this.stream = stream;
        this._applyTrackState();
        return stream;
      }).catch(() => null);
    }
    return this.streamPromise;
  }

  /** Bring the set of peer connections in line with the participants of the call. */
  setPeers(ids) {
    if (this.destroyed) return;
    const wanted = new Set(ids.map(Number).filter((id) => id !== this.myId));
    for (const id of [...this.peers.keys()]) if (!wanted.has(id)) this._close(id);
    for (const id of wanted) if (!this.peers.has(id) && isOfferer(this.myId, id)) this._connect(id, true);
    this._report();
  }

  async handleSignal({ from, data }) {
    if (this.destroyed || !data) return;
    const id = Number(from);
    let peer = this.peers.get(id);
    try {
      if (data.type === 'offer') {
        // A new offer replaces whatever we had with this person (they reconnected or rejoined).
        if (peer) this._close(id);
        peer = await this._connect(id, false, data.sid);
        if (this.peers.get(id) !== peer) return;
        await peer.pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
        await this._flushIce(peer);
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        this._send(id, { type: 'answer', sid: peer.sid, sdp: peer.pc.localDescription.sdp });
      } else if (data.type === 'answer') {
        // Ignore an answer to an older offer (the connection was re-made since).
        if (!peer || peer.sid !== data.sid || peer.pc.signalingState !== 'have-local-offer') return;
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
        await this._flushIce(peer);
      } else if (data.type === 'ice' && data.candidate) {
        if (!peer || peer.sid !== data.sid) return;
        if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(data.candidate);
        else peer.pendingIce.push(data.candidate);
      }
    } catch (err) {
      console.warn('[voice] signal', err);
    }
  }

  /** Mute: the others stop hearing our voice. */
  setMuted(muted) { this.muted = muted; this._applyTrackState(); }

  /**
   * Stop sending our microphone without closing the connections. Used when the
   * phone cannot give the microphone to speech recognition and WebRTC at once.
   */
  setSending(on) { this.sending = on; this._applyTrackState(); }

  /** Hear the original voices or not. */
  setEnabled(on) { this.enabled = on; this._applyVolume(); }

  /** Turn the original voices down while a translation is playing. */
  setDucked(on) { this.ducked = on; this._applyVolume(); }

  /** True when someone's original voice is coming out of our speaker right now. */
  get remoteAudible() { return this.activity.activeSince != null; }

  destroy() {
    this.destroyed = true;
    for (const id of [...this.peers.keys()]) this._close(id);
    clearInterval(this.levelTimer);
    this.ctx?.close().catch(() => {});
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.onState?.('off');
  }

  // ---------- internals ----------

  async _connect(id, offer, sid = null, attempt = 0) {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const audio = new Audio();
    audio.autoplay = true;
    audio.playsInline = true;
    const peer = { pc, audio, pendingIce: [], sid: sid || `${this.myId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` };
    this.peers.set(id, peer);
    this._applyVolume();

    pc.onicecandidate = (e) => {
      if (e.candidate) this._send(id, { type: 'ice', sid: peer.sid, candidate: e.candidate.toJSON() });
    };
    pc.ontrack = (e) => {
      const [stream] = e.streams;
      audio.srcObject = stream || new MediaStream([e.track]);
      audio.play().catch(() => {});
      this._watchLevel(id, audio.srcObject);
    };
    pc.onconnectionstatechange = () => {
      this._report();
      // The offerer starts over if the connection broke (network change, Wi-Fi to mobile).
      if (pc.connectionState === 'failed' && offer && this.peers.get(id) === peer && attempt < 3 && !this.destroyed) {
        this._close(id);
        setTimeout(() => {
          if (!this.destroyed && !this.peers.has(id)) this._connect(id, true, null, attempt + 1).catch(() => {});
        }, 1000 * (attempt + 1));
      }
    };

    const stream = await this.getStream();
    if (this.peers.get(id) !== peer) return peer; // closed meanwhile
    if (stream) for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
    else pc.addTransceiver('audio', { direction: 'recvonly' }); // no mic: still hear the others
    if (offer) {
      const desc = await pc.createOffer();
      if (this.peers.get(id) !== peer) return peer;
      await pc.setLocalDescription(desc);
      this._send(id, { type: 'offer', sid: peer.sid, sdp: pc.localDescription.sdp });
    }
    return peer;
  }

  async _flushIce(peer) {
    const list = peer.pendingIce.splice(0);
    for (const c of list) await peer.pc.addIceCandidate(c).catch(() => {});
  }

  _send(to, data) {
    this.socket.emit('call:signal', { callId: this.callId, to, data });
  }

  _close(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    this.analysers.delete(id);
    try { peer.pc.close(); } catch { /* ignore */ }
    peer.audio.pause();
    peer.audio.srcObject = null;
  }

  _applyTrackState() {
    const on = this.sending && !this.muted;
    this.stream?.getAudioTracks().forEach((t) => { t.enabled = on; });
  }

  _applyVolume() {
    const v = originalVolume({ enabled: this.enabled, ducked: this.ducked });
    for (const { audio } of this.peers.values()) {
      audio.volume = v;
      audio.muted = v === 0;
    }
  }

  _report() {
    if (!this.onState) return;
    const states = [...this.peers.values()].map((p) => p.pc.connectionState);
    if (states.length === 0) this.onState('off');
    else if (states.some((s) => s === 'connected')) this.onState('connected');
    else if (states.every((s) => s === 'failed' || s === 'closed')) this.onState('failed');
    else this.onState('connecting');
  }

  /** Measure how loud each remote voice is, to know when the other side is talking. */
  _watchLevel(id, stream) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!this.ctx) this.ctx = new Ctx();
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 512;
      this.ctx.createMediaStreamSource(stream).connect(analyser);
      this.analysers.set(id, { analyser, buf: new Float32Array(analyser.fftSize), lastLoud: 0 });
      if (!this.levelTimer) this.levelTimer = setInterval(() => this._sampleLevels(), 100);
    } catch { /* level detection is optional */ }
  }

  _sampleLevels() {
    const now = Date.now();
    let audible = false;
    for (const a of this.analysers.values()) {
      a.analyser.getFloatTimeDomainData(a.buf);
      let sum = 0;
      for (const x of a.buf) sum += x * x;
      const rms = Math.sqrt(sum / a.buf.length);
      if (rms > 0.02) a.lastLoud = now;
      // Count short pauses between words as talking too.
      if (now - a.lastLoud < 400) audible = true;
    }
    // Played quietly or not at all: it cannot reach our microphone.
    if (originalVolume({ enabled: this.enabled, ducked: this.ducked }) < 0.2) audible = false;
    this.activity.set(audible, now);
  }
}
