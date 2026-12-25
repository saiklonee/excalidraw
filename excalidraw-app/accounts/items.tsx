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

export const FolderIcon = () => (
  <svg viewBox="0 0 32 28" aria-hidden="true">
    <path d="M3.2 24.1C2.5 18 2.7 10.300 3.1 5.200c.1-1.300.900-2 2.200-2.100 2.300-.2 4.600-.2 6.700.100 1.500.2 2.200 2.900 3.700 3.200 3.700.500 8-.1 11.200.4 1.300.2 1.900 1 2 2.200.300 4.600.3 9.700-.1 14.300-.1 1.300-.9 2-2.200 2.100-6.900.5-14.500.4-21.200-.1-1.300-.1-2-.5-2.200-1.200z" />
  </svg>
);

export const DrawingIcon = () => (
  <svg viewBox="0 0 32 28" aria-hidden="true">
    <path d="M6.300 2.700c5.900-.4 13.400-.5 19.400-.1.5 7.300.5 15.500 0 22.700-6 .5-13.300.4-19.300 0-.6-7-.6-15.500-.1-22.600z" />
    <path d="M10.500 17.800c2.300-5.600 4.500-8.300 5.700-7.700 1.400.7-2.300 6.800-.7 7.500 1.300.6 2.800-3.300 4.200-2.800.9.300.3 2.300 1.900 2.400" />
  </svg>
);
