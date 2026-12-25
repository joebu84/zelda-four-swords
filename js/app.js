import {
  encryptRom,
  decryptRom,
  looksLikeGbaRom,
  packStateFile,
  unpackStateFile,
  VaultError,
} from "./crypto.js";
import {
  loadVault,
  saveVault,
  clearVault,
  loadBattery,
  saveBattery,
  hasVault,
} from "./storage.js";
import * as emu from "./emu.js";
import { HostSession, GuestSession, shareUrl, parseCode } from "./net.js";

const SESSION_KEY = "zelda.session";
const $ = (id) => document.getElementById(id);

const gate = $("gate");
const app = $("app");
const lobby = $("lobby");
const play = $("play");
const gateForm = $("gateForm");
const passwordEl = $("password");
const remember = $("remember");
const gateMsg = $("gateMsg");
const romPick = $("romPick");
const romFile = $("romFile");
const lobbyMsg = $("lobbyMsg");
const codeInput = $("codeInput");
const nameInput = $("nameInput");
const roomBox = $("roomBox");
const roomCode = $("roomCode");
const who = $("who");
const statusLine = $("statusLine");
const remote = $("remote");
const tapSound = $("tapSound");
const pad = $("pad");
const screens = $("screens");
const help = $("help");
const playerCount = $("playerCount");

let passwordMem = "";
let romBytes = null;
let romName = "game.gba";
let hostSession = null;
let guestSession = null;
let role = "";
let localMask = 0;
let touchMask = 0;
let lastSent = -1;
let saveTimer = 0;
let persistBusy = false;
const held = new Set();
const remoteMasks = [0, 0, 0, 0];

const presetRoom = parseCode(new URLSearchParams(location.search).get("room") || "");
if (presetRoom.length === 6) codeInput.value = presetRoom;

window.__zelda = {
  get role() { return role; },
  get booted() { return emu.isBooted(); },
  get frames() { return emu.frameCount(0); },
  checksum: () => emu.checksum(0),
  loadedCount: () => emu.loadedCount(),
  getSave: () => emu.getBatterySave(0),
  exportState: () => {
    const cores = emu.exportSaveState();
    return cores ? packStateFile(cores) : null;
  },
  importState: (bytes) => emu.importSaveState(unpackStateFile(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))),
  loadSav: (bytes) => emu.loadBatteryBytes(0, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)),
  hasVault,
};

function paint(el, text) {
  el.textContent = text || "";
}

function downloadBytes(bytes, filename) {
  const blob = new Blob([bytes], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function baseName() {
  return (romName || "zelda").replace(/\.[^.]+$/, "") || "zelda";
}

async function refreshVaultUi() {
  const stored = await hasVault();
  $("vaultStatus").textContent = stored
    ? "A ROM is stored encrypted on this device."
    : "No ROM is stored on this device yet.";
  $("swapRomBtn").disabled = !stored;
  $("clearRomBtn").disabled = !stored;
  $("soloBtn").disabled = !romBytes;
  $("hostBtn").disabled = !romBytes;
}

async function unlock(pw, fromSession) {
  paint(gateMsg, "Unlocking…");
  $("unlockBtn").disabled = true;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  try {
    const vault = await loadVault();
    if (!vault) {
      passwordMem = pw;
      if (remember.checked) sessionStorage.setItem(SESSION_KEY, pw);
      else sessionStorage.removeItem(SESSION_KEY);
      $("unlockBtn").disabled = false;
      romPick.classList.remove("hidden");
      $("firstUse").classList.remove("hidden");
      paint(gateMsg, "Choose your .gba file to encrypt and store it on this device.");
      romFile.focus();
      if (presetRoom.length === 6) {
        $("joinWithoutRom").classList.remove("hidden");
      }
      return;
    }
    romBytes = await decryptRom(pw, vault);
    romName = vault.romName || "game.gba";
    passwordMem = pw;
  } catch (e) {
    romBytes = null;
    $("unlockBtn").disabled = false;
    if (fromSession) sessionStorage.removeItem(SESSION_KEY);
    paint(gateMsg, e instanceof VaultError ? e.message : "Could not open the stored ROM.");
    return;
  }
  if (remember.checked) sessionStorage.setItem(SESSION_KEY, pw);
  else sessionStorage.removeItem(SESSION_KEY);
  await enterLobby();
}

async function enterLobby() {
  gate.classList.add("hidden");
  app.classList.remove("hidden");
  paint(gateMsg, "");
  $("unlockBtn").disabled = false;
  await refreshVaultUi();
  if (presetRoom.length === 6) {
    paint(lobbyMsg, "This link is for room " + presetRoom + ". Unlock is done — press Join when you are ready.");
    $("joinBtn").focus();
  }
}

async function storeRomFile(file, pw) {
  const buf = new Uint8Array(await file.arrayBuffer());
  if (!looksLikeGbaRom(buf)) {
    throw new VaultError("rom", "That file does not look like a Game Boy Advance ROM.");
  }
  const record = await encryptRom(pw, buf, { romName: file.name });
  await saveVault(record);
  romBytes = buf;
  romName = file.name;
}

gateForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const pw = passwordEl.value;
  if (!pw) {
    paint(gateMsg, "Enter the password.");
    return;
  }
  unlock(pw, false);
});

romFile.addEventListener("change", async () => {
  const file = romFile.files && romFile.files[0];
  if (!file) return;
  const pw = passwordMem || passwordEl.value;
  if (!pw) {
    paint(gateMsg, "Enter the password.");
    return;
  }
  paint(gateMsg, "Encrypting ROM…");
  try {
    await storeRomFile(file, pw);
    passwordMem = pw;
    if (remember.checked) sessionStorage.setItem(SESSION_KEY, pw);
    await enterLobby();
  } catch (e) {
    paint(gateMsg, e instanceof VaultError ? e.message : "Could not store that ROM.");
  }
});

$("joinWithoutRom").addEventListener("click", async () => {
  const pw = passwordMem || passwordEl.value;
  if (!pw) {
    paint(gateMsg, "Enter the password.");
    return;
  }
  passwordMem = pw;
  romBytes = null;
  await enterLobby();
});

$("swapRomBtn").addEventListener("click", () => $("swapRomFile").click());
$("swapRomFile").addEventListener("change", async () => {
  const file = $("swapRomFile").files && $("swapRomFile").files[0];
  if (!file || !passwordMem) return;
  paint(lobbyMsg, "Encrypting replacement ROM…");
  try {
    await storeRomFile(file, passwordMem);
    paint(lobbyMsg, "Stored a new encrypted ROM on this device.");
    await refreshVaultUi();
  } catch (e) {
    paint(lobbyMsg, e instanceof VaultError ? e.message : "Could not replace the ROM.");
  }
});

$("clearRomBtn").addEventListener("click", async () => {
  if (!window.confirm("Remove the encrypted ROM from this device? Battery saves stay until you clear site data.")) return;
  await clearVault();
  romBytes = null;
  passwordMem = "";
  sessionStorage.removeItem(SESSION_KEY);
  location.reload();
});

const savedSession = sessionStorage.getItem(SESSION_KEY);
if (savedSession) {
  passwordEl.value = savedSession;
  remember.checked = true;
  unlock(savedSession, true);
} else {
  passwordEl.focus();
  refreshVaultUi().catch(() => {});
}

function showPlay() {
  lobby.classList.add("hidden");
  play.classList.remove("hidden");
  document.body.classList.add("playing");
}

function setScreenLayout(count, guest) {
  screens.dataset.count = String(count);
  screens.classList.toggle("guest", !!guest);
  for (let i = 0; i < 4; i++) {
    $("slot" + i).classList.toggle("hidden", guest || i >= count);
  }
  $("guestView").classList.toggle("hidden", !guest);
  remote.classList.toggle("hidden", !guest);
  $("saveTools").classList.toggle("hidden", !!guest);
  $("pauseBtn").classList.toggle("hidden", !!guest);
  $("resetBtn").classList.toggle("hidden", !!guest);
  $("hostLateBtn").classList.toggle("hidden", !!guest || role !== "solo");
}

async function persistBattery() {
  if (persistBusy || !emu.isBooted()) return;
  persistBusy = true;
  try {
    const sav = emu.getBatterySave(0);
    if (sav && sav.length) await saveBattery(sav, "p1");
    for (let i = 1; i < emu.loadedCount(); i++) {
      const extra = emu.getBatterySave(i);
      if (extra && extra.length) await saveBattery(extra, "p" + (i + 1));
    }
  } catch (e) {
    console.warn(e);
  } finally {
    persistBusy = false;
  }
}

function startAutosave() {
  stopAutosave();
  saveTimer = setInterval(persistBattery, 4000);
}

function stopAutosave() {
  if (saveTimer) clearInterval(saveTimer);
  saveTimer = 0;
}

async function bootLocal(count) {
  if (!romBytes) {
    paint(lobbyMsg, "Unlock or choose a ROM first.");
    return false;
  }
  paint(statusLine, "Starting the Game Boy Advance…");
  for (let i = 0; i < 4; i++) emu.attachCanvas(i, $("screen" + i));
  const saves = [];
  saves[0] = await loadBattery("p1");
  for (let i = 1; i < count; i++) saves[i] = await loadBattery("p" + (i + 1));
  try {
    await emu.loadPlayers(romBytes, count, saves);
  } catch (e) {
    paint(statusLine, e.message || "Could not start the emulator.");
    return false;
  }
  startAutosave();
  try { navigator.wakeLock && navigator.wakeLock.request("screen"); } catch { /* optional */ }
  return true;
}

async function enterSolo() {
  if (role) return;
  role = "solo";
  showPlay();
  setScreenLayout(1, false);
  pad.classList.remove("hidden");
  $("hostLateBtn").classList.remove("hidden");
  const ok = await bootLocal(1);
  if (ok) paint(statusLine, "Playing A Link to the Past. Open Four Swords from the in-game menu, or host for friends.");
}

async function enterHost() {
  if (role) return;
  const count = Number(playerCount.value) || 2;
  role = "host";
  showPlay();
  setScreenLayout(count, false);
  pad.classList.remove("hidden");
  $("hostLateBtn").classList.add("hidden");
  const ok = await bootLocal(count);
  if (!ok) return;
  openRoom(count);
}

function publishStreams() {
  if (!hostSession) return;
  const n = emu.loadedCount();
  for (let i = 1; i < n; i++) {
    const stream = emu.capturePlayerStream(i);
    if (stream) hostSession.setStream(i, stream);
  }
}

function openRoom(count) {
  hostSession = new HostSession({
    maxPlayers: count,
    onInput: (slot, mask) => {
      remoteMasks[slot] = mask & 0x3ff;
      emu.applyMask(slot, remoteMasks[slot]);
    },
    onJoin: (slot, name) => {
      paint(statusLine, name + " joined as player " + (slot + 1) + ".");
      publishStreams();
    },
    onLeave: (slot) => {
      emu.applyMask(slot, 0);
      paint(statusLine, "Player " + (slot + 1) + " left. Their GBA stays linked until you leave.");
    },
    onState: (info) => {
      if (info.status === "error") {
        paint(statusLine, info.message || "Could not host.");
        return;
      }
      roomBox.classList.remove("hidden");
      roomCode.textContent = info.code || "";
      const names = (info.slots || []).map((slot, i) => (slot ? "P" + (i + 1) + " " + slot.name : "P" + (i + 1) + " open"));
      who.textContent = names.join("  ·  ");
      who.classList.remove("hidden");
      if (info.message) paint(statusLine, info.message);
      else if (info.status === "online") {
        const n = (info.slots || []).filter(Boolean).length;
        paint(statusLine, n > 1
          ? "Hosting " + info.code + " · " + n + " players. Each friend sees their own GBA."
          : "Hosting " + info.code + ". Waiting for friends. Open Four Swords and use the link cable.");
      } else paint(statusLine, "Opening the room…");
    },
  });
  hostSession.start();
  setTimeout(publishStreams, 400);
}

$("soloBtn").addEventListener("click", () => enterSolo());
$("hostBtn").addEventListener("click", () => enterHost());
$("hostLateBtn").addEventListener("click", async () => {
  if (role !== "solo" || hostSession) return;
  paint(statusLine, "Restarting as a 2-player link session…");
  role = "host";
  const count = 2;
  setScreenLayout(count, false);
  $("hostLateBtn").classList.add("hidden");
  const ok = await bootLocal(count);
  if (ok) openRoom(count);
});

$("joinBtn").addEventListener("click", () => {
  if (role) return;
  const code = parseCode(codeInput.value);
  if (code.length !== 6) {
    paint(lobbyMsg, "Enter the 6-character code.");
    return;
  }
  role = "guest";
  showPlay();
  setScreenLayout(1, true);
  pad.classList.remove("hidden");
  $("hostLateBtn").classList.add("hidden");
  $("saveTools").classList.add("hidden");
  const name = (nameInput.value || "Friend").trim().slice(0, 16);
  guestSession = new GuestSession({
    code,
    name,
    onState: (info) => {
      paint(statusLine, info.message || "");
      if (info.player) {
        who.textContent = "You are player " + info.player;
        who.classList.remove("hidden");
        lastSent = -1;
        sendPad();
      }
    },
    onStream: attachStream,
  });
  guestSession.start();
});

async function attachStream(stream) {
  remote.srcObject = stream;
  remote.muted = false;
  try {
    await remote.play();
    tapSound.classList.add("hidden");
  } catch {
    remote.muted = true;
    try { await remote.play(); } catch { /* needs a tap */ }
    tapSound.classList.remove("hidden");
  }
  if (guestSession && guestSession.player) {
    paint(statusLine, "Player " + guestSession.player + ". This is your own GBA, running on the host.");
  }
}

tapSound.addEventListener("click", async () => {
  remote.muted = false;
  try { await remote.play(); } catch { /* still blocked */ }
  tapSound.classList.add("hidden");
});

function currentMask() {
  return (localMask | touchMask | gamepadMask()) & 0x3ff;
}

function applyLocal() {
  if (role === "guest") {
    sendPad(false);
    return;
  }
  if (role === "solo" || role === "host") emu.applyMask(0, currentMask());
}

function sendPad(force) {
  if (!guestSession || !guestSession.player) return;
  const mask = currentMask();
  if (!force && mask === lastSent) return;
  lastSent = mask;
  guestSession.sendPad(mask);
}

function setBit(bit, down) {
  if (down) touchMask |= 1 << bit;
  else touchMask &= ~(1 << bit);
  applyLocal();
  document.querySelectorAll('#pad [data-bit="' + bit + '"]').forEach((btn) => btn.classList.toggle("on", down));
}

const keyBits = {
  KeyZ: 0, KeyJ: 0,
  KeyX: 1, KeyK: 1,
  ShiftLeft: 2, ShiftRight: 2, Backspace: 2,
  Enter: 3, NumpadEnter: 3,
  ArrowRight: 4, KeyD: 4,
  ArrowLeft: 5, KeyA: 5,
  ArrowUp: 6, KeyW: 6,
  ArrowDown: 7, KeyS: 7,
  KeyI: 8, KeyE: 8,
  KeyU: 9, KeyQ: 9,
};

function typing(el) {
  return el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

window.addEventListener("keydown", (e) => {
  if (!role || typing(e.target) || help.open) return;
  const bit = keyBits[e.code];
  if (bit === undefined || e.repeat) return;
  e.preventDefault();
  held.add(e.code);
  localMask |= 1 << bit;
  applyLocal();
});

window.addEventListener("keyup", (e) => {
  if (!role) return;
  const bit = keyBits[e.code];
  if (bit === undefined) return;
  held.delete(e.code);
  const still = [...held].some((code) => keyBits[code] === bit);
  if (!still) localMask &= ~(1 << bit);
  applyLocal();
});

window.addEventListener("blur", () => {
  held.clear();
  localMask = 0;
  touchMask = 0;
  applyLocal();
  sendPad(true);
  document.querySelectorAll("#pad button.on").forEach((btn) => btn.classList.remove("on"));
});

pad.addEventListener("pointerdown", (e) => {
  const btn = e.target.closest("[data-bit]");
  if (!btn) return;
  e.preventDefault();
  btn.setPointerCapture(e.pointerId);
  setBit(Number(btn.dataset.bit), true);
});
pad.addEventListener("pointerup", releasePointer);
pad.addEventListener("pointercancel", releasePointer);
function releasePointer(e) {
  const btn = e.target.closest("[data-bit]");
  if (!btn) return;
  setBit(Number(btn.dataset.bit), false);
}
pad.addEventListener("contextmenu", (e) => e.preventDefault());

function gamepadMask() {
  const pads = (navigator.getGamepads && navigator.getGamepads()) || [];
  let mask = 0;
  for (const gp of pads) {
    if (!gp) continue;
    const b = (i) => gp.buttons[i] && (gp.buttons[i].pressed || gp.buttons[i].value > 0.5);
    const ax = gp.axes || [];
    if (b(0)) mask |= 1 << 0;
    if (b(1)) mask |= 1 << 1;
    if (b(8)) mask |= 1 << 2;
    if (b(9)) mask |= 1 << 3;
    if (b(15) || ax[0] > 0.5) mask |= 1 << 4;
    if (b(14) || ax[0] < -0.5) mask |= 1 << 5;
    if (b(12) || ax[1] < -0.5) mask |= 1 << 6;
    if (b(13) || ax[1] > 0.5) mask |= 1 << 7;
    if (b(5) || b(7)) mask |= 1 << 8;
    if (b(4) || b(6)) mask |= 1 << 9;
  }
  return mask;
}

setInterval(() => {
  if (!role) return;
  applyLocal();
  if (role === "guest") sendPad(false);
}, 50);

$("copyBtn").addEventListener("click", async () => {
  if (!hostSession) return;
  const url = shareUrl(hostSession.code);
  const text = "Zelda Four Swords room " + hostSession.code + " — " + url;
  try {
    if (navigator.share) {
      await navigator.share({ title: "Four Swords", text: "Join my Four Swords game. Code " + hostSession.code, url });
      return;
    }
  } catch (e) {
    if (e && e.name === "AbortError") return;
  }
  try {
    await navigator.clipboard.writeText(text);
    paint(statusLine, "Copied " + hostSession.code + " and the join link.");
  } catch {
    paint(statusLine, "Code " + hostSession.code + " — " + url);
  }
});

$("saveSavBtn").addEventListener("click", async () => {
  await persistBattery();
  const sav = emu.getBatterySave(0) || await loadBattery("p1");
  if (!sav || !sav.length) {
    paint(statusLine, "No battery save yet. Play until the game writes SRAM, then try again.");
    paint(lobbyMsg, "No battery save yet.");
    return;
  }
  downloadBytes(sav, baseName() + ".sav");
  paint(statusLine, "Downloaded the battery save.");
  paint(lobbyMsg, "Downloaded the battery save.");
});

$("loadSavFile").addEventListener("change", async () => {
  const file = $("loadSavFile").files && $("loadSavFile").files[0];
  $("loadSavFile").value = "";
  if (!file) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  await saveBattery(bytes, "p1");
  if (emu.isBooted()) {
    const ok = emu.loadBatteryBytes(0, bytes);
    paint(statusLine, ok ? "Loaded the battery save and reset the GBA." : "Could not load that .sav file.");
  } else {
    paint(lobbyMsg, "Battery save stored. It will load the next time you play.");
  }
});

$("saveStateBtn").addEventListener("click", () => {
  if (!emu.isBooted()) {
    paint(statusLine, "Start a game before saving a state.");
    return;
  }
  try {
    const cores = emu.exportSaveState();
    downloadBytes(packStateFile(cores), baseName() + ".state");
    paint(statusLine, "Downloaded a save state.");
  } catch (e) {
    paint(statusLine, e.message || "Could not write a save state.");
  }
});

$("loadStateFile").addEventListener("change", async () => {
  const file = $("loadStateFile").files && $("loadStateFile").files[0];
  $("loadStateFile").value = "";
  if (!file) return;
  if (!emu.isBooted()) {
    paint(statusLine, "Start a game before loading a save state.");
    paint(lobbyMsg, "Start a game before loading a save state.");
    return;
  }
  try {
    const cores = unpackStateFile(new Uint8Array(await file.arrayBuffer()));
    const ok = emu.importSaveState(cores);
    paint(statusLine, ok ? "Loaded the save state." : "Could not load that save state.");
  } catch (e) {
    paint(statusLine, e.message || "Could not load that save state.");
  }
});

$("lobbySaveSav").addEventListener("click", () => $("saveSavBtn").click());
$("lobbyLoadSav").addEventListener("click", () => $("loadSavFile").click());
$("lobbySaveState").addEventListener("click", () => $("saveStateBtn").click());
$("lobbyLoadState").addEventListener("click", () => $("loadStateFile").click());

$("muteBtn").addEventListener("click", () => {
  if (role === "guest") {
    remote.muted = !remote.muted;
    $("muteBtn").textContent = remote.muted ? "Unmute" : "Mute";
    return;
  }
  emu.setMuted(!emu.isMuted());
  $("muteBtn").textContent = emu.isMuted() ? "Unmute" : "Mute";
});
$("volume").addEventListener("input", () => {
  const value = Number($("volume").value) / 100;
  if (role === "guest") remote.volume = value;
  else emu.setVolume(value);
});
$("pauseBtn").addEventListener("click", () => {
  if (!emu.isBooted()) return;
  emu.setPaused(!emu.isPaused());
  $("pauseBtn").textContent = emu.isPaused() ? "Resume" : "Pause";
});
$("resetBtn").addEventListener("click", () => {
  if (!emu.isBooted()) return;
  emu.resetPlayer(0);
  paint(statusLine, "Reset player 1.");
});
$("fsBtn").addEventListener("click", () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else play.requestFullscreen().catch(() => {});
});
$("helpBtn").addEventListener("click", () => help.showModal());
$("helpClose").addEventListener("click", () => help.close());
$("backBtn").addEventListener("click", async () => {
  await persistBattery();
  location.href = location.pathname;
});

window.addEventListener("pagehide", () => { persistBattery(); });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") persistBattery();
  if (document.visibilityState === "visible") {
    try { navigator.wakeLock && navigator.wakeLock.request("screen"); } catch { /* optional */ }
    emu.unlockAudio();
    return;
  }
  if (role === "host") paint(statusLine, "This tab is hidden, so the linked GBAs may pause for everyone.");
});
