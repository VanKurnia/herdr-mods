// Agents as cards: a space-coloured spine, then the program's mark, the agent's name and
// its state. Sections fold; a parent takes its most urgent sub-agent's place.
// A viewed done agent stays in Done until left. A row can also be given a name here,
// which wins over what the agent calls itself.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, InputState, Input } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, settings, layoutOptions, checking } from "herdr";
import { hidden, narrow, icon, menuCard, spaceColors, spaceFill, sectionTitle, treeLines, findBlock, FadeBank } from "./lib.js";
import { armed } from "./links.js";
import { lookOf } from "./looks.js";
import { FOOTER } from "./keys.js";

// Drops the status glyph, spinner and separator an agent puts before its title, and Codex's
// `[ ! ]` mark; stops at an opening bracket so a bracketed title keeps it, and keeps a
// leading emoji unless it is a known status mark.
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

// The pane whose title speaks for a tab: its agent, else the focused one, else the first.
function lead(mine) {
  return mine.find(p => p.program?.agent) ?? mine.find(p => p.focused) ?? mine[0];
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // `clean` would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return tab.name === prog && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as blocked, never
// done - it reports to its parent, and the parent's done is the news. One with a pane is in
// agents() too and keeps its own status.
const kidStatus = (k, listed) => {
  const s = listed.get(k.address);
  if (s) return s;
  return k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status;
};
// A helper's done is its own row's news: it doesn't pull a working parent out of Working.
const kidRank = (k, listed) => {
  const s = kidStatus(k, listed);
  return RANK[s === "done" ? "idle" : s] ?? 0;
};
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];

// Names given to agents here, by address: what an agent calls itself changes as it works, a name
// does not. Shared, so the list, its menus and the dialog read the same ones.
const names = () => shared("agents.names") ?? {};
const setName = (address, name) => {
  const next = { ...names() };
  if (name) next[address] = name;
  else delete next[address];
  setShared("agents.names", next);
};
const helperChoices = () => {
  try {
    const value = JSON.parse(localStorage.getItem("agents.helpers") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
};
const setHelperFolded = (address, folded) =>
  localStorage.setItem("agents.helpers", JSON.stringify({ ...helperChoices(), [address]: folded }));
// What an agent calls itself: its terminal's title, else what its tab or terminal carries.
const ownTitle = (address) => {
  const a = agents().find((k) => k.address === address);
  const term = terminals().find((k) => k.address === address);
  return a?.title || a?.tab_name || term?.name || term?.template || address;
};
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
// The card highlights move at half the fade bank's usual pace, so a pointer crossing rows and the
// active mark moving between cards read as a slide rather than a snap.
const SLIDE_MS = 400;
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// A space's spine: the bar that says which space a row belongs to, on every row of it.
const spineBar = (color, strength) =>
  div().w(3).h_full().flex_none().opacity(strength).bg(color);

export default class Agents {
  init(_props, cx) {
    // Every menu, and the name dialog, open as their own copy: keys need a focus handle.
    const menu = props()?.menu;
    if (menu) {
      this.handle = cx.focus_handle();
      if (menu === "name") {
        this.input = InputState.new({ placeholder: "its own title", value: props().name ?? "" });
        this.input.on("submit", () => this.commit());
        // A popup lays out after its view is built, which can take the keyboard back.
        cx.timer.after(600, () => this.input.focus());
        return;
      }
      this.menuAt = 0;
      this.handle.focus();
      return;
    }
    this.folded = new Set();
    this.scroll = ScrollHandle.new();
    this.scrolled = null; // the row last revealed
    // Whether this look takes part in the footer's height protocol (looks.js `fadeSpaces`, and
    // the clock in chrome.js): the one that draws each panel as a card of its own slides it away
    // when the pointer leaves, and this section is what sees the pointer over the strip the
    // footer leaves behind. The plain look's footer is a row of the layout, always there, so
    // nothing here claims or releases it. Read once per render; this is the default until then.
    this.paper = false;
    this.listH = 0;
    // The two surfaces that can hold the pointer over the footer's area. Kept apart because
    // moving from one to the other releases one before the other takes over: a single flag
    // would be cleared on the way.
    this.inListFoot = false;
    this.inStrip = false;
    this.headHover = false; // the pointer on the section's own header
    // The surfaces the pointer can be on inside this section, each reporting its own hover; the
    // header's sort button shows while any of them holds it. See pointAt().
    this.pointed_on = { section: false, header: false, list: false };
    this.fades = new FadeBank();
    this.rowW = 0; // measured agent card width (logical px), for the active highlight slide
    // Each agent's last state and when it changed (ms), kept across restarts. A damaged value is
    // dropped rather than thrown: losing the ages is cheap, losing the list is not.
    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    // Pins used to live here; `adoptPins` hands them to the terminals that still exist.
    try { this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]"); } catch { this.pendingPins = []; }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    // Ages are re-drawn on a tick; a window nobody is presenting has nothing to age.
    cx.timer.every(30000, (cx) => {
      if (hidden()) return;
      cx.notify();
    });
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
    const choices = helperChoices();
    const stale = Object.keys(choices).filter((k) => !listed.has(k) && !(k in this.changed));
    if (stale.length) {
      for (const k of stale) delete choices[k];
      localStorage.setItem("agents.helpers", JSON.stringify(choices));
    }
  }

  // One-time: the pin list used to be this mod's own. Each pin becomes the terminal's
  // (`terminal.pin`), so every Herdr client sees it and it ends with the terminal. A pin
  // whose terminal isn't listed yet stays in the key and is retried on the next render.
  adoptPins(all) {
    if (!this.pendingPins.length) return;
    const live = new Set(all.filter((k) => k.state === "live").map((k) => k.address));
    for (const address of this.pendingPins) if (live.has(address)) run("terminal.pin", { terminal: address, pinned: true });
    this.pendingPins = this.pendingPins.filter((address) => !live.has(address));
    if (this.pendingPins.length) localStorage.setItem("pins", JSON.stringify(this.pendingPins));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  // Looking at a done agent makes it idle; it stays with Done until you leave
  // it rather than drop away under you. Any other change moves it at once.
  hold(list) {
    const cur = list.find((a) => a.focused);
    const same = cur && cur.address === this.held?.address;
    // Arriving, or any change but done turning idle, sets what it was.
    if (!same || cur.status !== "idle") this.held = cur ? { address: cur.address, rank: RANK[cur.status] ?? 0 } : null;
  }

  rank(a) {
    const sawDone = a.address === this.held?.address && this.held.rank === RANK.done && a.status === "idle";
    return sawDone ? RANK.done : RANK[a.status] ?? 0;
  }

  // A menu popup: a title, rows, ↑/↓ then Enter, Esc to close. The sort menu and
  // a row's menu are the same shape; the shipped `menu` mod knows panes, tabs and
  // spaces only, so the agents list draws its own.
  popup(t, title, rows, onPick) {
    return menuCard(t, { handle: this.handle, title, rows, at: this.menuAt, onMove: (n) => (this.menuAt = n), onPick });
  }

  sortMenu(t) {
    const rows = SORTS.map((s) => ({ label: s.label, icon: s.icon, checked: s.id === sortOf().id }));
    return this.popup(t, "Sort agents", rows, (i) => {
      setShared("agents.sort", SORTS[i].id);
      closeOverlay(props().overlay);
    });
  }

  // Right-click on an agent or sub-agent row: the same popup either way.
  menu(address) {
    openOverlay({ mod: "shell", kind: "popup", width: 220, props: { menu: "row", address } });
  }

  // One row's options, shaped like the tab bar's menu. A name beats what the agent calls itself.
  agentMenu(t) {
    const addr = props()?.address;
    const name = names()[addr];
    const a = agents().find((k) => k.address === addr);
    const rows = [];
    if (a) rows.push({ label: "Focus", icon: "terminal", command: "pane.focus", args: { pane: a.pane } });
    rows.push({ label: "Peek", icon: "monitor", command: "terminal.peek", args: { terminal: addr } });
    rows.push({ label: "Rename agent…", icon: "square-pen", rename: true });
    if (a) rows.push({ label: "Rename tab…", icon: "square-pen", command: "tab.rename", args: { id: a.tab } });
    if (a) rows.push({ label: "Rename space…", icon: "square-pen", command: "space.rename", args: { id: a.space } });
    rows.push(a
      ? { label: "Close pane", icon: "x", rule: true, command: "pane.close", args: { pane: a.pane } }
      : { label: "Kill terminal", icon: "x", rule: true, command: "terminal.kill", args: { terminal: addr } });
    return this.popup(t, name || ownTitle(addr), rows, (i) => {
      closeOverlay(props().overlay);
      if (rows[i].rename) openOverlay({ mod: "shell", kind: "popup", width: 280, props: { menu: "name", address: addr, name: name ?? "" } });
      else run(rows[i].command, rows[i].args);
    });
  }

  // The name to show for one agent in place of what it calls itself. An empty name hands the row
  // back to the agent's own title; Esc leaves the name as it was.
  agentRename(t) {
    const p = props();
    return v_flex().id("agent-rename").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        closeOverlay(p.overlay);
      })
      .p(16).gap(10).bg(t.popover).rounded(14).border_1().border_color(t.border).text_size(13).text_color(t.foreground)
      .child(div().text_size(15).font_semibold().child("Rename agent"))
      .child(div().text_size(11.5).text_color(t.dim).truncate().child(ownTitle(p.address)))
      .child(h_flex().h(34).flex_none().px(9).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
        .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)))
      .child(div().text_size(11).text_color(t.dim).child("Enter save · Esc close · empty: its own title"));
  }

  commit() {
    setName(props().address, this.input.value().trim());
    closeOverlay(props().overlay);
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  // `kidsOf` is built once per render (see `render`): parent address -> live children.
  tree(kidsOf, addr, lead = []) {
    const kids = kidsOf.get(addr) ?? [];
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(kidsOf, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  // A sub-agent that is also an agent (it was given a pane) is focused where it runs; one that
  // only reports to its parent is peeked at.
  open(address) {
    const agent = agents().find((a) => a.address === address);
    if (agent) run("pane.focus", { pane: agent.pane });
    else run("terminal.peek", { terminal: address });
  }

  // The footer's area, from this section's point of view: the bottom of the section plus the
  // collapsed footer's own place below it. Measured against this element's box, so it works from
  // window-wide moves too — which is what releases the footer when the pointer leaves to the right.
  settle() {
    if (!this.paper) return;
    // Only the sidebar's bottom-most panel arms the footer. When the media panel is shown it
    // sits below this one and does that job, so nothing here claims.
    if (findBlock("media")?.hidden !== true) {
      if (shared(FOOTER) === true) setShared(FOOTER, false);
      return;
    }
    const on = this.inListFoot || this.inStrip;
    const held = shared(FOOTER) === true;
    // While the panel is out it holds the claim itself: opening it shrinks this section, which
    // drops the pointer out of the strip and would otherwise clear the claim, close the panel,
    // and have this section grow back under the pointer — open, close, open. Only a real leave
    // ends it.
    if (!on && held) return;
    if (on !== held) setShared(FOOTER, on);
  }

  // The list knows when the pointer is over *it* rather than the panel: any point above its
  // foot is above the footer too, so the claim can be dropped there however the footer itself
  // reports.
  settleFromList(y, h) {
    this.inListFoot = h > 0 && y > h - 34;
    this.inStrip = false;
    if (this.inListFoot) { this.settle(); return; }
    if (findBlock("media")?.hidden !== true) return;
    if (shared(FOOTER) === true) setShared(FOOTER, false);
  }

  subRow(t, s, shown, compact, spine, cx) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    // The same fade the agent cards use, run at the cards' slower pace: the highlight grows in
    // from the left on the row's own clock, so crossing from one helper to the next fades the
    // last one out under the new one.
    const hot = this.hovered === k.address;
    this.fades.to(`hover:${k.address}`, hot ? 1 : 0, cx, SLIDE_MS);
    const hoverFade = this.fades.get(`hover:${k.address}`);
    const hoverW = Math.round((this.rowW || 0) * hoverFade);
    return h_flex()
      .relative()
      .id(`sub-${k.address}`)
      .rounded_r(9)
      .h(26)
      .flex_none()
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s)
      .on_hover((over, cx) => {
        if (over) this.hovered = k.address;
        else if (this.hovered === k.address) this.hovered = null;
        cx.notify();
      })
      .on_click(() => this.open(k.address))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.menu(k.address); })
      .when(hoverW > 0 && hoverFade > 0, (el) => el.child(
        div().absolute().left(0).top(0).bottom(0).w(hoverW).opacity(hoverFade).rounded_r(9).bg(t.hover)))
      // Quieter than the row it hangs under, and on the same edge, so the colour runs straight
      // down a space's agents.
      .child(spineBar(spine, 0.4))
      // The tree hangs from the centre of the parent's mark: 3 for the spine, then that row's
      // 9px inset and half of its 16px mark, less this row's own spine.
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .h_full()
          .pl(16)
          .pr(8)
          .gap(0)
          .items_center()
          .text_size(12.5)
          .child(treeLines(t, s.lines, 26).mr(5))
          .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
          .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(names()[k.address] || k.name || k.template || k.program?.name || k.address))
          .child(this.status(t, { status: st }, compact)),
      );
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/shell/icons/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle says nothing: a standby agent doesn't ask for attention. The same 13 px is kept
    // so names on every card still line up.
    if (a.status === "idle") return div().size(7).mx(3).flex_none();
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  // Hover, as the section needs it: a hover reaches an element through the hitboxes over it, and a
  // card's sits above the list's, which sits above the section's. Each surface therefore reports for
  // itself — the `.hover(s => s)` on the header and the list is what gives them a hitbox, and the
  // header keeps one while the sort button is away — and the button follows their union, so moving
  // between a row, the gap beside it and the header never reads as having left.
  pointAt(part, on, cx) {
    if (this.pointed_on[part] === on) return;
    const was = this.pointed();
    this.pointed_on[part] = on;
    if (this.pointed() !== was) cx.notify();
  }
  pointed() {
    return this.pointed_on.section || this.pointed_on.header || this.pointed_on.list;
  }

  render(cx) {
    const t = theme();
    const menu = props()?.menu;
    if (menu === "sort") return this.sortMenu(t);
    if (menu === "row") return this.agentMenu(t);
    if (menu === "name") return this.agentRename(t);
    const collapsed = narrow();
    // The list protocol's one token, read once: the look that slides its panels and fades its
    // lists also claims the footer's height (see settle), draws a group in a single accent tone
    // with its own mark, and fits its header to a panel that has a border of its own.
    this.paper = lookOf(props()).fadeSpaces;
    const paper = this.paper;
    const sort = sortOf();
    let list = agents();
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    // A name belongs to a terminal, so it goes when that terminal does; an empty list is a start,
    // not an end. Written only when something is stale.
    const named = names();
    const live = new Set(all.filter((k) => k.state === "live").map((k) => k.address));
    if (live.size && Object.keys(named).some((address) => !live.has(address))) {
      setShared("agents.names", Object.fromEntries(Object.entries(named).filter(([address]) => live.has(address))));
    }
    const ps = panes();
    // A card's edge is its space's own colour, the one its avatar is drawn in, so the
    // sidebar says one thing about a space. Read (and settle) the map once per render.
    spaceColors();
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    this.hold(list);
    const byPriority = sort.id === "priority";
    // One pass per array: the sub-agent tree, the tabs and the panes are read per agent
    // below, and walking `all` once per row is the expensive part of a render.
    const kidsOf = new Map();
    for (const k of all) {
      if (!k.parent || k.state !== "live") continue;
      const kids = kidsOf.get(k.parent);
      if (kids) kids.push(k);
      else kidsOf.set(k.parent, [k]);
    }

    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows it, it gets no
    // row of its own, unless it's pinned.
    const nested = new Set(collapsed ? [] : list.flatMap((a) => this.tree(kidsOf, a.address).map((s) => s.t.address)));
    list = list.filter((a) => a.pinned || !nested.has(a.address));
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const panesByTab = new Map();
    for (const p of ps) {
      if (!p.terminal || !p.tab) continue;
      const mine = panesByTab.get(p.tab);
      if (mine) mine.push(p);
      else panesByTab.set(p.tab, [p]);
    }
    const tabsById = new Map(spaces().flatMap((s) => s.tabs).map((tab) => [tab.id, tab]));
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.tree(kidsOf, a.address).map((s) => kidRank(s.t, this.listed)))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    this.adoptPins(all);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));
    const choices = helperChoices();
    const helpersFolded = layoutOptions().helpers === "folded";

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, subs, folded, forced) => {
      const sts = subs.map((s) => kidStatus(s.t, this.listed));
      const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      return div()
        .id(`fold-${a.address}`)
        .h(16).px(3).gap(3).flex().items_center().rounded(4).text_size(11)
        .text_color(folded ? (t[top] ?? t.dim) : t.dim)
        .when(!forced, (el) => el.cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => {
            cx.stop_propagation();
            setHelperFolded(a.address, !folded);
            cx.notify();
          }))
        .child(svg(`mods/shell/icons/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none())
        .when(folded, (el) => el.child(String(subs.length)));
    };

    // Line two is the agent: a name someone gave it, else the tab's own title, else what it
    // calls itself. A tab's title speaks for its row only while the tab holds one agent.
    const label = (a) => {
      if (named[a.address]) return named[a.address];
      const tab = tabsById.get(a.tab);
      if (!tab) return a.title || a.program?.name || "";
      const many = (tabCounts.get(a.tab) ?? 0) > 1;
      return title(many ? { ...tab, named: false } : tab, many ? a : lead(panesByTab.get(a.tab) ?? []));
    };
    const labels = new Map(list.map((a) => [a.address, label(a)]));

    const row = (a, i, subs, spine, folded, forced) => {
      // The rail has room for a number and a mark, nothing else.
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .px(8)
          .flex_none()
          .items_center()
          .gap(4)
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.menu(a.address); })
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }
      const pic = icon(a.program, 16, t.foreground);
      // A space header above already says where the card lives; only a card that has none
      // (priority, pinned) names its space.
      const showSpace = (byPriority || a.pinned) && Boolean(a.space_name);
      // A tab nobody named is called by its number: as a name it says nothing, so the
      // program's stands in.
      const shown = labels.get(a.address) || a.space_name;
      const name = /^\d+$/.test(shown) ? a.program?.name || shown : shown;
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const hot = this.hovered === a.address;
      // An unfocused card's hover highlight follows the selected card's slide: the width comes in
      // from the left with the fade, then collapses back the same way when the pointer leaves.
      this.fades.to(`hover:${a.address}`, !a.focused && hot ? 1 : 0, cx, SLIDE_MS);
      const hoverFade = this.fades.get(`hover:${a.address}`);
      const hoverW = Math.round((this.rowW || 0) * hoverFade);
      const tool = (key, glyph, tip, action) => div()
        .id(`${key}-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(tip)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          action();
          // Pinning or settling moves the row out from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/shell/icons/${glyph}.svg`).size(12));
      const pin = tool(
        "pin",
        isPinned ? "pin-off" : "pin",
        isPinned ? "Unpin" : "Pin to the top",
        () => run("terminal.pin", { terminal: a.address, pinned: !a.pinned }),
      );
      const pinW = 16;
      this.fades.to(`pin:${a.address}`, hot ? 1 : 0, cx);
      const pinFade = this.fades.get(`pin:${a.address}`);
      const foldWant = subs.length > 0 && (folded || hot);
      this.fades.to(`fold:${a.address}`, foldWant ? 1 : 0, cx);
      const foldFade = this.fades.get(`fold:${a.address}`);
      const foldW = 17 + (folded ? 3 + String(subs.length).length * 6 : 0);
      // The active card's highlight grows in from the left and collapses back to the left
      // while fading, so switching agents closes one highlight as the other opens.
      this.fades.to(`focus:${a.address}`, a.focused ? 1 : 0, cx, SLIDE_MS);
      const focusFade = this.fades.get(`focus:${a.address}`);
      const focusW = Math.round((this.rowW || 0) * focusFade);
      // The card on one line: the space's spine, the program's mark, the name, and at the
      // right whatever the row can say about it. Square on the left so the spine meets the
      // fill edge to edge; rounded on the right.
      return h_flex()
        .relative()
        .id(`ag-${a.address}`)
        .flex_none()
        .h(30)
        .on_size_change((size, cx) => {
          const w = Math.round(size.width / settings().zoom);
          if (w > 0 && this.rowW !== w) {
            this.rowW = w;
            cx.notify();
          }
        })
        // A move over any row says the pointer is above the footer panel — the rows are the
        // deepest hit element, so this list's own handler never sees these moves.
        .when(paper, (el) => el.on_mouse_move(() => { if (shared(FOOTER) === true) setShared(FOOTER, false); }))
        .rounded_r(9)
        .overflow_hidden()
        .cursor_pointer()
        .hover((s) => s)
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.menu(a.address); })
        .when(hoverW > 0 && hoverFade > 0, (el) => el.child(
          div().absolute().left(0).top(0).bottom(0).w(hoverW).opacity(hoverFade).rounded_r(9).bg(t.hover)))
        .when(focusW > 0 && focusFade > 0, (el) => el.child(
          div().absolute().left(0).top(0).bottom(0).w(focusW).opacity(focusFade).rounded_r(9).bg(t.selected)))
        .child(spineBar(spine, 1))
        .child(
          h_flex()
            .flex_1()
            .min_w(0)
            .px(9)
            .gap(6)
            .items_center()
            // The program's mark folds a parent's sub-agents; without sub-agents it is a mark.
            .when(pic, (el) =>
              el.child(
                div()
                  .id(`agent-fold-${a.address}`)
                  .when(subs.length > 0 && !forced, (inner) =>
                    inner.on_click((_e, cx) => {
                      cx.stop_propagation();
                      setHelperFolded(a.address, !folded);
                      cx.notify();
                    }),
                  )
                  .child(pic),
              ),
            )
            .child(
              div()
                .min_w(0)
                .flex_shrink(1)
                .truncate()
                .text_size(13)
                .font_semibold()
                .text_color(idle ? t.muted : t.foreground)
                .child(name),
            )
            // A section without a space header names the space here instead.
            .when(showSpace, (el) =>
              el.child(
                div()
                  .min_w(0)
                  .flex_shrink(1)
                  .truncate()
                  .text_size(11)
                  .text_color(t.dim)
                  .child(`\u00b7 ${a.space_name}`),
              ),
            )
            .when(Boolean(machine), (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).child(machine)))
            .child(div().flex_1())
            // The sub-agent chevron shows only while the pointer is on its row.
            .when(foldFade > 0, (el) => el.child(
              div().h_full().flex_none().flex().items_center().justify_end().overflow_x_hidden()
                .w(Math.round(foldW * foldFade)).opacity(foldFade)
                .child(div().w(foldW).h_full().flex_none().flex().items_center().justify_end()
                  .child(fold(a, subs, folded, forced)))))
            .when(pinFade > 0, (el) => el.child(
              div().h_full().flex_none().flex().items_center().justify_end().overflow_x_hidden()
                .w(Math.round(pinW * pinFade)).opacity(pinFade)
                .child(div().w(pinW).h_full().flex_none().flex().items_center().justify_end().child(pin))))
            .when(!hot && Boolean(when), (el) =>
              el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(duration(now - when))),
            )
            .child(this.status(t, a, byPriority && !isPinned)),
        );
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, space: byPriority ? null : a.space, members: [a] });
    }

    // A group's header: its name in small caps and that group's colour, a hairline rule
    // taking the rest of the width, then its count. Folded, it carries the most urgent
    // state of what it hides instead of the list itself.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      // One colour for the whole list, taken from the theme, instead of a hue per space: the
      // grouping is already said by the header's name and the spine on its rows, so the palette
      // need not carry it too. The other look keeps a space's own colour.
      const tone = paper ? t.accent : g.space ? spaceFill(t, { id: g.space }) : t[g.status] ?? t.dim;
      return h_flex()
        .id(g.id)
        // The list under the section title already insets its children by 8px, so 2 here makes a
        // group's mark start on the same line as the section's own robot icon (10px), and the
        // names follow. The other look keeps its 8.
        .px(paper ? 2 : 8)
        .pt(10)
        .pb(4)
        .flex_none()
        .items_center()
        .cursor_pointer()
        .text_color(tone)
        .when(paper, (el) => el.on_mouse_move(() => { if (shared(FOOTER) === true) setShared(FOOTER, false); }))
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .child(sectionTitle(t, {
          label: g.label || "",
          tone,
          // The same 14px mark and the same 6px gap the AGENTS title uses, so a group's name
          // starts exactly where the section's name does. The other look draws a plain dot.
          ...(paper ? { icon: "mods/shell/icons/striped-mark.svg" } : {}),
          right: h_flex().pl(12).gap(6).items_center()
            .child(div().text_color(t.dim).child(String(g.members.length)))
            .when(!open, (el) => el
              .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
              .child(svg("mods/shell/icons/chevron-right.svg").size(11).flex_none().text_color(t.dim))),
        }));
    };
    const rows = [];
    let at = -1; // the row the focused agent itself stands on — a sub-agent has one of its own
    // A fold's slide: the bank's 200ms ease-out clock drives a 0..1 fraction, first sight settling
    // straight at the target so a launch or a new group never plays its rows in.
    const foldAmount = (key, open) => {
      const target = open ? 1 : 0;
      if (!this.fades.target.has(key)) this.fades.snap(key, target);
      this.fades.to(key, target, cx);
      return checking() ? target : this.fades.get(key);
    };
    // One row at its fold's height and opacity: the clip shrinks to nothing while the row fades,
    // and the rows after it slide up after it. Gone at the end of a close, so no wrapper stays.
    const foldBox = (node, h, p) =>
      p <= 0.001 ? null
        : div().h(Math.round(h * p)).flex_none().overflow_hidden()
          .when(p < 1, (el) => el.opacity(p))
          .child(node);
    const add = (a, i, grpP) => {
      const subs = collapsed ? [] : this.tree(kidsOf, a.address);
      const forced = subs.some((s) => kidStatus(s.t, this.listed) === "blocked");
      const folded = !forced && (choices[a.address] ?? helpersFolded);
      // A space's own colour, on the row and, dimmer, on the sub-agents under it — or, in a look
      // that draws one accent through the list, that same accent (see the header's tone).
      const spine = paper ? t.accent : spaceFill(t, { id: a.space });
      if (collapsed) {
        if (at < 0 && a.address === shown) at = rows.length;
        rows.push(row(a, i, subs, spine, folded, forced));
        return;
      }
      const own = foldBox(row(a, i, subs, spine, folded, forced), 30, grpP);
      if (own) {
        if (at < 0 && a.address === shown) at = rows.length;
        rows.push(own);
      }
      // A parent's helpers fold under it on their own clock, nested inside the group's.
      const kidP = subs.length ? foldAmount(`kid:${a.address}`, !folded) : 1;
      for (const s of subs) {
        const box = foldBox(this.subRow(t, s, shown, byPriority, spine, cx), 26, grpP * kidP);
        if (!box) continue;
        if (at < 0 && s.t.address === shown) at = rows.length;
        rows.push(box);
      }
    };
    if (collapsed) list.forEach((a, i) => add(a, i, 1));
    else for (const g of groups) {
      rows.push(header(g));
      const grpP = foldAmount(`grp:${g.id}`, !this.folded.has(g.id));
      g.members.forEach((a, i) => add(a, i, grpP));
    }
    if (at >= 0 && at !== this.scrolled) {
      this.scrolled = at;
      this.scroll.scroll_to_item(at);
    }
    // The header's sort button shares one fade: it shows while the pointer is anywhere in
    // the section, and its slot (the 6px lead included) grows from zero.
    this.fades.to("sort", this.pointed() ? 1 : 0, cx);
    const sortFade = this.fades.get("sort");
    const sortW = 12 + 14;
    const sortRight = sortFade > 0
      ? div().h(14).flex_none().flex().items_center().justify_end().overflow_x_hidden()
        .w(Math.round(sortW * sortFade)).opacity(sortFade)
        .child(div().w(sortW).h(14).flex_none().flex().items_center().justify_end().pl(12)
          .child(div()
            .id("ag-sort")
            .text_size(11)
            .text_color(t.dim)
            .hover((s) => s.text_color(t.foreground))
            .on_click(() => openOverlay({ mod: "shell", kind: "popup", width: 200, height: 140, props: { menu: "sort" } }))
            .tooltip(`Sort agents: ${sort.label}`)
            .child(svg(`mods/shell/icons/${sort.icon}.svg`).size(14))))
      : null;

    return v_flex()
      .id("sidebar-agents")
      .size_full()
      .min_h(0)
      // The line above belongs to the header: it shows while the pointer is on that header, so
      // the two sections read as one until the person reaches for the agents one. A look whose
      // panels already have a 2px border of their own has no field for it — there the line only
      // made the top edge look thicker on hover — so it is drawn for the other look alone.
      .when(!paper, (el) => el.border_t(1).border_color(this.headHover ? t.border : "#00000000"))
      .text_size(13)
      .hover(s => s) // a hitbox, so the section can report the pointer: see pointAt()
      .on_hover((on, cx) => this.pointAt("section", on, cx))
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(10)
            // The other look hung this title 14px below a 41px row, which suited a panel with no
            // border of its own. A panel with a 2px border needs the same line with less air.
            .h(paper ? 33 : 41)
            .pt(paper ? 7 : 14)
            .pb(paper ? 6 : 5)
            .flex_none()
            .items_center()
            .text_color(t.accent)
            .hover(s => s) // a hitbox, so the header can report the pointer: see pointAt()
            .on_hover((on, cx) => {
              // The rule above the rows follows this header's hover in the look that draws it.
              if (!paper) this.headHover = on;
              this.pointAt("header", on, cx);
              cx.notify();
            })
            .child(sectionTitle(t, {
              label: "Agents",
              tone: t.accent,
              icon: "mods/shell/icons/robot.svg",
              right: sortRight,
            })),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
        .hover(s => s) // a hitbox, so the list can report the pointer: see pointAt()
        // Leaving the list — to the right into the terminal included — releases the footer;
        // staying in it claims the foot's own strip. The section's hover is not used for this:
        // it flickers as children take and release the pointer.
        .on_hover((on, cx) => {
          this.pointAt("list", on, cx);
          if (!paper) return;
          this.inListFoot = on && this.inListFoot;
          this.settle();
        })
        // The section's own on_mouse_move never fires — a child's hitbox takes the pointer first —
        // so the zone is read where the pointer actually lands: this list's foot, and the strip
        // under it.
        .when(paper, (el) => el
          .on_size_change((size) => { this.listH = size.height / settings().zoom; })
          .on_mouse_move((e) => { if (this.listH) this.settleFromList(e.local_position.y / settings().zoom, this.listH); }))
        .children(rows))
      // A strip under the list: the rail's prefix indicator, the option glyph in accent
      // while a prefix waits and nothing otherwise. The brand row at the top carries
      // the sidebar's toggle, so this strip is the indicator alone.
      .child(
        h_flex()
          .id("rail-prefix")
          .h(28)
          .items_center()
          .justify_center()
          // Pointer state is tracked per element id, and a hitbox is what makes the element
          // report at all: without `.hover(s => s)` this strip is painted but never told about
          // the pointer. A look with no footer to claim leaves it a plain strip.
          .when(paper, (el) => el
            .hover((s) => s)
            .on_hover((on) => { this.inStrip = on; this.settle(); })
            .on_mouse_move(() => { this.inStrip = true; this.inListFoot = false; this.settle(); }))
          .when(collapsed && armed(), (el) =>
            el.child(svg("mods/shell/icons/option.svg").size(14).text_color(t.accent)),
          ),
      );
  }
}
