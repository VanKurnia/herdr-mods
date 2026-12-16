import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, props, window, updates, exec, readTextFile, watchFolder, appHome, shared, setShared, checking } from "herdr";
import { findBlock, narrow, toggleSidebar, FadeBank } from "./lib.js";
import { MEDIA, GIF, OVERLAYS, armed } from "./links.js";
import { lookOf } from "./looks.js";
import { ANIM, FOOTER, FOOT_FADE, FOOT_AT, MEDIA_FADE, SPACES_FADE, SPACES_H } from "./keys.js";

// The GIF windows are owned by their own launcher block (the invisible `gif` entry in this
// layout's `floating` array), because a window cannot hold the button that opens it — the mod
// does not exist while the windows are closed. This button only asks for the chooser, which is
// the same dialog the palette opens: pick one clip or ten, and the launcher opens a window for
// each. "Hide all" lives in the chooser, next to the list it belongs to.
function openGifChooser() {
  run("mod.open", { name: GIF.chooser });
}

// The footer's transport slot: three 26 px buttons wide, and the same width when it shows the clock, so
// swapping between the two faces moves nothing else in the row.
const TRANSPORT_W = 78;

// The brand's underline: the six swatches fastfetch prints along its bottom edge, in the theme's own
// colours (black and white are left out — they vanish on both appearances). Drawn as the three-lights
// dots a window corner wears, they sit in 6 px of a 46 px row, so they add no height and move nothing
// under them. The 2 px inset is the font's left side bearing: the row starts at the first glyph's ink,
// not at the text box's edge.
const ANSI_SWATCHES = ["ansi1", "ansi2", "ansi3", "ansi4", "ansi5", "ansi6"];
const ansiUnderline = (t) => h_flex().id("brand-ansi").h(6).ml(2).gap(8).items_center()
  .children(ANSI_SWATCHES.map((c, i) => div().id(`brand-ansi-${i}`).size(6).flex_none().rounded_full().bg(t[c] ?? t.dim)));

// The brand's text line: one height for the name, and the amount the name line and its dots hang below
// the row's centre so that the name's centre meets the logo's.
const BRAND_LINE = 20;
const BRAND_DROP = 9;

// 1:23, or 1:02:03 past the hour: the footer has room for the elapsed time only.
const clock = (seconds) => {
  const at = Math.max(0, Math.round(seconds || 0));
  const hours = Math.floor(at / 3600);
  const minutes = Math.floor((at % 3600) / 60);
  const rest = String(at % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
};

// ── The footer's height protocol ─────────────────────────────
// The footer is a panel of its own in the sidebar column: the layout gives its block
// FOOT_H + GAP px. It leaves the flow entirely while the pointer is away — the block is
// resized to 0 — so the panels above it take that height back. Nothing is left behind:
// the 5px gutter above the panel is drawn *inside* this block, which is why the block is
// FOOT_H + GAP tall rather than FOOT_H.
const FOOT_H = 32;
const GAP = 5;
// The node the resize addresses. Closed the block is 0; open it is the gutter plus the
// panel. While it is away the hover target is a list's own foot, which has taken this
// height: those parts claim it through keys.js (FOOTER), because they see the pointer and
// this copy is not alive.
const FOOT_ID = "sidebar-footer";
// `.transition()` does not tween in this build, so the fade is by the clock; one tick every
// 33ms redraws only while the 200ms is in flight.
const FADE_MS = 200;
// The media panel's resting height. A footer toggle slides the panel to and from this, and
// hands the node back to its flex weight at the end (see animStep).
const MEDIA_HEIGHT = 268;
// The spaces panel's height until the list publishes its own (SPACES_H, written by spaces.js at
// rest): the layout gives that node a flex weight, so it carries no px height of its own to read,
// and a first slide before the list has reported needs somewhere to travel from.
const SPACES_FALLBACK_H = 240;

// ── Brand config ─────────────────────────────────────────────
// The name lives in mods-config/shell.json ({"brand": {"name": "..."}}).
// The older home-root shell-config.json is still read, so a copy made
// before the move keeps working. Empty = this computer's username (else
// "Herdr"); any string pins it. Hovering the brand always reveals "Herdr".
// Edits apply live.

export default class Chrome {
  init(_props, cx) {
    this.fades = new FadeBank();
    // Whether the pointer is on the transport slot. The footer shows the elapsed time there while the
    // pointer is away and the prev / play-pause / next buttons while it is on it: one slot, two faces,
    // so the buttons cost no width when they are not wanted.
    this.transportHover = false;
    // Whether the pointer is on the brand's own row. Its buttons are drawn only then, so the top-left
    // corner stays a logo and a name until the person reaches for it, and the sidebar below never
    // makes them appear.
    this.blockHover = false;
    // The footer's own fade, and whether its block currently holds a height. Both are read
    // by the paper footer's render, and the claim itself travels through shared state: the
    // lists are what see the pointer when this block has no height to be hovered.
    this.fade = 0;
    this.footOpen = false;
    this.footHideDue = 0;
    if (props()?.part === "footer") {
      this.fadeTarget = 0;
      this.fadeFrom = 0;
      this.fadeAt = 0;
      // One clock for the whole part: the fade. It redraws only while a move is left and
      // issues no host call. Registered from init, so a reload cannot strand it.
      if (!checking()) cx.timer.every(33, (cx) => this.fadeTick(cx));
      return;
    }
    // The brand is always drawn, so it owns the clock that slides the sidebar's panel
    // heights: a part asks for a move through shared state (see requestSize), and this one
    // is what performs it. One timer per copy, never both — the footer returned above.
    if (!checking()) cx.timer.every(16, (cx) => this.animPoll(cx));
    // The brand is the only part that shows the name, so `whoami`, the config watcher
    // and the symlink probe belong to that part alone.
    this.brandUser = null; // null = resolving (shows fallback), or unresolvable
    this.brandFixed = "";
    // A check loads and draws the mod; it must not run `whoami` or ask powershell about a symlink.
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("whoami");
        const raw = (r.stdout || "").trim().split(/[\\/]/).pop();
        if (raw) this.brandUser = raw;
      } catch { /* keep fallback */ }
      cx.notify();
    });
    const home = appHome();
    const configs = `${home}/mods-config`;
    // Our own configs live in mods-config/ (the rule is in AGENTS.local.md). The
    // home-root file is still read, second: the move is one file, and a copy from
    // before it must not lose the person's name.
    const candidates = [`${configs}/shell.json`, `${home}/shell-config.json`];
    const isConfig = (path) => /(^|[\\/])(shell\.json|shell-config\.json)$/.test(path);
    const load = async (cx) => {
      let fixed = "";
      for (const path of candidates) {
        try {
          const text = await readTextFile(path);
          const cfg = text ? JSON.parse(text) : null;
          fixed = typeof cfg?.brand?.name === "string" ? cfg.brand.name : "";
          break;
        } catch { /* try the next candidate */ }
      }
      this.brandFixed = fixed;
      cx.notify();
    };
    // The config may be a symlink into a repo: watch the real folder too,
    // so edits from either side reload. Both loops filter by filename.
    const watchLoop = async (dir, cx) => {
      await load(cx);
      try {
        for (;;) {
          const changed = await watchFolder(dir);
          if (changed.some(isConfig)) await load(cx);
        }
      } catch { /* watcher ends with the copy */ }
    };
    // The home watch is recursive on Windows and macOS, so it already covers
    // mods-config/; watching that folder as well keeps the config live on the
    // platforms where it is not.
    cx.spawn(async (cx) => { await watchLoop(home, cx); });
    cx.spawn(async (cx) => { await watchLoop(configs, cx); });
    // A symlinked config points somewhere else, and an edit there changes that
    // folder, not this one. fs/promises can read files but cannot resolve a link
    // (no lstat/readlink), so only Windows — through powershell — can be asked,
    // and only when there is a config to ask about.
    cx.spawn(async (cx) => {
      const platform = window()?.platform;
      if (platform && platform !== "windows") return;
      try {
        let file = null;
        for (const path of candidates) {
          try { await readTextFile(path); file = path; break; } catch { /* next */ }
        }
        if (!file) return;
        const r = await exec("powershell", ["-NoProfile", "-Command", `(Get-Item ${JSON.stringify(file)}).Target`]);
        const target = (r.stdout || "").trim();
        if (target) {
          const dir = target.split(/[\\/]/).slice(0, -1).join("/");
          if (dir && dir !== home) await watchLoop(dir, cx);
        }
      } catch { /* not a link, or no powershell: home loop covers it */ }
    });
  }
  brandName() {
    return this.brandFixed || this.brandUser || "Herdr";
  }
  button(id, label, action, tip, tone) {
    const t = theme();
    // The default tone is a paper panel's: muted ink that darkens on hover. A part drawn on an
    // ink fill passes its own tone instead, so its label and icon stay the negative.
    const rest = tone?.rest ?? t.muted;
    const hoverBg = tone?.hoverBg ?? t.hover;
    const hoverFg = tone?.hoverFg ?? t.foreground;
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(rest).hover(s => s.bg(hoverBg).text_color(hoverFg))
      .when(Boolean(tip), el => el.tooltip(tip))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(label);
  }
  // Show: the block gains its height at once, while it is still invisible, then fades in.
  // Hide: it fades out first and only then loses its height, so the panels above take that
  // height back only once nothing is left to see.
  //
  // A layout command must never be issued from `render`: the host is mid-render then, the
  // command invalidates it, and the view answers "this view could not be re-rendered".
  // Every command below runs from a timer instead, and a final tick that issues one returns
  // without notifying. A request is a value in shared state, so a part that is not drawn at
  // the moment (the footer with no height) can still ask for a move.
  requestSize(id, from, to, hideAfter = false, refit = false) {
    this.lastReqAt = Date.now();
    // A counter, not the clock: two requests inside one millisecond are still two.
    this.reqSeq = (this.reqSeq ?? 0) + 1;
    setShared(ANIM, { id, from, to, hideAfter, refit, at: this.reqSeq });
  }

  // Current pixel height of a panel in the layout: the animated px while it is moving,
  // otherwise its resting px (or the fallback for a weight-sized block). Hidden is 0.
  currentPx(id, fallback) {
    const node = findBlock(id);
    if (!node || node.hidden) return 0;
    return typeof node.size?.px === "number" ? Math.max(0, Math.round(node.size.px)) : fallback;
  }

  // Show/hide the spaces panel: slide its height between 0 and its resting height, anchored
  // at the top, while the list fades and slides on the same 200ms clock. A click mid-move
  // reverses from the height the layout currently holds.
  toggleSpaces() {
    const id = "spaces";
    const node = findBlock(id);
    const visible = Boolean(node) && node.hidden !== true && shared(SPACES_FADE) !== 0;
    const wasHidden = !node || node.hidden === true;
    const rest = Math.max(1, Math.round(shared(SPACES_H) ?? SPACES_FALLBACK_H));
    const from = wasHidden ? 0 : this.currentPx(id, rest);
    if (visible) {
      setShared(SPACES_FADE, 0);
      this.requestSize(id, from, 0, true);
      return;
    }
    setShared(SPACES_FADE, 1);
    this.requestSize(id, from, rest, false, true);
    if (wasHidden) {
      // Put it in at zero height first, then show: otherwise the first paint after a restart
      // could flash its authored height before the first animation tick.
      run("layout.resize", { id, px: 0 });
      run("layout.show", { id });
    }
  }

  // The media panel, anchored at the footer: it grows up from 0 and comes back down to 0.
  toggleMedia() {
    const id = MEDIA.block;
    const node = findBlock(id);
    const visible = Boolean(node) && node.hidden !== true && shared(MEDIA_FADE) !== 0;
    const wasHidden = !node || node.hidden === true;
    const rest = Math.round(MEDIA_HEIGHT);
    const from = wasHidden ? 0 : this.currentPx(id, rest);
    if (visible) {
      setShared(MEDIA_FADE, 0);
      this.requestSize(id, from, 0, true);
      return;
    }
    setShared(MEDIA_FADE, 1);
    this.requestSize(id, from, rest);
    if (wasHidden) {
      run("layout.resize", { id, px: 0 });
      run("layout.show", { id });
    }
  }

  // The sidebar's panel heights, animated. The brand is the part that is always drawn, so
  // it owns the clock; the request says what and where. Both looks use it: the brand slides
  // spaces/media on the plain layout too, while the footer's own claim only runs on paper.
  animPoll(cx) {
    if (lookOf(props()).footer.silhouette) this.watchFooter();
    // A new request supersedes any move in flight; the toggle read the node's current px, so
    // a second click reverses from exactly where the last tick left it.
    const req = shared(ANIM);
    if (req?.at && req.at !== this.animAt) {
      this.animAt = req.at;
      this.lastReqAt = Date.now();
      this.slide(cx, req.id, req.from, req.to, req.hideAfter, req.refit, req.at);
      return;
    }
    if (this.anim) { this.animStep(cx); return; }
    // A panel switched from somewhere else — the palette, a key, another layout command —
    // never asked for a move, so the change is seen here instead. A recent request's own
    // toggle is ignored while its layout state catches up.
    const recent = Date.now() - (this.lastReqAt ?? 0) < 400;
    const media = findBlock(MEDIA.block);
    const mediaOn = Boolean(media) && !media.hidden;
    if (this.mediaShown !== undefined && mediaOn !== this.mediaShown && !recent) {
      if (mediaOn) {
        setShared(MEDIA_FADE, 1);
        this.lastReqAt = Date.now();
        this.slide(cx, MEDIA.block, 0, MEDIA_HEIGHT, false);
        this.mediaShown = mediaOn;
        return;
      }
      setShared(MEDIA_FADE, 0);
    }
    this.mediaShown = mediaOn;
    const spacesNode = findBlock("spaces");
    const spacesOn = Boolean(spacesNode) && !spacesNode.hidden;
    const rest = Math.max(1, Math.round(shared(SPACES_H) ?? SPACES_FALLBACK_H));
    if (this.spacesShown !== undefined && spacesOn !== this.spacesShown && !recent) {
      if (spacesOn) {
        setShared(SPACES_FADE, 1);
        this.lastReqAt = Date.now();
        this.slide(cx, "spaces", 0, rest, false, true);
        this.spacesShown = spacesOn;
        return;
      }
      setShared(SPACES_FADE, 0);
    }
    this.spacesShown = spacesOn;
  }

  // The move itself: one step a tick from the clock registered in init. `from` and `to` are
  // px, eased out over 200ms, and the last step may hide the panel.
  slide(cx, id, from, to, hideAfter, refit = false, reqAt) {
    this.anim = { id, from, to, hideAfter, refit, reqAt, at: Date.now() };
    this.animStep(cx);
  }

  animStep(cx) {
    const a = this.anim;
    if (!a) return;
    const p = Math.min(1, (Date.now() - a.at) / 200);
    const eased = 1 - (1 - p) ** 3;
    const px = Math.round(a.from + (a.to - a.from) * eased);
    a.px = px;
    run("layout.resize", { id: a.id, px });
    if (p < 1) return;
    this.anim = null;
    if (a.reqAt !== undefined && shared(ANIM)?.at === a.reqAt) setShared(ANIM, null);
    if (a.hideAfter) { run("layout.hide", { id: a.id }); return; }
    // A shown panel goes back to a flex weight once it is at its height.
    if (a.refit) run("layout.resize", { id: a.id, weight: 1 });
  }

  // The footer's open and close, decided here: the brand is always drawn, while the
  // footer's own copy is not alive until this has given it a height. The claim keeps it
  // out; a moment without the claim does not close it, because the pointer crossing from
  // the panel above to this one loses it for a frame.
  watchFooter() {
    const claim = shared(FOOTER) === true;
    if (claim && !this.footOpen) {
      this.footOpen = true;
      this.footHideDue = 0;
      setShared(FOOT_FADE, 1);
      setShared(FOOT_AT, Date.now());
      this.requestSize(FOOT_ID, 0, FOOT_H + GAP);
      return;
    }
    if (claim || !this.footOpen) { this.footHideDue = 0; return; }
    if (!this.footHideDue) { this.footHideDue = Date.now() + 160; return; }
    if (Date.now() < this.footHideDue) return;
    this.footHideDue = 0;
    this.footOpen = false;
    setShared(FOOT_FADE, 0);
    this.requestSize(FOOT_ID, FOOT_H + GAP, 0);
  }

  // The footer's opacity follows the shared target; the brand sets it.
  syncFadeTo(want) {
    if (want === (this.fadeTarget ?? this.fade)) return;
    this.fadeFrom = this.fade;
    this.fadeAt = Date.now();
    this.fadeTarget = want;
  }

  fadeTick(cx) {
    if (this.fade === this.fadeTarget) return;
    const p = Math.min(1, (Date.now() - this.fadeAt) / FADE_MS);
    this.fade = this.fadeFrom + (this.fadeTarget - this.fadeFrom) * p;
    if (p >= 1) {
      this.fade = this.fadeTarget;
      const done = this.fadeDone;
      this.fadeDone = null;
      done?.();
    }
    cx.notify();
  }

  render(cx) {
    const t = theme();
    const collapsed = narrow();
    const look = lookOf(props());
    if (props()?.part === "footer") {
      // The paper look draws the footer as a panel of its own (see paperFooter); without a
      // silhouette it is the plain row below.
      if (look.footer.silhouette) return this.paperFooter(t, collapsed, look.footer, cx);
      // The prefix mod publishes its waiting state; the badge is that state and
      // nothing else, so an idle footer says nothing about the prefix.
      const prefixArmed = armed();
      // The now-playing toggle, the gear, and the prefix badge: an accent chip
      // reading `⌥ Prefix`, right end.
      // On the rail it would crowd the gear, so the agents list's strip carries the
      // glyph alone instead (agents.js) and this row stays one gear; the
      // now-playing toggle is left out there for the same reason.
      const media = findBlock(MEDIA.block);
      const mediaOn = Boolean(media) && !media.hidden;
      // The media mod publishes what its transport draws: this footer cannot read its payload.
      const now = shared(MEDIA.state);
      const playing = mediaOn && now?.session && !now.stale;
      this.fades.to("transport", playing && this.transportHover ? 1 : 0, cx);
      const transportFade = this.fades.get("transport");
      const transport = playing
        ? h_flex().id("media-transport").relative().w(TRANSPORT_W).h(26).flex_none().items_center().justify_end().gap(0)
          // The whole slot is the hover target, clock included: moving onto the time is what reveals the
          // buttons, and leaving it is what brings the time back.
          .on_hover((on, cx) => {
            if (on === this.transportHover) return;
            this.transportHover = on;
            cx.notify();
          })
          .child(div().absolute().right(0).top(0).bottom(0).flex().items_center().opacity(1 - transportFade)
            .child(div().text_size(10).text_color(t.muted).child(clock(now.pos))))
          .child(div().absolute().right(0).top(0).bottom(0).flex().items_center().gap(0).opacity(transportFade)
            .child(this.button("media-prev", svg(MEDIA.icon("prev")).size(11), () => run(MEDIA.commands.prev)))
            .child(this.button("media-toggle", svg(MEDIA.icon(now.playing ? "pause" : "play")).size(11), () => run(MEDIA.commands.toggle)))
            .child(this.button("media-next", svg(MEDIA.icon("next")).size(11), () => run(MEDIA.commands.next))))
        : null;
      const nowPlaying = h_flex().id("media-toggle").size(28).flex_none().flex().items_center().justify_center().rounded(8)
        .text_color(mediaOn ? t.accent : t.muted).cursor_pointer()
        .tooltip(mediaOn ? "Turn the now-playing row off" : "Turn the now-playing row on")
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => this.toggleMedia())
        .child(svg(MEDIA.rowIcon).size(14));
      const floating = shared(GIF.state) === true; // absent means nothing chosen yet
      const gifButton = h_flex().id("gif-toggle").size(28).flex_none().flex().items_center().justify_center().rounded(8)
        .text_color(floating ? t.accent : t.muted).cursor_pointer()
        .tooltip(floating ? "Choose which GIFs float" : "Float GIFs from custom-gif")
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => openGifChooser())
        .child(svg(GIF.icon).size(14));
      const gear = h_flex().id("settings").size(28).flex_none().flex().items_center().justify_center().gap(4).rounded(8)        .text_color(t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(() => run("app.settings")).child(svg(`mods/shell/icons/settings.svg`).size(14))
        .when(Boolean(updates().app.ready), el => el.child(div().size(6).rounded_full().bg(t.accent)));
      const badge = div().px(7).h(18).gap(3).rounded(5)
        .flex_none().flex().items_center().justify_center()
        .text_size(10.5).font_semibold()
        .bg(t.accent).text_color(t.accent_foreground)
        .child(svg(`mods/shell/icons/option.svg`).size(11).flex_none())
        .child("Prefix");
      return v_flex().id("sidebar-footer").size_full().border_t(1).border_color(t.border).px(8).justify_center()
        .child(h_flex().w_full().items_center().gap(2)
          .when(!collapsed, el => el.child(nowPlaying))
          .when(!collapsed, el => el.child(gifButton))
          .child(gear)
          .child(div().flex_1())
          // One slot at the right end, and its contents hug that end: the clock's right edge and the last
      // button's right edge are the same pixel, so the time does not float in the middle of the space
      // the buttons need. The three buttons fill the slot exactly (3 x 26 px).
          .when(prefixArmed && !collapsed, el => el.child(badge))
          .when(Boolean(transport) && !prefixArmed && !collapsed, el => el.child(transport)));
    }
    // The brand's buttons are drawn only while the pointer is on the brand's own row: the search and
    // the sidebar toggle belong to this corner, not to the whole sidebar.
    const pointed = this.blockHover === true;
    this.fades.to("brand", pointed ? 1 : 0, cx);
    const brandFade = this.fades.get("brand");
    const macos = window()?.platform === "macos";
    // The spaces section, shown or folded away. `hidden` is the layout block's own state, so a fold
    // survives a restart and the agents section takes the height it frees.
    const spacesShown = findBlock("spaces")?.hidden !== true;
    // The brand's look comes from the layout's props().look (see looks.js), so this one row draws
    // the plain sidebar header and the paper panel's ink-fill header without either being a fork.
    const lk = look.brand;
    // A row with a logo sets the name beside it and hides the name on the rail, where the logo
    // becomes the sidebar's toggle. A row without one is the name alone: the name stays (its first
    // letter on the rail) and the buttons float over the right end, so the name never shifts aside.
    const nameOnly = !lk.logo;
    // The rail has room for one mark: the logo, which becomes the sidebar's toggle
    // while the pointer is on the brand. On macOS the traffic lights fill that row.
    // On an ink fill the buttons are the negative too, and the fill is the ink itself: hover can
    // only swap the pair, which reads as a raised stamp rather than a tinted button.
    const tone = lk.negative ? { rest: t.background, hoverBg: t.background, hoverFg: t.foreground } : undefined;
    const shownName = this.brandHover ? "Herdr" : this.brandName();
    const label = (text) => (lk.upper ? text.toUpperCase() : text);
    const name = div()
      .when(Boolean(lk.face), el => el.font_family(lk.face))
      .when(lk.weight != null, el => el.font_weight(lk.weight))
      .when(lk.weight == null, el => el.font_semibold())
      .text_size(collapsed ? lk.railSize : lk.size)
      .text_color(lk.negative ? t.background : t.foreground)
      .truncate()
      .child(nameOnly && collapsed ? label(shownName.charAt(0)) : label(shownName));
    // The name line and its dots hang lower than the row's centre, so the name's centre meets the
    // logo's centre instead of the logo being lifted to meet the text.
    const title = nameOnly ? name : h_flex().flex_1().gap(8).items_center()
      .on_hover((h, cx) => { this.brandHover = h; cx.notify(); })
      .child(svg(`mods/shell/icons/terminal.svg`).size(20).text_color(t.accent))
      .child(v_flex().flex_none().gap(3).min_w(0).mt(BRAND_DROP)
        .child(div().h(BRAND_LINE).flex().items_center().child(name))
        .when(lk.dots, el => el.child(ansiUnderline(t))));
    const buttons = [
      this.button("search", svg("mods/shell/icons/search.svg").size(15), () => run("mod.open", { name: OVERLAYS.picker }), null, tone),
      this.button("spaces-toggle", svg("mods/shell/icons/monitor.svg").size(15),
        () => this.toggleSpaces(),
        spacesShown ? "Hide the spaces section" : "Show the spaces section", tone),
      this.button("sidebar-toggle", svg("mods/shell/icons/sidebar.svg").size(15), toggleSidebar, null, tone),
    ];
    // A name-only row keeps its name on the rail until the pointer arrives, then gives it to the one
    // button that unfolds the sidebar; a logo row always keeps the logo there.
    const showName = !collapsed || (nameOnly && !pointed);
    const brandButtonsW = 3 * 26 + 2 * 4; // three 26px square buttons and their 4px gaps
    const brandGroupW = lk.gap + brandButtonsW;
    return h_flex().id("sidebar-brand").size_full().pl(collapsed ? 0 : lk.pad).pr(collapsed ? 0 : 10).items_center().text_size(lk.size)
      .when(lk.absoluteButtons, el => el.relative())
      .on_hover((on, cx) => {
        if (on === this.blockHover) return;
        this.blockHover = on;
        // A name-only row reveals the name on the row's own hover; a logo row reveals it on the
        // logo's, so the sidebar below never renames anything.
        if (nameOnly) this.brandHover = on;
        cx.notify();
      })
      .when(collapsed, el => el.justify_center())
      .when(macos && !collapsed, el => el.pl(76))
      .when(showName, el => el.child(title))
      // On the plain rail the logo crossfades into the sidebar toggle while the pointer is there.
      .when(collapsed && !nameOnly && !macos, el => el.child(
        div().relative().size(26).flex_none().flex().items_center().justify_center()
          .child(div().absolute().top(0).left(0).size(26).flex().items_center().justify_center().opacity(1 - brandFade)
            .child(svg(`mods/shell/icons/terminal.svg`).size(20).text_color(t.accent)))
          .child(div().absolute().top(0).left(0).size(26).flex().items_center().justify_center().opacity(brandFade).child(buttons[2]))))
      // On the macOS rail the traffic lights fill the row, so the `b` key unfolds it there: the plain
      // rail shows its toggle everywhere else, and a name-only one has nowhere else to put it.
      .when(pointed && collapsed && nameOnly, el => el.child(buttons[2]))
      // Floating buttons never take room in the row, so the name keeps its place when they arrive.
      .when(!collapsed && nameOnly && (pointed || brandFade > 0), el => el.child(
        div().absolute().right(8).top(0).bottom(0).flex().items_center().gap(4).opacity(brandFade).children(buttons)))
      .when(!collapsed && !nameOnly && (pointed || brandFade > 0), el => el.child(
        div().h_full().flex_none().flex().items_center().justify_end().overflow_x_hidden()
          .w(Math.round(brandGroupW * brandFade)).opacity(brandFade)
          .child(h_flex().w(brandGroupW).h_full().flex_none().items_center().justify_end().pl(lk.gap).gap(4).children(buttons))));
  }

  // The paper footer: a panel of its own, surface filled with a 2px ink border, square corners,
  // and the bright silhouette two pixels right and three down — the same make as every other
  // panel of that look. `lk` is the look's footer tokens (looks.js): the silhouette colour is
  // the only thing the styles do not agree on.
  paperFooter(t, collapsed, lk, cx) {
    // The opacity target comes from the brand, which also owns the height (see watchFooter);
    // this copy is not alive while the block has no height.
    this.syncFadeTo(shared(FOOT_FADE) === 0 ? 0 : 1);
    const floating = shared(GIF.state) === true;
    // The media panel is a block of this layout, so its button reflects that block rather
    // than a setting of its own: the same `layout.toggle` the palette and the pane menu use.
    const mediaPanel = findBlock(MEDIA.block);
    const mediaOn = Boolean(mediaPanel) && !mediaPanel.hidden;
    const now = shared(MEDIA.state);
    const playing = mediaOn && now?.session && !now.stale;
    const chip = (id, icon, tip, action, on = false, size = 24) => h_flex().id(id).size(size).flex_none().flex().items_center().justify_center()
      .text_color(on ? t.accent : t.muted).cursor_pointer().tooltip(tip)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(action).child(svg(icon).size(14));
    this.fades.to("transport", playing && this.transportHover ? 1 : 0, cx);
    const transportFade = this.fades.get("transport");
    // Right end of the row: the clock while the pointer is away, the three transport buttons
    // while it is on that slot — one slot, two faces, so the buttons cost no width when they
    // are not wanted. Both faces crossfade in the fixed slot.
    const transport = playing ? h_flex().id("media-transport").relative().w(TRANSPORT_W).h(24).flex_none().items_center().justify_end().gap(0)
      .hover((s) => s)
      .on_hover((on, cx) => {
        if (on === this.transportHover) return;
        this.transportHover = on;
        cx.notify();
      })
      .child(div().absolute().right(0).top(0).bottom(0).flex().items_center().opacity(1 - transportFade)
        .child(div().text_size(10).text_color(t.muted).child(clock(now.pos))))
      .child(div().absolute().right(0).top(0).bottom(0).flex().items_center().gap(0).opacity(transportFade)
        .child(chip("media-prev", MEDIA.icon("prev"), "Previous", () => run(MEDIA.commands.prev), false, 24))
        .child(chip("media-toggle", MEDIA.icon(now.playing ? "pause" : "play"), now.playing ? "Pause" : "Play", () => run(MEDIA.commands.toggle), false, 24))
        .child(chip("media-next", MEDIA.icon("next"), "Next", () => run(MEDIA.commands.next), false, 24)))
      : null;
    const badge = div().px(7).h(18).gap(3).rounded(5).flex_none().flex().items_center().justify_center()
      .text_size(10.5).font_semibold().bg(t.accent).text_color(t.accent_foreground)
      .child(svg("mods/shell/icons/option.svg").size(11).flex_none()).child("Prefix");
    // The panel itself, inset 2px right and 3px down inside its box so the bright silhouette
    // behind it shows as the same edge every other panel of this look has. Both the silhouette
    // and the panel take the width minus that inset: a full-width box shifted 2px right would
    // have those 2px clipped by the box's own clipping, which is why its right edge would have
    // no silhouette.
    const width = Math.max(0, (findBlock("sidebar")?.size?.px ?? 268) - 2);
    const row = h_flex().w(width).h(FOOT_H - 3).mb(3).px(8).items_center().gap(4)
      .bg(t.surface).border(2).border_color(t.border)
      .child(chip("settings", "mods/shell/icons/settings.svg", "Settings", () => run("app.settings")))
      .when(!collapsed, (el) => el.child(chip("media-toggle", MEDIA.rowIcon, mediaOn ? "Hide the media panel" : "Show the media panel",
        () => this.toggleMedia(), mediaOn)))
      .when(!collapsed, (el) => el.child(chip("gif-toggle", GIF.icon, floating ? "Choose which GIFs float" : "Float GIFs from custom-gif",
        () => run("mod.open", { name: GIF.chooser }), floating)))
      .child(div().flex_1())
      .when(!collapsed && armed() && !transport, (el) => el.child(badge))
      .when(Boolean(transport) && !collapsed && !armed(), (el) => el.child(transport));
    // Once it is out, the panel holds the claim (FOOTER) and never clears it: opening and
    // closing move this block's own edges, so a hover exit here fires on every change of
    // height and would close what had just opened. It is cleared from the places that know
    // the pointer has left for real: the lists (pointer above the footer's band) and the tab
    // bar (pointer past the sidebar's right edge).
    const hold = () => { if (shared(FOOTER) !== true) setShared(FOOTER, true); };
    // Leaving the panel closes it, from any direction — up into the list above it included.
    // The 400ms grace covers the opening slide, whose own height changes make hover wobble.
    const release = (on) => {
      if (on) { hold(); return; }
      if (Date.now() - (shared(FOOT_AT) ?? 0) < 400) return;
      if (shared(FOOTER) === true) setShared(FOOTER, false);
    };
    return v_flex().id("panel-footer").size_full()
      .hover((s) => s)
      .on_hover(release)
      .on_mouse_move(hold)
      // Gutter first, then the panel in whatever height is left: closed, that is zero, so
      // nothing of the panel shows and the gutter is all the pointer sees.
      .child(div().h(GAP).flex_none())
      .child(div().relative().flex_1().min_h(0).w_full().overflow_hidden().opacity(this.fade)
        .child(div().absolute().left(2).top(3).w(width).h(FOOT_H - 3).bg(lk.silhouette))
        .child(row));
  }
}
