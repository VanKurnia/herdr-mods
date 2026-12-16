// Which look a copy draws. A layout names a style — "plain" or "paper" — never a layout
// name, so a new layout picks a look instead of forking a part.
//
// The token list starts empty per fold: each fold (brand, footer, lists, media) adds the
// tokens it proves it needs, and a token must exist in every look with its current
// value so the plain look never moves.
//
// `brand` — the top-left row of a sidebar:
//   logo/dots         a terminal icon, and the six ANSI swatches under the name
//   pad               the left inset at the row's own scale (rail: none)
//   gap               the row's own gap between children
//   face/weight       the name's family and weight; `null` leaves the theme's alone
//   size/railSize     the name's size, and its size on the folded rail
//   upper             the name set in capitals
//   negative          the name in the theme's background colour (a row drawn on an ink fill)
//   absoluteButtons   the buttons float over the row's right end instead of taking room in it
//
// `footer` — the bottom row of a sidebar:
//   silhouette        the colour of the bright edge drawn behind the row, or null for a row
//                     that sits directly on the layout (the theme's own panel edge instead)
//
// `fadeSpaces` — the lists' look switch (spaces and agents): the paper card look claims the
// footer, draws groups in one accent tone with tighter metrics, and has its own padding.
// Both looks slide/fade the spaces and media panels through the shell animator; this flag
// only selects those list-specific styling/protocol differences.
const LOOKS = {
  plain: {
    fadeSpaces: false,
    brand: {
      logo: true,
      dots: true,
      pad: 14,
      gap: 4,
      face: null,
      weight: null,
      size: 13.5,
      railSize: 13.5,
      upper: false,
      negative: false,
      absoluteButtons: false,
    },
    footer: {
      silhouette: null,
    },
  },
  paper: {
    fadeSpaces: true,
    brand: {
      logo: false,
      dots: false,
      pad: 9,
      gap: 4,
      face: "OpenMono Nerd",
      weight: 700,
      size: 22,
      railSize: 20,
      upper: true,
      negative: true,
      absoluteButtons: true,
    },
    footer: {
      silhouette: "#ffc94d",
    },
  },
};

export const LOOK_NAMES = Object.keys(LOOKS);

// Unknown or missing names fall back to plain — the shape both layouts render today.
export const lookOf = (cfg) => LOOKS[cfg?.look] ?? LOOKS.plain;
