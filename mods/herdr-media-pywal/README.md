# herdr-media-pywal

The window follows the artwork. Whatever the media mod is playing, its cover becomes the window's
colours: a wallpaper for the background and a theme for everything drawn on top.

![pywal](preview.png)

## What it does

- Watches `data/media/state.json` — the media mod's own contract, cover included. A track change is
  answered at once (folder watch) with a 5 s poll behind it, because a watch can be reclaimed and the
  colours must not stay stuck on the last song. A watch batch carrying only the helper's per-frame
  files (`beat`, `tick`, `levels.json`) is dropped, and both paths pause while `window()?.visible` is
  false. The watch is cancelled in `close()`.
- Runs the helper (the Rust binary; `pywal.py` is the older Python worker, never run — the crate's
  parity tests are its only caller) on the cover: clusters the art in OKLab, takes each role's
  **hue** from it, and
  writes `themes/pywal.json` plus `backgrounds/pywal-<pixels>.png` — named after the picture's own
pixels, because the app caches images by name and a name that outlives its content serves the old
picture (the wallpaper of a song whose colours were re-derived once stayed as it first looked).
- Applies both: the theme through `app.theme`, the wallpaper as the one `backgrounds/…` field of the
  shown layout (a text edit of that field, so sizes, colours and mods in that file are untouched).
- Renders nothing. Its floating slot stays out of the way.

Generation takes about **1.2 s** (a 96×96 thumbnail for the palette, a cached fit of the base
wallpaper, and the wallpaper's colour applied to its ~4 000 ramp stops rather than its 3.7 M pixels).

## What it will not do

- **Fight you.** A theme you pick by hand stays picked until the next cover arrives.
- **Change a window it never changed.** If it has not applied anything, it has nothing to revert.
- **Act on a picture it cannot read.** A failed generation leaves the current colours alone.
- **Touch the base.** `themes/tokyo-night.json` and `backgrounds/tokyo-grid.png` are only ever read.

## Coming back

The theme and wallpaper are restored — as paths, not regenerated colours — when:

- **nothing is playing**: no `state.json`, a stopped session, or no cover in it;
- **the media mod is off**: its block is hidden or gone from the shown layout;
- **you turn this mod off**: the palette entry `Colours follow the artwork: on or off` (the flag is
  sticky in `localStorage`, so it survives a restart).

Restored means `tokyo-night` and `backgrounds/tokyo-grid.png`.

## How a theme is chosen from a cover

The palette is sampled, the proportions are not. A cover's pixels are mostly mid-tones, and a theme
made straight from them is unreadable, so what comes from the art is each role's **hue** and which
cluster becomes the accent; lightness and chroma come from `tokyo-night`, then each role is lifted
until it clears the contrast `tokyo-night` already reaches. An adaptive theme can therefore never be
harder to read than the one it replaces.

The backdrop is the exception, and it is measured rather than imposed: the theme's background takes
its hue *and* how much chroma the art has, so a white or grey cover gives a grey window and a blue one
gives a blue one. That hue is averaged as a chroma vector, never as an angle: angles average to
colours the picture never had (a dark blue at 270° and a dark red at 10° average to a green 140°).

A cover that carries no colour at all — a monochrome or duotone sleeve — has no hue to average, and the
zero-length vector's only angle is 0°, red. So the hue is *absent* rather than zero: the backdrop's
mean chroma under `NO_HUE` means there is nothing to say, and the window is the base theme's own grey.
The wallpaper keeps the hue it already has instead of being shifted to red, and every role takes the
hue `tokyo-night` uses for it.

Statuses keep their meaning rather than following whatever the picture does — `blocked` red,
`working` amber, `done` green — taken from the art when its palette has those hues, and borrowed from
the base theme when it has none (a cover with no green still needs a green). Hues in use are nudged
(≥ 28°) off each other whichever source they came from, because two roles landing on one hue paints
two statuses the same colour.

## Files

```
main.js      the watcher, the apply and the revert; draws nothing
pywal.py     older Python worker, never run: the Rust crate's parity reference
mod.json     place none, plus the two palette entries
```

`main.js` uses only what `herdr.d.ts` exports: `readTextFile` (null for an absent file, rejection for
an unreadable one — the two are handled differently), `writeTextFile(path, text, expected)`, `exec`,
`run`, `notify`, `shared("layout")`, `watchFolder` with `.cancel()`, `cx.sleep`, and the bare
`localStorage` global. It renders `""` because the kit has no empty-element API and a floating block
sizes to its content.

`pywal.py` — the older Python worker, which never runs at window time — needs numpy and Pillow from
`mods/media/vendor` (the media mod's own vendor folder); it puts that on `sys.path` itself, so it runs
under a plain `python`, and only from `cargo test`.

## Build and deploy

`main.js:66` runs `data/herdr-van/herdr-media-pywal/bin/pywal.exe`, a Rust binary built from the
crate in `.rust/` (`Cargo.toml` has no `[[bin]]`, so the artefact is `release\pywal.exe`). Build it
from the **installed** copy, not the repo clone: the paths below are relative to the mod folder.

```powershell
# from the INSTALLED copy, not the repo clone: the paths below are relative to it
cd ~/.config/herdr-app/mods/herdr-media-pywal/.rust
$env:CARGO_TARGET_DIR = "$PWD\..\..\..\data\herdr-van\herdr-media-pywal\build"
cargo build --release --locked
New-Item -ItemType Directory -Force ..\..\..\data\herdr-van\herdr-media-pywal\bin
Copy-Item "$env:CARGO_TARGET_DIR\release\pywal.exe" ..\..\..\data\herdr-van\herdr-media-pywal\bin\pywal.exe -Force
```

`CARGO_TARGET_DIR` keeps the build tree and the exe out of the mod folder, which stays text-only and
never trips the hot-reload watcher; `New-Item` is there because a fresh machine has no `bin\` yet.
The `herdr-van` folder in that path predates the mod's rename, and stays because `main.js:66` still
names it. It needs the same **`x86_64-pc-windows-gnu`** toolchain [media's
README](../media/README.md) describes — `rust-toolchain.toml` pins only `stable`, and there is no
MSVC toolchain on the machine this was built on. Without the binary nothing is coloured: every track
logs `threw for <cover>` and the window keeps the colours it already has.

## Watch out

- **A new mod folder docks itself into the shown layout.** Creating `mods/<name>/` (even with
  `"place": "none"` in its `mod.json`) makes the app add a block for it to the layout you are looking
  at — a 320 px column, in this layout's case, which reads as "empty space on the right" until the
  folder is deleted and the block removed. Make throwaway probes as *files* inside an existing folder,
  not as new mod folders.
- **`fs.appendFile` does not exist** in the sandbox's `fs/promises`; it is `undefined`, so an append
  inside a `catch {}` fails silently. `writeFile` works. The log here keeps its lines in memory and
  rewrites the file.
- **`cx.timer.every` dies with its callback.** One throw inside a timer callback and that timer never
  fires again — the mod then looks alive (no error, `check` passes) while doing nothing. The polling
  here is a `cx.spawn` loop with every pass caught, so one bad generation cannot stop the colours.
- **`window` is shadowed by a global.** The shell installs `window` (the gpui `Window` object, for
  `window.localStorage`), and the global wins over `import { window } from "herdr"`: the call throws
  `not a function`. Import it aliased — `window as appWindow`. `gpui-kit`'s `Window` has no `visible`,
  only `is_window_active()` (focus), so herdr's function is the only presentation signal there is —
  and this mod no longer asks, because a window nobody can see is no reason to stop following music.
- The wallpaper is written under a **new name** every time and the older ones are deleted: the app's
  image cache is keyed by path, so reusing a name would serve a stale picture. Never run the helper by
  hand while the mod is live: it prunes the wallpaper the layout currently points at.
- The tone match is what makes the pair coherent: this layout draws terminals and sidebar transparent
  (`terminal_opacity: 0`), so the wallpaper *is* the window's background. Its flat band is moved to
  the theme's background lightness (measured: `#161c28` on both).
- Mounting is one floating entry in the layout root. Remove that entry to unmount the mod; the
  colours then stay as they were last applied.
