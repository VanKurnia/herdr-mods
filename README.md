# herdr-mods

The mods the [herdr-van](https://github.com/VanKurnia/herdr-van) and
[herdr-manga](https://github.com/VanKurnia/herdr-manga) layouts are built from, kept in one repo so
more than one layout can use them.

A layout is the look: `layouts/`, themes, backgrounds, icons and clips. These are the programs that
draw inside it. The two repos are independent — neither imports the other; a layout names a mod by
folder name, and the mod has to be installed in the Herdr home for that name to resolve.

## What is in here

| Mod | What it does |
|---|---|
| `shell` | the window chrome, nine parts in one folder: brand row, spaces list, agents list, tab bar (`tabs.js`, with its tok/s band — the fixed-length `SLOTS`/`BUCKET_MS` slices fed by `speedtail.js` from a pi-family agent's own session log, whose folders come from `config.json` in the mod), footer, the jump list, the runner form, the space menu and the icon picker. Every part takes a look by name — `look: "plain"` or `"paper"` — so one folder draws two layouts |
| `tabbar` | the manga tab strip: a card per tab on its own hard-offset block, a close button per tab on hover, drag-anywhere strip scrolling with a popup listing the tabs scrolled out of view, `+`, a window-close button where the system draws no window buttons, a restore-sidebar button that follows `sidebar_button`'s rail/hide, each space's remembered Files/Changes panel, and its own `preview.svg` |
| `panehead` | a pane's header: program icon, agent name or terminal title, folder, branch, status, and split / zoom / close on hover — the `plain` look carries the Pi-Changes button, the `paper` one takes the program's own background |
| `media` | the now-playing row: cover art, title, artist, a live spectrum; publishes what plays for other mods |
| `herdr-media-pywal` | follows the cover: turns it into a wallpaper and a theme, and keeps GlazeWM's borders in the same palette |
| `floating-gif` | floats clips from `custom-gif/` as small always-on-top windows |
| `herdr-filechanges` | the Pi Changes panel: files a pi session touched, in the pane header's button |
| `herdr-tui-prefix` | the Herdr TUI's `Ctrl+B` prefix inside the app, plus `prefix+g` (jump) and `prefix+r` (run a process) |

The two tab bars stay separate: they are two designs, not one design twice — `tabbar` alone owns the per-tab close, the strip's scrolling and the `sidebar_button` rail/hide, and `shell`'s `tabs` alone owns the tok/s band, so merging them would mean the union of eight divergent behaviours in one file plus a second look table, since a mod cannot import another mod's folder.

Seventeen keys from the deleted manga mods are still in `~/.config/herdr-app/shared.json`, under the `herdr-manga` and `manga` prefixes. No mod reads them — the folders that wrote them are gone — and they are left in place rather than hand-swept, because Herdr owns that file: a mod can set a shared value but has no supported way to remove one.

`bench/` measures these mods' rendering and timers (see `bench/README.md`). `tools/` holds the
frame generator for `floating-gif` and the poster/theme probes used by `media` and
`herdr-media-pywal`.

## Install

Herdr loads mods from `~/.config/herdr-app/mods/<name>/`. Copy the folders there — **real copies,
not symlinks**: Herdr's asset loader does not follow a linked path, so the icons and images inside a
linked mod silently fail to load.

```sh
git clone https://github.com/VanKurnia/herdr-mods
cp -r herdr-mods/mods/* ~/.config/herdr-app/mods/
```

Or let the repo do it: `tools/install-into-live.ps1` reads the same `sync.json` the sync tool reads and
copies each repo's owned paths into the live home — the mirror of `sync-from-live.ps1`, for a fresh
machine or a checkout. `-DryRun` lists, `-Repo <name>` limits it to one repo; it never deletes, and it
seeds a missing `mods-config/shell.json` from its template.

```sh
cp sync.example.json sync.json          # then set each repo's "path"
pwsh -File tools/install-into-live.ps1 -DryRun
pwsh -File tools/install-into-live.ps1
```

Each mod keeps its settings in `~/.config/herdr-app/mods-config/<mod>.json`. Those files are per
machine and are not in this repo: `mods-config/` here carries one `*.example.json` for the two mods
whose settings are theirs (`floating-gif`, `herdr-media-pywal`). The brand template,
`shell.example.json`, ships with the layout that shows it, not here. A mod whose file is missing
uses its defaults.

The templates are generated from the live file by the sync tool, with the personal values reset —
edit the live `mods-config/<mod>.json` (or the example the tool falls back to in `sync.example.json`),
not the committed template. A new key a mod starts writing shows up in the template on its own.

```sh
mkdir -p ~/.config/herdr-app/mods-config
cd herdr-mods/mods-config
for f in *.example.json; do cp "$f" ~/.config/herdr-app/mods-config/"${f%.example.json}.json"; done
```

Then add whatever the layout needs. Two of these mods need a key in `keys.json`; the layout repo's
README carries the exact block:
```json
{
  "global":   { "ctrl-b": "mod.open:herdr-tui-prefix" },
  "terminal": { "ctrl-b": "mod.open:herdr-tui-prefix" },
  "mod:herdr-tui-prefix": { "ctrl-b": "herdr-tui-prefix.send-prefix" }
}
```

That takes `Ctrl+B` away from terminal programs, tmux included — same as the TUI. `Ctrl+B Ctrl+B`
still sends a literal prefix; drop `herdr-tui-prefix` if you want the key back. `keys.example.json`
carries that same block: **merge** its three keys into your own `~/.config/herdr-app/keys.json` — it
is a template and is never copied over an existing `keys.json`.

## Needs

- `JetBrainsMono Nerd Font Mono` for `shell`'s icons and text, and `OpenMono Nerd` for its `paper`
  look's brand row (without it Herdr falls back to its stock UI font).
- `python` on PATH for `media`: its dependencies are declared in `mods/media/requirements.txt` and
  installed into the Herdr home's shared `vendor/` (see `mods/media/README.md` for what the row needs
  and how it degrades without it).
- `custom-gif/` (the clips) belongs to the layout repo, not here. `floating-gif` reads
  `~/.config/herdr-app/custom-gif/`.

## Everyday keys and palette

- `Ctrl+B`, then a key: the TUI's own bindings (`?` opens the guide, `g` jumps, `r` runs a process).
- Palette: "Floating GIF: choose which clips float", "Floating GIF: hide them all",
  "Colours follow the artwork: on or off", "Colours follow the artwork: repaint now".

## Keeping this repo in step

The live Herdr home is the source of truth: edit there, commit here. The pre-commit hook runs
`tools/sync-from-live.ps1` — the one sync tool used by **every** repo — and stages **only** `mods/`,
so a stray file shows up in `git status` instead of riding along unread.

The tool is config-driven: `sync.json` lists each repo, the paths it owns, and its excludes.
That file is per machine and gitignored; `sync.example.json` is the tracked copy to copy from and
edit when your checkouts live somewhere else:

```sh
cp sync.example.json sync.json      # then set each repo's "path"
pwsh -File tools/sync-from-live.ps1 -Repo herdr-mods   # one repo
pwsh -File tools/sync-from-live.ps1 -DryRun            # list changes, copy nothing
```

With no `sync.json`, the tool falls back to `sync.example.json` and says so. Activate the hook once
per clone — `core.hooksPath` is local config, not a tracked file:

```sh
git config core.hooksPath .githooks
```

`mods-config/` in the home (each mod's own JSON settings) is personal and is never synced here.
