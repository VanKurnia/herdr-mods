// The pane header's two helpers. It is a mod of its own, so nothing here is shared with another
// mod: keep it to what this header draws.

import { image, svg } from "gpui-kit";
import { appHome, home } from "herdr";

// The person's home folder. `home()` answers with the app's own folder on this build, so an app
// folder that sits in a `.config/herdr-app` is stripped back to the home it sits in; anything
// else is returned as it comes. No separator at the end, and forward slashes only.
export function userHome() {
  const app = appHome().replace(/\\/g, "/").replace(/\/$/, "");
  const stripped = /^(.*)\/\.config\/herdr-app$/i.exec(app);
  return stripped ? stripped[1] : home().replace(/\\/g, "/").replace(/\/$/, "");
}

// The program's icon from the app's table: a one-color glyph, or a picture.
export function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}
