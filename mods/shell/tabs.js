// The tab bar: flat tabs, drag to reorder, and the + and window buttons, which are
// drawn only while the pointer is on the bar. No per-tab X (close with ctrl-shift-w
// or the right-click menu) and no Files/Changes toggles: this layout's panel toggle
// lives on the pane header instead (this mod's pane part, pi panes only).

import { div, svg, image, PathBuilder, Background } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, agents, run, openOverlay, theme, window, layout, settings, focused, appHome, exec, watchFolder, checking } from "herdr";
import { hidden, park, sidebar, toggleSidebar } from "./lib.js";
import { OVERLAYS } from "./links.js";
// Which agents' session logs this bar can read, and where each keeps them: `config.json` in this
// mod's folder, defaulting to pi and pig.
import { sessionTable, sessionsFor } from "./sessions.js";

const FLOOR = 60; // tok/s the box always spans, so a quiet stretch does not fill it
const SETTLE_MS = 600; // writes arrive in bursts; a burst is one message

// The bar's span is time, not messages: a point per finished message slid a slot every few seconds
// during a turn, several at once when a burst landed, and re-spaced the whole line on every arrival.
// One point per BUCKET_MS instead, so the band advances one slot at a fixed rate however messages
// fall — a little over three minutes across the bar.
const SLOTS = 60;
const BUCKET_MS = 3333;
// Drawn this many slices wider than the bar, to the right: new data is drawn where it cannot be seen
// and drifts in, rather than appearing at the edge.
const LEAD = 2;
const SLICES = SLOTS + LEAD; // the band's points: what the bar shows, plus the lead
// The slide is drawn by hand: the curve is geometry, and the compositor cannot interpolate between two
// of its shapes. Each frame repaints the whole window, so the step is set to land under a pixel.
const GLIDE_MS = 33;
// `.transition()` does not tween in this build, so fades run on a 16ms clock while in flight.
const FADE_MS = 200;
const FADE_STEP = 16;
const TOOL_W = 42; // a square tab-bar button at the layout's 42px bar height

// A step rather than the sample's own maximum: the box keeps its scale while a message arrives, so
// two moments in the same session can be compared by eye.
const scaleFor = (values) => Math.max(FLOOR, Math.ceil((Math.max(...values) * 1.1) / 20) * 20);

// Fritsch-Carlson tangents, clamped so no segment leaves the interval between its own endpoints.
const tangents = (v) => {
  const n = v.length;
  if (n < 2) return v.map(() => 0);
  const d = [];
  for (let i = 0; i < n - 1; i++) d.push(v[i + 1] - v[i]);
  const m = [d[0]];
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      m[i] = k * a * d[i];
      m[i + 1] = k * b * d[i];
    }
  }
  return m;
};

// Each slice is one message's average held for its span, so the raw series is a staircase. Weighted
// across its neighbours the step reads as the turn it describes; the area is what the kernel keeps.
const NEIGHBOURS = [1, 2, 3, 2, 1];
const smooth = (values) => {
  const mid = (NEIGHBOURS.length - 1) / 2;
  return values.map((_, i) => {
    let sum = 0, used = 0;
    for (let k = 0; k < NEIGHBOURS.length; k++) {
      const j = i + k - mid;
      if (j < 0 || j >= values.length) continue;
      sum += values[j] * NEIGHBOURS[k];
      used += NEIGHBOURS[k];
    }
    return sum / used;
  });
};

// Drawn, not stacked: a monotone cubic through the rates, so the renderer anti-aliases a line instead
// of stair-stepping a column of rectangles. Every point is one slice of the same width, so the curve
// is one unbroken line: a quiet slice is a real zero, not a hole.
const waveShape = (values, peak) => {
  const n = values.length;
  // A fixed slot width, anchored at the band's right edge: a new slice arrives beyond it and every
  // older one keeps its place, so the band slides as one piece.
  const slotPct = 100 / (SLICES - 1);
  const x = (i) => 100 - (n - 1 - i) * slotPct;
  // The stroke is centred on the curve: half of it falls outside the box at 0 % or 100 %, so the
  // curve keeps a stroke's width off both edges.
  const y = (v) => 97 - (v / peak) * 94;
  const m = tangents(values);
  const xs = values.map((_, i) => x(i));
  const step = (b, k) => {
    const a = xs[k], d = xs[k + 1];
    return b.cubic_bezier_to(
      `${d}%`, `${y(values[k + 1])}%`,
      `${(a + (d - a) / 3).toFixed(3)}%`, `${y(values[k] + m[k] / 3)}%`,
      `${(d - (d - a) / 3).toFixed(3)}%`, `${y(values[k + 1] - m[k + 1] / 3)}%`,
    );
  };
  let line = PathBuilder.stroke(2).move_to(`${xs[0]}%`, `${y(values[0])}%`);
  let body = PathBuilder.fill().move_to(`${xs[0]}%`, `${y(values[0])}%`);
  for (let k = 1; k < n; k++) {
    line = step(line, k - 1);
    body = step(body, k - 1);
  }
  // The body runs to the box's floor, so the fade has the whole height to work over.
  body = body.line_to(`${xs[n - 1]}%`, "100%").line_to(`${xs[0]}%`, "100%").close();
  return { line: line.build(), body: body.build() };
};

export default class Tabs {
  init(_props, cx) {
    this.pressed = null;
    // Per-tab open/close slide+fade: measured natural width, 0..1 progress, and the last
    // snapshot of a tab that closed (so it can finish sliding out). A space switch snaps.
    this.tabW = new Map();
    this.tabAnim = new Map(); // id -> { o, from, to, at, waiting? }
    this.tabSnap = new Map(); // id -> { c, program, name } for live and closing tabs
    this.tabOrder = [];
    this.tabSpace = undefined;
    this.tabTimer = null;
    this.onBar = false; // the pointer is on the tab bar, so its buttons fade in
    this.barTools = false; // the buttons stay mounted while fading in or out
    this.toolsFade = 0; // 0..1 button opacity and width
    this.toolsFadeTimer = null;
    this.waveFade = 0; // 0..1 token-wave visibility
    this.waveFadeTimer = null;
    this.waveMix = 1; // 0..1 crossfade between the previous and current wave shape
    this.waveMixTimer = null;
    this.waveShape = null;
    this.waveOld = null;
    this.follows = false; // the focused terminal is a Pi/PiG agent, whose session the wave reads
    // Per agent, so a tab switch returns to that agent's history and scale. `pending` holds slices
    // read but not yet drawn, because the bar takes one per slot; `peak` only grows, or every point
    // the eye follows re-scales when one slice leaves the band. `view` is the record being drawn.
    this.waves = new Map();
    this.view = null;
    this.slotAt = 0; // when the current slot began: one band, one clock, whatever it shows
    // A wheel gesture's progress: how far it has moved, how many tabs it already stepped, and when
    // it last stepped (ms). Shared by every event of one flick.
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.waveW = 0; // the box's width in px, measured after layout
    // Follow the agent that has the keyboard, if `config.json` lists its program: such a session
    // log gains an entry per message, so a watch brings each new rate; the slow beat is for telling
    // one agent from another — a watch cannot say that the person switched, so without it the old
    // rates would sit there.
    // The slide's clock. Driven by arrivals the window lurches; driven by a clock it creeps, a
    // fraction of a slot per frame, and a silence still advances, so a quiet agent leaves the bar
    // behind rather than freezing it.
    if (!checking()) cx.timer.every(GLIDE_MS, (cx) => this.glide(cx));
    if (!checking()) cx.spawn(async (cx) => {
      let key = null, watch = null, fresh = true;
      for (;;) {
        const agent = agents().find((a) => a.focused) ?? null;
        const cwd = agent ? focused()?.cwd ?? null : null;
        // The wave is a configured agent's or it is nothing: another agent in the same folder
        // (opencode beside pi, say) has no log here, and pi's last run is not its rate.
        const dir = agent && cwd ? sessionsFor(await sessionTable(), agent.program?.name, cwd) : null;
        const follows = Boolean(dir);
        const next = follows ? `${agent.address}|${dir}|${cwd}` : null;
        if (next !== key) {
          key = next;
          this.follows = follows;
          if (follows) this.view = this.waveFor(agent.address);
          // Safe after settlement, so a watch that already answered needs no guard.
          watch?.cancel();
          watch = null;
          fresh = true;
          cx.notify();
        }
        if (!key) {
          await park(cx, 2000);
          continue;
        }
        // Armed before the read, so a write that lands while speedtail runs is still seen.
        if (!watch) {
          try {
            watch = watchFolder(dir);
          } catch {
            watch = null; // no session in this folder yet: the beat retries
          }
        }
        // A read that could not happen (no folder yet, no node) is retried on the next beat:
        // nothing else would wake it, and the reason may be temporary.
        if (fresh) fresh = !(await this.tail(dir));
        const changed = watch
          ? await Promise.race([watch.then(() => true, () => true), park(cx, 1500).then(() => false)])
          : await park(cx, 1500).then(() => false);
        if (changed) {
          watch = null;
          fresh = true;
          await park(cx, SETTLE_MS); // let the rest of the burst land before reading it
        }
      }
    });
  }

  // The session's rates as tokens per second, in even slices of time, from pi's own numbers: queued,
  // not drawn, because the bar shows one slice per slot. Whether the read could happen at all is the
  // caller's to retry.
  async tail(dir) {
    const view = this.view;
    if (!view) return false;
    let rows;
    try {
      rows = JSON.parse((await exec("node", [`${appHome()}/mods/shell/speedtail.js`, `--dir=${dir}`, "--n=400"], { timeout: 8000 })).stdout);
    } catch {
      return false; // no node, no session in this folder yet, or a body cut short
    }
    // A message's tokens belong to the time it took, not to the moment it ended: pi stamps the entry
    // with the finish, so bucketing by that alone banks a whole turn in one slot and draws a flat line
    // under real work. Each slice takes the share of the message it spans, and no share reaches back
    // past the newest slice already drawn.
    const seen = view.seenKey;
    const oldest = seen === null ? 0 : seen + 1;
    const slices = new Map();
    for (const [at, tokens, ms] of rows) {
      const from = Math.max(at - ms, oldest * BUCKET_MS);
      for (let k = Math.floor(from / BUCKET_MS); k <= Math.floor(at / BUCKET_MS); k++) {
        const b0 = k * BUCKET_MS;
        const overlap = Math.min(at, b0 + BUCKET_MS) - Math.max(from, b0);
        if (overlap <= 0) continue;
        const slice = slices.get(k) ?? { tokens: 0, ms: 0 };
        slice.tokens += (tokens * overlap) / ms;
        slice.ms += overlap;
        slices.set(k, slice);
      }
    }
    // Only what has not been queued yet: a re-read of the same log must not slide out of step.
    const keys = [...slices.keys()].sort((a, b) => a - b);
    const fresh = seen === null ? keys.slice(-SLICES) : keys.filter((k) => k > seen);
    if (!fresh.length) return true;
    view.seenKey = fresh[fresh.length - 1];
    const rates = fresh.map((k) => { const s = slices.get(k); return Math.round(s.tokens / (s.ms / 1000)); });
    view.peak = Math.max(view.peak, scaleFor(rates));
    for (const rate of rates) view.pending.push(rate);
    return true;
  }

  // The record for one agent, made on first sight. The oldest goes when the map is full:
  // agents come and go all day, and a closed one's history is worth nothing.
  waveFor(address) {
    let wave = this.waves.get(address);
    if (!wave) {
      if (this.waves.size >= 8) this.waves.delete(this.waves.keys().next().value);
      wave = { speed: [], pending: [], seenKey: null, peak: 0, held: null, key: null };
      this.waves.set(address, wave);
    }
    return wave;
  }

  // The slide's clock: one slot every BUCKET_MS, a whole slice promoted each time and a silent one
  // when the queue is empty, so the band moves with time rather than with arrivals and a quiet agent
  // leaves the bar behind instead of freezing it. The data shifts and the phase returns to zero in the
  // same frame, so the band never jumps.
  glide(cx) {
    // Hidden or minimized: the slide would repaint a window nobody can see, and the wall-clock
    // catch-up would jump the band anyway. Stop the clock so it resumes in phase.
    if (hidden()) {
      this.slotAt = 0;
      return;
    }
    const view = this.view;
    if (!view) return;
    if (!view.speed.length && !view.pending.length) return; // nothing followed: nothing to draw
    // A band scrolled down to the floor is a flat line: sliding it changes no pixel, so the clock stops
    // instead of redrawing the window over an identical picture. Clearing slotAt restarts the clock in
    // phase on the next slice rather than advancing a slot for every one that went by.
    if (!view.pending.length && view.speed.every((v) => !v)) {
      this.slotAt = 0;
      return;
    }
    const now = Date.now();
    if (!this.slotAt) this.slotAt = now;
    // A band with nothing drawn yet fills at once: filling it over a quarter of an hour would show an
    // empty graph for the session it describes.
    if (!view.speed.length) view.speed = view.pending.splice(0, SLICES);
    // A backlog wider than the band is a resume, not history: show the newest slices, drop the rest
    // and restart the clock. Kept slices would arrive after newer ones, so time would run backwards.
    if (view.pending.length >= SLICES) {
      view.speed = view.pending.splice(-SLICES);
      view.pending.length = 0;
      this.slotAt = now;
    } else {
      while (now - this.slotAt >= BUCKET_MS) {
        this.slotAt += BUCKET_MS;
        // Drain against a small divisor, so a backlog reaches the present in a handful of slots
        // while a single slice still takes exactly one.
        const step = Math.max(1, Math.ceil(view.pending.length / 3));
        for (let k = 0; k < step; k++) view.speed.push(view.pending.length ? view.pending.shift() : 0);
        while (view.speed.length > SLICES) view.speed.shift();
      }
    }
    cx.notify();
  }

  // One tab per wheel notch. A touchpad or a smooth-scrolling mouse sends many small events per
  // gesture: a short swipe or one smoothed notch (about 25 px) switches one tab, a longer swipe
  // keeps going a tab per 60 px, at most one every 100 ms so each one shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // Fade one numeric field to its target on the clock; the timer only runs while the 200ms move is in flight.
  fadeTo(field, target, cx, { force = false, done } = {}) {
    if (checking() || !cx) return;
    const targetField = `${field}Target`;
    if (!force && this[targetField] === target) return;
    this[targetField] = target;
    const timerField = `${field}Timer`;
    this[timerField]?.cancel();
    const from = this[field] ?? 0;
    if (from === target) {
      this[field] = target;
      this[timerField] = null;
      done?.(cx);
      return;
    }
    const at = Date.now();
    this[timerField] = cx.timer.every(FADE_STEP, (cx) => {
      const p = Math.min(1, (Date.now() - at) / FADE_MS);
      this[field] = from + (target - from) * p;
      if (p >= 1) {
        this[field] = target;
        this[timerField]?.cancel();
        this[timerField] = null;
        done?.(cx);
      }
      cx.notify();
    });
  }

  measureTab(id, size, cx) {
    const w = Math.round(size.width / settings().zoom);
    if (w > 0 && this.tabW.get(id) !== w) {
      this.tabW.set(id, w);
      cx.notify();
    }
    const e = this.tabAnim.get(id);
    if (e?.waiting && w > 0) {
      e.waiting = false;
      e.o = 0;
      e.from = 0;
      e.to = 1;
      e.at = Date.now();
      this.startTabTimer(cx);
    }
  }

  startTabTimer(cx) {
    if (this.tabTimer || checking() || !cx) return;
    this.tabTimer = cx.timer.every(FADE_STEP, (cx) => this.tabTick(cx));
  }

  dropTab(id) {
    this.tabAnim.delete(id);
    this.tabW.delete(id);
    this.tabSnap.delete(id);
  }

  tabTick(cx) {
    const now = Date.now();
    let active = false;
    let changed = false;
    for (const [id, e] of [...this.tabAnim]) {
      if (!e.at || e.o === e.to) continue;
      const p = Math.min(1, (now - e.at) / FADE_MS);
      const eased = 1 - (1 - p) ** 3;
      e.o = p >= 1 ? e.to : e.from + (e.to - e.from) * eased;
      changed = true;
      if (p >= 1) {
        if (e.to === 0) this.dropTab(id);
        continue;
      }
      active = true;
    }
    if (changed) cx.notify();
    if (!active) {
      this.tabTimer?.cancel();
      this.tabTimer = null;
    }
  }

  // The pointer arriving on the bar, or leaving it.
  hover(on, cx) {
    if (on === this.onBar) return;
    this.onBar = on;
    if (on) this.barTools = true;
    this.fadeTo("toolsFade", on ? 1 : 0, cx, {
      done: (cx) => {
        if (!this.onBar) {
          this.barTools = false;
          cx.notify();
        }
      },
    });
    cx.notify();
  }

  render(cx) {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    // The active tab can change without the bar moving. Its id and its index are both compared:
    // a space switch can change one without the other.
    const active = shown.findIndex((c) => c.active);
    const ps = panes();
    const spaceId = space?.id ?? null;
    const liveIds = new Set(shown.map((c) => c.id));
    const infoOf = (c) => {
      const program = ps.find(p => p.tab === c.id && p.program?.agent)?.program ?? ps.find(p => p.tab === c.id)?.program;
      const name = /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name;
      return { c, program, name };
    };
    // Seed a space's tabs at rest; a new tab enters from zero width and a closed one keeps
    // its last snapshot as a shrinking, fading ghost until the clock finishes it.
    if (spaceId !== this.tabSpace) {
      this.tabSpace = spaceId;
      this.tabOrder = shown.map((c) => c.id);
      this.tabSnap.clear();
      this.tabAnim.clear();
      this.tabW.clear();
      this.tabTimer?.cancel();
      this.tabTimer = null;
      for (const c of shown) {
        this.tabSnap.set(c.id, infoOf(c));
        this.tabAnim.set(c.id, { o: 1, from: 1, to: 1, at: 0 });
      }
    } else {
      const prevOrder = [...this.tabOrder];
      for (const c of shown) this.tabSnap.set(c.id, infoOf(c));
      for (const c of shown) {
        if (!prevOrder.includes(c.id)) {
          this.tabAnim.set(c.id, { o: 0, from: 0, to: 1, at: 0, waiting: true });
          continue;
        }
        const e = this.tabAnim.get(c.id);
        if (!e) this.tabAnim.set(c.id, { o: 1, from: 1, to: 1, at: 0 });
        else if (e.to === 0) {
          e.from = e.o;
          e.to = 1;
          e.at = Date.now();
          e.waiting = false;
          this.startTabTimer(cx);
        }
      }
      for (const id of prevOrder) {
        if (liveIds.has(id)) continue;
        const e = this.tabAnim.get(id);
        if (!e || e.to === 0) continue;
        e.from = e.o;
        e.to = 0;
        e.at = Date.now();
        e.waiting = false;
        this.startTabTimer(cx);
      }
      const ghosts = prevOrder.map((id, i) => ({ id, i })).filter((g) => !liveIds.has(g.id) && this.tabAnim.has(g.id));
      const nextOrder = shown.map((c) => c.id);
      for (const g of ghosts) nextOrder.splice(Math.min(g.i, nextOrder.length), 0, g.id);
      this.tabOrder = nextOrder;
    }
    // Square hover blocks, full bar height, like the tabs beside them: the width
    // follows the height, so the block stays square whatever the bar's height is.
    const button = (id, label, action) => div().id(id).aspect_square().h_full().flex_none().flex().items_center().justify_center().text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(label);
    const tool = (id, label, action, atEnd = false) => div().id(`tool-${id}`).h_full().flex_none().flex().items_center()
      .when(atEnd, el => el.justify_end())
      .w(Math.round(TOOL_W * this.toolsFade)).overflow_hidden().opacity(this.toolsFade)
      .child(button(id, label, action));
    const item = (info, i, ghost) => {
      const { c, program, name } = info;
      // Only the bottom edge is emphasised: every tab reserves the same 2px, transparent
      // while idle, so switching never moves a label.
      const tabNode = h_flex().id(`tab-${c.id}`).h_full().px(10).gap(7).items_center().flex_none().text_size(12.8)
        .border_b(2).border_color(c.active ? t.accent : "#00000000")
        .bg(c.active ? t.raised : "#00000000").text_color(c.active ? t.foreground : t.muted)
        .on_size_change((size, cx) => this.measureTab(c.id, size, cx))
        .when(!ghost, (el) => el
          .hover(s => s.bg(t.hover))
          .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
          .on_mouse_up("left", () => {
            const from = this.pressed; this.pressed = null;
            if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
            else run("tab.select", { id: c.id });
          })
          .on_mouse_down("right", () => openOverlay({ mod: OVERLAYS.tabMenu, kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } })))
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/shell/icons/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])));
      const anim = this.tabAnim.get(c.id);
      const o = anim ? anim.o : 1;
      const fullW = this.tabW.get(c.id);
      if (!ghost && anim?.waiting) {
        return div().id(`tab-slot-${c.id}`).h_full().flex_none().flex().items_center().overflow_x_hidden().w(0).opacity(0).child(tabNode);
      }
      if (fullW === undefined) return ghost ? null : tabNode;
      return div().id(`tab-slot-${c.id}`).h_full().flex_none().flex().items_center().overflow_x_hidden()
        .w(Math.max(0, Math.round(fullW * o))).opacity(o).child(tabNode);
    };
    const w = window(), bar = sidebar(), lights = layout()?.traffic_lights;
    // macOS draws its traffic lights over the bar, so the tabs leave them room.
    // Elsewhere the first tab starts at the sidebar's edge: no gap to the left.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && lights
      ? Math.max(10, (lights[0] + 64) / settings().zoom - (bar?.hidden ? 0 : bar?.size?.px ?? 0))
      : 0;
    // Windows draws its own style of X; everywhere else the flat one.
    const closeIcon = w?.platform === "windows"
      ? svg("mods/shell/icons/win-close.svg").size(16)
      : svg("mods/shell/icons/close.svg").size(13);
    // No fill of its own, so the layout's backdrop shows through; only the active tab
    // and the hovered one are painted. No bottom border and no right padding: the
    // active tab's edge meets the pane's focus hairline, and the window button meets
    // the window's edge. Buttons appear only while the pointer is on the bar, and the
    // id is what makes it hoverable at all — pointer state is tracked per element id.
    // The tabs are laid out in a row of their own, so the wave starts exactly where the last one
    // ends: an overflow scroll area here would stretch its children to its own width, which fed a
    // wrong width back into whatever was measured from them. Overflowing tabs are clipped instead
    // (the bar hides its overflow) and the wheel still steps through them.
    const view = this.view;
    const rates = view?.speed ?? [];
    // The band is drawn only while the pointer is away from the bar and a session is behind it; it
    // keeps the last shape while fading out, and crossfades to a newly computed shape over 200ms.
    const live = this.follows && rates.length >= 2;
    if (live) {
      const key = `${view.peak}|${rates.join(",")}`;
      if (key !== view.key) {
        view.key = key;
        view.held = waveShape(smooth(rates), view.peak);
      }
    }
    const current = live ? view?.held ?? null : null;
    if (current && current !== this.waveShape) {
      if (this.waveShape && this.waveFade > 0) {
        this.waveOld = this.waveShape;
        this.waveMix = 0;
        this.fadeTo("waveMix", 1, cx, { force: true, done: () => { this.waveOld = null; } });
      } else {
        this.waveOld = null;
        this.waveMix = 1;
      }
      this.waveShape = current;
    }
    const shape = this.waveShape;
    // `window` here is the gpui window the mod draws into, not the app's window data (imported as
    // `window` from herdr above), so it is reached through globalThis.
    const paint = globalThis.window;
    // The band sits (LEAD + phase) slots to the left of the box, which is what slides it; the box
    // clips the part that has not come into view. SLOTS - 1 slots of travel is what sets a slot's
    // width in px.
    const slot = this.waveW / (SLOTS - 1);
    const phase = this.slotAt ? Math.min(1, (Date.now() - this.slotAt) / BUCKET_MS) : 0;
    const lit = live && !this.onBar && this.waveW > 0;
    this.fadeTo("waveFade", lit ? 1 : 0, cx);
    const band = (s, opacity, id) => div().id(id).absolute().top(3).bottom(0).left(-(LEAD + phase) * slot).w((SLICES - 1) * slot)
      .opacity(opacity)
      .child(paint.paint_path(s.body, Background.linear_gradient(180, `${t.accent}99`, `${t.accent}00`))
        .absolute().top(0).left(0).right(0).bottom(0))
      .child(paint.paint_path(s.line, t.accent).absolute().top(0).left(0).right(0).bottom(0));
    const wave = shape
      ? div().id("tab-speed").relative().flex_1().min_w(0).h_full().overflow_hidden()
        .opacity(this.waveFade)
        .on_size_change((size, cx) => { if (size.width !== this.waveW) { this.waveW = size.width; cx.notify(); } })
        .when(live, el => el.tooltip(`Tokens per second, ${Math.round((rates.length * BUCKET_MS) / 60000)} min · best ${Math.round(Math.max(...rates))} · scale ${view.peak}`))
        .when(Boolean(this.waveOld), el => el.child(band(this.waveOld, 1 - this.waveMix, "tab-wave-old")))
        .child(band(shape, this.waveOld ? this.waveMix : 1, "tab-wave"))
      : null;
    return h_flex().id("tab-bar").size_full().min_w(0).pl(lightsPadding).items_center().overflow_hidden()
      .on_hover((on, cx) => this.hover(on, cx))
      .on_mouse_up("left", () => { this.pressed = null; })
      // A drag can end anywhere; only a release inside the bar clears the press, so the next move
      // that reports nothing held finishes the job. Passive: it cannot disturb the release itself.
      .on_window_mouse_move((e) => { if (e.pressed_button !== "left") this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .when(Boolean(bar?.hidden), (el) => el.child(button("restore-sidebar", svg("mods/shell/icons/sidebar.svg").size(15), toggleSidebar)))
      .child(h_flex().id("tab-strip").flex_none().h_full().items_center()
        .children(this.tabOrder.flatMap((id) => {
          const info = this.tabSnap.get(id);
          if (!info) return [];
          const ghost = !liveIds.has(id);
          const i = ghost ? -1 : shown.findIndex((c) => c.id === id);
          const node = item(info, i, ghost);
          return node ? [node] : [];
        })))
      .when(this.barTools, el => el.child(tool("tab-new", "+", () => openOverlay({ mod: OVERLAYS.newTab, kind: "popup", width: 250, height: 512 }))))
      .child(wave ?? div().flex_1())
      .when(this.barTools && Boolean(w?.buttons), el => el.child(tool("close-window", closeIcon, () => run("window.close"), true)));
  }
}
