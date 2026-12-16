// shell: one mod, nine parts. The layout puts a copy of it in each block
// and names the part with props: { part: "tabs" | "spaces" | "agents" |
// "brand" | "footer" | "jump" | "runner" | "spaceMenu" | "icon" }. Only that part starts, so the spaces' git
// polling, the agents' timer and the brand's config watch never run twice.
//
// Props are read with props(), not the init argument: the agents list also opens
// itself as an overlay, and `menu` says which one — "sort", "row" (needs an
// `address`) or "name" (an `address`, and the current `name`). The prefix opens
// the jump list the same way ({ part: "jump" }).

import { View, div } from "gpui-kit";
import { checking, props } from "herdr";
import { sidebarMode, syncSidebarMode } from "./lib.js";
import Tabs from "./tabs.js";
import Spaces from "./spaces.js";
import Agents from "./agents.js";
import Chrome from "./chrome.js";
import Jump from "./jump.js";
import Runner from "./runner.js";
import SpaceMenu from "./spaceMenu.js";
import IconPicker from "./iconPicker.js";

const PARTS = { tabs: Tabs, spaces: Spaces, agents: Agents, brand: Chrome, footer: Chrome, jump: Jump, runner: Runner, spaceMenu: SpaceMenu, icon: IconPicker };

const partName = (cfg) => (cfg?.menu ? "agents" : cfg?.part ?? "brand");

export default class Shell extends View {
  init(_props, cx) {
    this.pick(props(), cx);
    this.sidebarMode = undefined; // set from the first render; layoutOptions is a render-time read
  }

  render(cx) {
    // Props can land after init on a fresh layout.
    if (partName(props()) !== this.name) this.pick(props(), cx);
    if (this.name === "tabs" && !checking()) {
      const mode = sidebarMode();
      if (this.sidebarMode === undefined) this.sidebarMode = mode;
      else if (mode !== this.sidebarMode) {
        const previous = this.sidebarMode;
        this.sidebarMode = mode;
        cx.timer.after(1, () => syncSidebarMode(previous, mode));
      }
    }
    return this.part.render(cx);
  }

  pick(cfg, cx) {
    this.name = partName(cfg);
    const Part = PARTS[this.name];
    if (!Part) this.part = { render: () => div().p(10).child(`shell: unknown part "${this.name}"`) };
    else this.part = new Part();
    if (Part) this.part.init(cfg, cx);
  }
}
