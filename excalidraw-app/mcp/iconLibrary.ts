import { readFile } from "node:fs/promises";

import type { IconCatalog } from "../icons/catalog";

export type IconLibrary = {
  getCatalog: () => Promise<IconCatalog>;
  /** Only for ids from the catalog. */
  getSVG: (id: string) => Promise<string>;
};

/** The icons that scripts/buildIcons.mjs wrote to a folder. */
export const createIconLibrary = (folder: URL): IconLibrary => {
  let catalog: Promise<IconCatalog> | null = null;
  return {
    getCatalog: () => {
      catalog ??= readFile(new URL("index.json", folder), "utf8").then(
        (json) => JSON.parse(json) as IconCatalog,
      );
      catalog.catch(() => {
        catalog = null;
      });
      return catalog;
    },
    getSVG: (id) => readFile(new URL(`${id}.svg`, folder), "utf8"),
  };
};
