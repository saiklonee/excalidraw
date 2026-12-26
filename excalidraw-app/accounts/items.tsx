import { useMemo } from "react";

import type { Drawing, Folder } from "./types";

export type Item =
  | { type: "folder"; item: Folder }
  | { type: "drawing"; item: Drawing };

export const pluralize = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

export const formatTime = (time: number) => {
  const date = new Date(time);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
};

/** enough for the loops to look round */
const PEN_POINTS = 60;

/**
 * The pen line on a drawing's sheet, 160 by 100. It's made from the id, so a
 * drawing always has the same one. It isn't a preview: the list doesn't load
 * what's drawn.
 */
const getPenLine = (id: string) => {
  let seed = 7;
  for (const char of id) {
    seed = (Math.imul(seed, 31) + char.charCodeAt(0)) >>> 0;
  }
  /** from `min` to `max` */
  const pick = (min: number, max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return min + (seed / 2 ** 32) * (max - min);
  };
  const start = pick(0, 2 * Math.PI);
  const turns = pick(2, 5);
  const width = pick(7, 15);
  const height = pick(12, 26);
  const rise = pick(-14, 14);
  /** whether the loops grow or shrink on the way */
  const growth = pick(-0.6, 0.6);
  const petals = Math.round(pick(1.5, 4.5));

  /** where the pen is, for `t` from 0 to 1 */
  const [getPoint] = [
    // loops, like when trying a pen
    (t: number) => {
      const angle = start + 2 * Math.PI * turns * t;
      const size = 1 + growth * (2 * t - 1);
      return [
        32 + 96 * t + width * size * Math.sin(angle),
        50 + rise * (2 * t - 1) + height * size * Math.cos(angle),
      ];
    },
    // round and round, outwards
    (t: number) => {
      const angle = start + 2 * Math.PI * 0.65 * turns * t;
      const size = 4 + 28 * t;
      return [
        80 + 1.5 * size * Math.cos(angle) + rise * t,
        50 + size * Math.sin(angle),
      ];
    },
    // a flower
    (t: number) => {
      const angle = start + 2 * Math.PI * t;
      const size = 21 + 13 * Math.cos((petals + 1) * angle);
      return [80 + 1.25 * size * Math.cos(angle), 50 + size * Math.sin(angle)];
    },
    // a wave that isn't quite even
    (t: number) => [
      26 + 108 * t,
      50 +
        height * Math.sin(start + 2 * Math.PI * 0.6 * turns * t) +
        0.5 * rise * Math.sin(2 * Math.PI * turns * t),
    ],
    // back and forth, as if filling something in
    (t: number) => {
      const angle = 2 * Math.PI * (turns + 2) * t;
      return [
        38 + 84 * t + 12 * Math.sin(angle),
        50 - (height + 6) * Math.sin(angle) + rise * (2 * t - 1),
      ];
    },
  ].slice(Math.floor(pick(0, 5)));

  const points = Array.from({ length: PEN_POINTS }, (_, index) =>
    getPoint(index / (PEN_POINTS - 1)),
  );
  const format = ([x, y]: number[]) => `${x.toFixed(1)} ${y.toFixed(1)}`;
  // through the middles between the points, so that there are no corners
  return points.slice(1).reduce((line, [x, y], index) => {
    const previous = points[index];
    const middle = [(previous[0] + x) / 2, (previous[1] + y) / 2];
    return `${line}Q${format(previous)} ${format(middle)}`;
  }, `M${format(points[0])}`);
};

const PenLine = ({ id }: { id: string }) => {
  const line = useMemo(() => getPenLine(id), [id]);
  return <path className="accounts-pen-line" pathLength={1} d={line} />;
};

/** A drawing, as a sheet of paper. */
export const Sheet = ({ id }: { id: string }) => (
  <span className="accounts-sheet" aria-hidden="true">
    <span className="accounts-sheet__paper">
      <svg viewBox="0 0 160 100">
        <PenLine id={id} />
      </svg>
    </span>
  </span>
);

/** The same sheet, for lists. */
export const DrawingIcon = ({ id }: { id: string }) => (
  <svg className="accounts-art" viewBox="0 0 32 28" aria-hidden="true">
    <path
      className="accounts-art__paper"
      d="M4.500 4h23a1.500 1.500 0 0 1 1.500 1.500V18l-6 6H4.500A1.500 1.500 0 0 1 3 22.500v-17A1.500 1.500 0 0 1 4.500 4z"
    />
    <path
      className="accounts-art__fold"
      d="M29 18h-4.500a1.500 1.500 0 0 0-1.500 1.500V24z"
    />
    <g transform="translate(1.600 3.400) scale(0.18)">
      <PenLine id={id} />
    </g>
  </svg>
);

/** A sheet as well, in the colour of the pen. */
export const Logo = () => (
  <svg className="accounts-logo" viewBox="0 0 28 28" aria-hidden="true">
    <path
      className="accounts-logo__sheet"
      d="M6 3h16a3 3 0 0 1 3 3v13l-6 6H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3z"
    />
    <path
      className="accounts-logo__line"
      d="M7.500 16.500c1-5.500 3.500-8.500 5-7.500 1.700 1.200-2.700 6.500-.8 7.300 1.700.7 3-4.300 4.900-3.600 1.400.5.2 2.800 1.900 3 .9.100 1.500-.4 2-1.100"
    />
  </svg>
);

const MAX_PAGES = 3;
const RINGS = [7, 11.5, 16, 20.5, 25];

/** A folder, as a sketch pad. The more is in it, the thicker it is. */
export const FolderIcon = ({ count }: { count: number }) => (
  <svg
    className="accounts-art"
    // in the middle, however thick it is
    viewBox={`0 ${0.8 * Math.min(count, MAX_PAGES) - 2} 32 28`}
    aria-hidden="true"
  >
    {Array.from({ length: Math.min(count, MAX_PAGES) }, (_, index) => (
      <path
        key={index}
        className="accounts-art__paper"
        d="M4.500 5h23v16.500h-23z"
        transform={`translate(0 ${1.6 * (Math.min(count, MAX_PAGES) - index)})`}
      />
    ))}
    <path
      className="accounts-art__cover"
      d="M5 5h22a1.500 1.500 0 0 1 1.500 1.500V20a1.500 1.500 0 0 1-1.500 1.500H5A1.500 1.500 0 0 1 3.500 20V6.500A1.500 1.500 0 0 1 5 5z"
    />
    {RINGS.map((x) => (
      <path key={x} className="accounts-art__ring" d={`M${x} 2.500v5`} />
    ))}
  </svg>
);
