# Zelda: A Link to the Past & Four Swords

Password-protected browser player for *The Legend of Zelda: A Link to the Past & Four Swords* (Game Boy Advance). Solo play is *A Link to the Past*. Online play uses a virtual GBA link cable for up to four friends.

This repository does **not** include a ROM, an encrypted ROM, or the unlock password. Each player supplies their own legally owned `.gba` dump.

## Play

1. Serve the folder over HTTP. Opening `index.html` as a file will not work.
2. Enter the password for this site.
3. On a new device, choose your `.gba` file. The page encrypts it in the browser with AES-GCM (256-bit) and PBKDF2 (SHA-256), then stores only the ciphertext, salt, IV, and KDF parameters in IndexedDB.
4. Later visits on that device decrypt the stored ROM after the same password. A wrong password shows **Wrong password.**
5. **Remember on this tab** keeps the unlock for this tab only (`sessionStorage`).
6. **Swap ROM** or **Clear stored ROM** replaces or removes the vault.

```bash
python3 serve.py --port 8000
```

Then open http://127.0.0.1:8000.

`serve.py` sends the Cross-Origin-Opener-Policy and Cross-Origin-Embedder-Policy headers that the threaded mGBA WebAssembly core needs. On hosts that cannot set those headers, `coi-serviceworker.js` tries to enable them after one reload.

## Saves

- **Save to Hard Drive (.sav)** downloads the GBA battery save (SRAM / EEPROM / Flash).
- **Load from Hard Drive (.sav)** restores a `.sav` file from disk.
- **Save to Hard Drive (.state)** downloads an emulator save state for a mid-dungeon backup.
- **Load from Hard Drive (.state)** restores that snapshot.
- Battery saves also autosave in IndexedDB, so a refresh does not wipe cartridge progress.

## Online Four Swords (2–4 players)

*Four Swords* talks over the GBA link cable (SIO multi-player mode). Each player has their own GBA screen.

This site uses the host-streaming model:

- The host tab runs 2–4 linked mGBA cores with the SIO lockstep coordinator, so the cable stays inside one browser and cannot desync across the network.
- **Host a game** creates a 6-character friend code and a copyable join link (PeerJS / WebRTC).
- Each friend receives **their own** GBA picture and sound, and sends buttons back.
- Friends only need the join link. They still unlock the site with the password.

Matchmaking uses the public PeerJS broker. A public TURN relay is a fallback. Both are best-effort. Some school and corporate networks block WebRTC.

### Caveats

- The game is online only while the host tab is open and in front. A computer is a better host than a phone.
- Four linked GBAs plus three video encodes is heavy. If the host stutters, use fewer players or a faster machine.
- Friends see a short delay from video encoding and the network.
- If a friend disconnects, their GBA stays plugged in until the host leaves. *Four Swords* may wait on the missing cable.
- Saves and save states for the session live on the host.

## Controls

| Action | Keyboard | Gamepad | Touch |
| --- | --- | --- | --- |
| Move | Arrows or WASD | D-pad or left stick | On-screen D-pad |
| A | Z or J | A | A |
| B | X or K | B | B |
| L | Q or U | L / LT | L |
| R | E or I | R / RT | R |
| Start | Enter | Start | Start |
| Select | Shift or Backspace | Select | Select |

Mute, volume, pause, reset, and fullscreen are on the play bar.

## Emulator core

The runtime is mGBA compiled to WebAssembly, based on the four-player lockstep port. Save-state, pause, and unload calls were added in `vendor-src/mgba-wasm/wasm-main.c`. mGBA is Mozilla Public License 2.0.

## Local check

Use a dump you own. Do not commit `.gba`, `.zip`, encrypted ROM files, or the password.
