// The pane header, as a layout's `content.pane.header`. Shows the program's icon, the
// agent's name or the terminal's title, the folder and the agent's status; buttons split,
// zoom and close this pane. A pi pane also carries the toggle for its own `pi-changes`
// panel (mods/herdr-filechanges), a split beside that pane — the reason this exists
// rather than the stock header.
//
// Props: { pane, terminal, look }. `look` names one of two looks, and every difference
// between them is read once, as `lk` below: `paper` is the warm, airier header (wider
// insets, larger text, the branch beside the folder, a zoom chip, ink that follows the
// program's own background and the pane's focus); anything else is `plain`, the original
// header (tighter, quieter, and the only one that names the pi-changes panel). Nothing a
// look shows is a different button: the four pane buttons are the same in both.
//
// Click: focus the pane.

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, shared, layout } from "herdr";
import { icon, userHome } from "./lib.js";
import { CHANGES } from "./links.js";

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function folder(cwd) {
  if (!cwd) return "";
  const h = userHome().toLowerCase();
  const p = cwd.replace(/\\/g, "/").toLowerCase();
  return p === h ? "~" : p.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

// A mod pane carries no program, so `title` is the mod's own name and there is no icon to
// inherit: the panel this layout opens is named and drawn here instead.
const PANEL = { mod: CHANGES.block, label: CHANGES.label, icon: CHANGES.icon };

// The program's own report first; the key and name are the fallbacks.
function isPi(p) {
  const app = (p.app || (p.program && p.program.key) || "").toLowerCase();
  const name = ((p.program && p.program.name) || "").toLowerCase();
  return app === "pi" || name === "pi";
}

// The paper look for a header whose pane opted into `program_background`: the program's
// own solid colour is painted under it, and the theme's ink would be unreadable on it.
// The nearest of near-black or near-white takes the text, so the header stays legible on
// any program screen; the rest of the look is that ink at fixed weights.
function programInk(theme, background) {
  const rgb = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
  const linear = channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = weight => "#" + rgb.map(channel =>
    Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0")
  ).join("");
  const foreground = mix(1);
  return {
    ...theme, foreground, muted: foreground, dim: mix(0.78), hover: mix(0.12),
    accent: foreground, working: foreground, blocked: foreground, done: foreground,
  };
}

export default class PaneHead extends View {
  init() {
    this.hovered = false;
  }

  button(t, id, name, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/panehead/icons/${name}.svg`).size(14));
  }

  // The one panel open in this tab, if any. Panes carry no props, so a mod pane is
  // recognised by its mod name; the tab keeps two panels of the same mod apart.
  panel(tab) {
    return panes().find((p) => p.mod === PANEL.mod && p.tab === tab) ?? null;
  }

  // Accented while this tab has its panel. Opens a split pinned to this pane's
  // terminal — that panel closes itself when the terminal goes away (see
  // mods/herdr-filechanges/main.js), which a layout column never did.
  piButton(t, pane, terminal, open) {
    return div()
      .id(`ph-pi-${pane}`)
      .p(3)
      .rounded(4)
      .text_color(open ? t.accent : t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (open) run("pane.close", { pane: open.pane });
        else if (terminal)
          run("pane.split", {
            direction: "right",
            pane,
            mod: PANEL.mod,
            props: { terminal },
          });
      })
      .child(svg("mods/panehead/icons/file-diff.svg").size(14));
  }

  render(_cx) {
    const base = theme();
    const lk = props()?.look === "paper";
    const all = panes();
    const p = all.find(o => o.pane === props()?.pane);
    if (!p) return div();
    // Only a header the layout opted in for answers with the program's own colour; the
    // plain header never does, so its theme is the theme.
    const background = p.program_background;
    const t = background ? programInk(base, background) : base;
    // The pi-changes panel belongs to the plain header: it is the panel its own layout
    // opens, and the paper one has no split beside it to toggle.
    const openPanel = !lk && isPi(p) ? this.panel(p.tab) : null;
    const modPane = !lk && p.mod === PANEL.mod;
    // Whose changes the panel shows: it publishes that per tab (mods/herdr-filechanges),
    // because a mod pane carries no props a header could read. Muted, next to the name.
    const watched = modPane ? shared(CHANGES.state)?.[p.tab] ?? null : null;
    // A program that sets no title leaves the terminal's address ("t16"): not a name.
    const title = lk && (p.title === p.terminal || /^t\d+$/.test(p.title ?? "")) ? null : p.title;
    const name = modPane
      ? PANEL.label
      : p.name
        || ((p.program?.agent || p.program?.shell) && p.program.name) || title || p.program?.name || (lk ? "terminal" : "shell");
    const pic = modPane
      ? icon({ icon: PANEL.icon, tint: true }, 14, t.dim)
      : icon(p.program, 14, lk && p.focused ? t.foreground : t.dim);
    const st = p.status;
    const pane = p.pane;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    const place = folder(p.cwd);
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(lk ? 14 : 10)
      .gap(8)
      .items_center()
      .when(!background, (el) => el.bg(t.background))
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(lk ? t.foreground + "33" : t.border)
      .text_size(lk ? 12.5 : 12)
      .on_hover((hovered, cx) => {
        this.hovered = hovered;
        cx.notify();
      })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(lk
        ? div().flex_none().opacity(p.focused || background ? 1 : 0.6).child(pic)
        : pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(lk && !p.focused ? t.muted : t.foreground).child(name))
      .when(Boolean(watched), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim)
        .child(watched.sources > 1 ? `${watched.address} +${watched.sources - 1}` : watched.address)))
      .when(lk && p.zoomed, (el) => el.child(h_flex().id(`ph-zoomed-${pane}`).flex_none().h(20).px(7).gap(5).items_center().rounded(6)
        .bg(t.accent + "24").text_size(11).font_medium().text_color(t.accent).cursor_pointer()
        .hover(s => s.bg(t.accent + "38")).tooltip("Show all panes")
        .on_click((_e, cx) => { cx.stop_propagation(); run("pane.zoom", { pane }); })
        .child(svg("mods/panehead/icons/unzoom.svg").size(12))
        .child(`Zoomed · ${all.filter(o => o.tab === p.tab).length} panes`)))
      .child(div().flex_1().truncate().text_color(t.dim).child(lk && p.branch ? `${place} · ${p.branch}` : place))
      .when(st === "working", (el) => el.child(svg("mods/panehead/icons/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", (el) => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, (el) =>
        el.when(!lk && isPi(p), (e) => e.child(this.piButton(t, pane, p.terminal, openPanel)))
          .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
          .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
          .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
          .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}
