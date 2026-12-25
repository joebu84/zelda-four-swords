// Host-side mGBA runtime. One WASM module can run up to four linked GBA cores.
// Guests never boot a core: they watch the canvas for their own player slot.

export const GBA_WIDTH = 240;
export const GBA_HEIGHT = 160;
export const BUTTON = {
  A: 0, B: 1, SELECT: 2, START: 3,
  RIGHT: 4, LEFT: 5, UP: 6, DOWN: 7,
  R: 8, L: 9,
};

const AUDIO_CHANNELS = 2;
const AUDIO_BUFFER_FRAMES = 4096;
const AUDIO_LEAD_SECONDS = 0.065;
const AUDIO_RESTART_SECONDS = 0.032;
const AUDIO_FADE_SECONDS = 0.005;

let Module = null;
let api = null;
let audioCtx = null;
let audioPtr = 0;
let masterGain = null;
let volume = 0.85;
let muted = false;
let loopStarted = false;
let audioTimer = 0;
const players = [];

function cwrapAll(mod) {
  return {
    init: mod.cwrap("mgba_init", "number", []),
    loadRom: mod.cwrap("mgba_load_rom", "number", ["number", "number", "number"]),
    unloadRom: mod.cwrap("mgba_unload_rom", "void", ["number"]),
    unloadAll: mod.cwrap("mgba_unload_all", "void", []),
    postFrame: mod.cwrap("mgba_post_frame", "number", ["number"]),
    getVideoBuffer: mod.cwrap("mgba_get_video_buffer", "number", ["number"]),
    getAudioSamples: mod.cwrap("mgba_get_audio_samples", "number", ["number", "number", "number"]),
    getAudioSampleRate: mod.cwrap("mgba_get_audio_sample_rate", "number", ["number"]),
    getWidth: mod.cwrap("mgba_get_width", "number", ["number"]),
    getHeight: mod.cwrap("mgba_get_height", "number", ["number"]),
    setButton: mod.cwrap("mgba_set_button", "void", ["number", "number", "number"]),
    getSaveData: mod.cwrap("mgba_get_save_data", "number", ["number", "number"]),
    loadSaveData: mod.cwrap("mgba_load_save_data", "number", ["number", "number", "number"]),
    saveState: mod.cwrap("mgba_save_state", "number", ["number", "number"]),
    loadState: mod.cwrap("mgba_load_state", "number", ["number", "number", "number"]),
    freeBuffer: mod.cwrap("mgba_free_buffer", "void", ["number"]),
    setVolume: mod.cwrap("mgba_set_volume", "void", ["number", "number"]),
    setPaused: mod.cwrap("mgba_set_paused", "void", ["number"]),
    isPaused: mod.cwrap("mgba_is_paused", "number", []),
    isLoaded: mod.cwrap("mgba_is_loaded", "number", ["number"]),
    reset: mod.cwrap("mgba_reset", "number", ["number"]),
  };
}

function ensurePlayers() {
  if (players.length) return;
  for (let i = 0; i < 4; i++) {
    players.push({
      index: i,
      canvas: null,
      ctx: null,
      imageData: null,
      active: false,
      localAudio: false,
      audioNextTime: 0,
      audioSources: new Set(),
      dest: null,
      frames: 0,
    });
  }
}

export function isReady() {
  return !!(Module && api);
}

export function isBooted() {
  return players.some((p) => p.active);
}

export function loadedCount() {
  return players.filter((p) => p.active).length;
}

export function getCanvas(index) {
  return players[index] && players[index].canvas;
}

export function frameCount(index = 0) {
  return players[index] ? players[index].frames : 0;
}

export function checksum(index = 0) {
  const p = players[index];
  if (!p || !p.imageData) return 0;
  const data = p.imageData.data;
  let hash = 2166136261;
  for (let i = 0; i < data.length; i += 97) {
    hash ^= data[i];
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export async function initRuntime() {
  if (Module) return;
  if (!window.crossOriginIsolated) {
    throw new Error("This page needs cross-origin isolation so the emulator threads can start. Reload after the helper worker installs, or serve with COOP/COEP headers.");
  }
  if (typeof window.createMGBA !== "function") {
    throw new Error("The emulator core did not load.");
  }
  Module = await window.createMGBA({
    locateFile: (path) => new URL("js/vendor/" + path, document.baseURI).href,
  });
  api = cwrapAll(Module);
  if (!api.init()) throw new Error("Unable to start emulator workers.");
  audioPtr = Module._malloc(AUDIO_BUFFER_FRAMES * AUDIO_CHANNELS * Int16Array.BYTES_PER_ELEMENT);
  if (!audioPtr) throw new Error("Unable to allocate the audio buffer.");
  ensurePlayers();
}

export function attachCanvas(index, canvas) {
  ensurePlayers();
  const p = players[index];
  p.canvas = canvas;
  p.ctx = canvas.getContext("2d", { alpha: false });
}

async function ensureAudio() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" });
    masterGain = audioCtx.createGain();
    masterGain.gain.value = muted ? 0 : volume;
    masterGain.connect(audioCtx.destination);
  }
  if (audioCtx.state !== "running") {
    try { await audioCtx.resume(); } catch { /* needs a gesture */ }
  }
  return audioCtx;
}

export async function unlockAudio() {
  await ensureAudio();
}

function heapU8() {
  return Module.HEAPU8;
}

function copyFromHeap(ptr, size) {
  const view = new Uint8Array(heapU8().buffer, ptr, size);
  return new Uint8Array(view);
}

export async function loadPlayers(romBytes, count, saves = []) {
  await initRuntime();
  await ensureAudio();
  api.setPaused(1);
  api.unloadAll();
  for (const p of players) {
    p.active = false;
    resetAudio(p);
  }
  const n = Math.min(4, Math.max(1, count | 0));
  for (let i = 0; i < n; i++) {
    const ptr = Module._malloc(romBytes.length);
    heapU8().set(romBytes, ptr);
    const ok = api.loadRom(i, ptr, romBytes.length);
    Module._free(ptr);
    if (!ok) {
      api.unloadAll();
      throw new Error("The emulator could not load that ROM.");
    }
    const p = players[i];
    const w = api.getWidth(i) || GBA_WIDTH;
    const h = api.getHeight(i) || GBA_HEIGHT;
    if (p.canvas) {
      p.canvas.width = w;
      p.canvas.height = h;
      p.imageData = p.ctx.createImageData(w, h);
    }
    p.active = true;
    p.frames = 0;
    p.localAudio = i === 0;
    api.setVolume(i, 256);
    if (saves[i] && saves[i].length) {
      loadBatteryBytes(i, saves[i]);
    }
  }
  api.setPaused(0);
  startLoops();
}

export function setLocalAudio(index, enabled) {
  if (players[index]) players[index].localAudio = !!enabled;
}

export function setButton(playerIndex, button, pressed) {
  if (!api || playerIndex < 0 || playerIndex > 3) return;
  api.setButton(playerIndex, button, pressed ? 1 : 0);
}

export function applyMask(playerIndex, mask) {
  for (let bit = 0; bit < 10; bit++) {
    setButton(playerIndex, bit, (mask >> bit) & 1);
  }
}

export function setPaused(paused) {
  if (api) api.setPaused(paused ? 1 : 0);
}

export function isPaused() {
  return api ? !!api.isPaused() : false;
}

export function resetPlayer(index = 0) {
  if (api) api.reset(index);
}

export function unloadAll() {
  if (!api) return;
  api.setPaused(1);
  api.unloadAll();
  for (const p of players) {
    p.active = false;
    resetAudio(p);
  }
}

export function getBatterySave(index = 0) {
  if (!api || !api.isLoaded(index)) return null;
  const sizePtr = Module._malloc(4);
  const dataPtr = api.getSaveData(index, sizePtr);
  const size = Module.getValue(sizePtr, "i32");
  Module._free(sizePtr);
  if (!dataPtr || size <= 0) return null;
  const bytes = copyFromHeap(dataPtr, size);
  api.freeBuffer(dataPtr);
  return bytes;
}

export function loadBatteryBytes(index, bytes) {
  if (!api || !bytes || !bytes.length) return false;
  const ptr = Module._malloc(bytes.length);
  heapU8().set(bytes, ptr);
  const ok = api.loadSaveData(index, ptr, bytes.length);
  Module._free(ptr);
  return !!ok;
}

export function exportSaveState() {
  if (!api) return null;
  const cores = [];
  api.setPaused(1);
  try {
    for (let i = 0; i < 4; i++) {
      if (!api.isLoaded(i)) continue;
      const sizePtr = Module._malloc(4);
      const dataPtr = api.saveState(i, sizePtr);
      const size = Module.getValue(sizePtr, "i32");
      Module._free(sizePtr);
      if (!dataPtr || size <= 0) {
        if (dataPtr) api.freeBuffer(dataPtr);
        throw new Error("Could not write a save state.");
      }
      cores.push(copyFromHeap(dataPtr, size));
      api.freeBuffer(dataPtr);
    }
  } finally {
    api.setPaused(0);
  }
  return cores;
}

export function importSaveState(cores) {
  if (!api || !cores || !cores.length) return false;
  api.setPaused(1);
  let ok = true;
  try {
    for (let i = 0; i < cores.length; i++) {
      if (!api.isLoaded(i)) {
        ok = false;
        break;
      }
      const bytes = cores[i];
      const ptr = Module._malloc(bytes.length);
      heapU8().set(bytes, ptr);
      const loaded = api.loadState(i, ptr, bytes.length);
      Module._free(ptr);
      if (!loaded) {
        ok = false;
        break;
      }
    }
  } finally {
    api.setPaused(0);
  }
  return ok;
}

export function setVolume(value) {
  volume = Math.max(0, Math.min(1, value));
  if (masterGain) masterGain.gain.value = muted ? 0 : volume;
}

export function setMuted(value) {
  muted = !!value;
  if (masterGain) masterGain.gain.value = muted ? 0 : volume;
}

export function getVolume() {
  return volume;
}

export function isMuted() {
  return muted;
}

export function capturePlayerStream(index) {
  const p = players[index];
  if (!p || !p.canvas || !p.canvas.captureStream) return null;
  const stream = p.canvas.captureStream(30);
  try {
    const track = stream.getVideoTracks()[0];
    if (track) track.contentHint = "detail";
  } catch { /* optional */ }
  if (audioCtx) {
    if (!p.dest) p.dest = audioCtx.createMediaStreamDestination();
    for (const track of p.dest.stream.getAudioTracks()) stream.addTrack(track);
  }
  return stream;
}

function startLoops() {
  if (loopStarted) return;
  loopStarted = true;
  const render = () => {
    for (const p of players) {
      if (!p.active || !p.imageData || !api) continue;
      if (api.postFrame(p.index)) {
        const bufferPtr = api.getVideoBuffer(p.index);
        if (bufferPtr) {
          const videoData = new Uint8ClampedArray(
            heapU8().buffer,
            bufferPtr,
            p.canvas.width * p.canvas.height * 4
          );
          p.imageData.data.set(videoData);
          p.ctx.putImageData(p.imageData, 0, 0);
          p.frames += 1;
        }
      }
    }
    requestAnimationFrame(render);
  };
  requestAnimationFrame(render);
  audioTimer = setInterval(pumpAudio, 8);
}

function resetAudio(player) {
  for (const source of player.audioSources) {
    try { source.stop(); } catch { /* already stopped */ }
  }
  player.audioSources.clear();
  player.audioNextTime = 0;
}

function pumpAudio() {
  if (!audioCtx || audioCtx.state !== "running" || !api) return;
  const now = audioCtx.currentTime;
  for (const player of players) {
    if (!player.active) continue;
    const rate = api.getAudioSampleRate(player.index);
    if (!rate) continue;
    const restarting = player.audioNextTime <= now;
    const start = restarting ? now + AUDIO_RESTART_SECONDS : player.audioNextTime;
    const budget = Math.min(AUDIO_BUFFER_FRAMES, Math.floor((now + AUDIO_LEAD_SECONDS - start) * rate));
    const stride = rate > 96000 ? 2 : 1;
    const limit = budget - (budget % stride);
    if (limit < stride) continue;
    const count = api.getAudioSamples(player.index, audioPtr, limit * AUDIO_CHANNELS);
    const frames = Math.floor(count / (AUDIO_CHANNELS * stride));
    if (!frames) continue;
    const pcm = new Int16Array(heapU8().buffer, audioPtr, count);
    const audio = audioCtx.createBuffer(AUDIO_CHANNELS, frames, rate / stride);
    for (let channel = 0; channel < AUDIO_CHANNELS; channel++) {
      const output = audio.getChannelData(channel);
      for (let i = 0; i < frames; i++) {
        const offset = i * stride * AUDIO_CHANNELS + channel;
        let sample = pcm[offset];
        if (stride === 2) sample = (sample + pcm[offset + AUDIO_CHANNELS]) * 0.5;
        output[i] = sample / 32768;
      }
    }
    const source = audioCtx.createBufferSource();
    source.buffer = audio;
    const gain = audioCtx.createGain();
    source.connect(gain);
    if (player.localAudio && masterGain) gain.connect(masterGain);
    if (!player.dest) player.dest = audioCtx.createMediaStreamDestination();
    gain.connect(player.dest);
    if (restarting) {
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(1, start + Math.min(AUDIO_FADE_SECONDS, audio.duration));
    }
    player.audioSources.add(source);
    source.onended = () => {
      player.audioSources.delete(source);
      source.disconnect();
      gain.disconnect();
    };
    source.start(start);
    player.audioNextTime = start + audio.duration;
  }
}

export function stopAudioTimer() {
  if (audioTimer) clearInterval(audioTimer);
  audioTimer = 0;
}
