// Where each agent keeps its session log, from `config.json` beside this file: the tab bar's token
// wave follows the focused agent only if that agent is listed here, and reads the folder named for
// its terminal's own folder. Both pi and pig write one `<timestamp>_<id>.jsonl` per session under a
// folder named after the working directory, with the same entries, so one reader (`speedtail.js`)
// opens either.
//
//   { "agents": { "Pi": { "dir": "~/.pi/agent/sessions/--<cwd>--" },
//                 "PiG": { "dir": "~/.pig/agent/sessions/--<cwd>--" } } }
//
// The key is the name herdr reports for the program (programs.json can rename one). `dir` is the
// folder the agent's logs for a project sit in: `<cwd>` becomes that project's folder with `:`, `\`
// and `/` turned to `-`, and a leading `~` is the person's home. A bare string works in place of the
// object. The file is optional: without it, or with a key missing, the defaults below stand, so a
// broken config stops nothing.

import { appHome, readTextFile } from "herdr";
import { userHome } from "./lib.js";

const DEFAULTS = {
  Pi: { dir: "~/.pi/agent/sessions/--<cwd>--" },
  PiG: { dir: "~/.pig/agent/sessions/--<cwd>--" },
};

// Read once per loaded copy of the module: saving any file under mods/ reloads it, so a change to
// config.json is never stale for longer than the save.
let table = null;

const entry = (value) => {
  const dir = typeof value === "string" ? value : value?.dir;
  return typeof dir === "string" && dir.trim() ? { dir: dir.trim() } : null;
};

const normalise = (raw) => {
  const agents = raw && typeof raw === "object" ? raw.agents ?? raw : null;
  const out = {};
  if (!agents || typeof agents !== "object") return out;
  for (const [name, value] of Object.entries(agents)) {
    const hit = entry(value);
    if (hit) out[name] = hit;
  }
  return out;
};

// The configured table merged over the defaults, keyed by the agent's program name.
export async function sessionTable() {
  if (table) return table;
  let file = {};
  try {
    file = normalise(JSON.parse(await readTextFile(`${appHome()}/mods/shell/config.json`)));
  } catch {
    file = {}; // no config file yet, or one being written: the defaults are the answer
  }
  table = { ...DEFAULTS, ...file };
  return table;
}

// The session folder for this agent (by program name) in this terminal's folder, or null when the
// agent is not one this bar can read.
export function sessionsFor(table, program, cwd) {
  const hit = program ? table[program] : null;
  if (!hit || !cwd) return null;
  const base = hit.dir.replace(/^~(?=$|[\\/])/, userHome()).replace(/\\/g, "/");
  const path = base.replace(/<cwd>/g, cwd.replace(/[:\\/]/g, "-"));
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}
