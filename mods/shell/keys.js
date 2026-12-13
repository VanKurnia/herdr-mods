// The one protocol the parts share: the brand owns the clock and the heights, the footer
// publishes its fade and the pointer's row, the media row publishes its own fade, and the
// lists claim the footer's height while the pointer is in them. Names are the mod's, not a
// layout's, so a second layout reads the same keys.
export const ANIM = "shell.anim";          // a height request: { id, from, to, hideAfter, refit, at }
export const FOOTER = "shell.footer";      // the pointer is in the footer's area
export const FOOT_FADE = "shell.footfade"; // 0..1, the footer row's opacity
export const FOOT_AT = "shell.footat";     // when the fade was last asked for
export const SPACES_FADE = "shell.spacesfade";
export const SPACES_H = "shell.spacesH";
export const MEDIA_FADE = "shell.mediafade";
