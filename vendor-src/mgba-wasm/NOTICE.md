# mGBA WebAssembly frontend

This folder holds the modified WebAssembly frontend used by the site.

- Upstream emulator: [mGBA](https://github.com/mgba-emu/mgba), Mozilla Public License 2.0
- Four-player WASM port: [is2you2/mgba](https://github.com/is2you2/mgba), Mozilla Public License 2.0
- Local changes in `wasm-main.c`: pause/resume, unload, reset, and save-state export/import

The compiled runtime is `js/vendor/mgba.js` and `js/vendor/mgba.wasm`.

Rebuild (Emscripten 4.0.23):

```bash
git clone https://github.com/is2you2/mgba.git
cp vendor-src/mgba-wasm/wasm-main.c mgba/src/platform/wasm/wasm-main.c
cd mgba
./build-wasm/make_compile.sh
```

Copy `build-wasm/mgba.js` and `build-wasm/mgba.wasm` into `js/vendor/`.
