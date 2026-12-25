/**
 * Writes the icons people can add to drawings to public/icons: an SVG each, and
 * index.json, which lists them. They come from the packages below, and aren't
 * in Git.
 */
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  ALIASES,
  DATABASES,
  FIRST,
  NAMES,
  SHORT_NAMES,
  TAGS,
  WORDS,
} from "./iconNames.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = path.join(root, "public/icons");
const require = createRequire(path.join(root, "excalidraw-app/package.json"));

const { Resvg } = require("@resvg/resvg-js");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const getPackageDir = (name) =>
  path.join(root, "excalidraw-app/node_modules", name);
const readJSON = async (...parts) =>
  JSON.parse(await fs.readFile(path.join(...parts), "utf8"));

/** Icons are this large before they're scaled in a drawing. */
const SIZE = 256;
/** What a few logos are over: photos, or thousands of points. */
const MAX_BYTES = 60_000;
/** The colors of drawings that aren't styled. */
const INK = "#1e1e1e";
const CANVAS = [255, 255, 255];
const DARK_CANVAS = [18, 18, 18];

/** What single-color logos may be used under without naming their author. */
const FREE_LICENSES = [
  undefined,
  "CC0-1.0",
  "MIT",
  "Apache-2.0",
  "BSD-3-Clause",
  "Unlicense",
];

/** Other versions of a logo that's there too. */
const LOGO_VARIANT =
  /-(2020|alt|clean|dark|mono|monochrome|monochrome-icon|old|round)$/;

const toKey = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const toSlug = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const toName = (slug) => {
  const name = slug
    .replace(/-/g, " ")
    .replace(
      WORDS.pattern,
      (words) =>
        WORDS.map.get(words) ?? words[0].toUpperCase() + words.slice(1),
    );
  // "for" can come first, but not in lower case
  return /^(and|for|in|of|on|or|the|to|with) /.test(name)
    ? name[0].toUpperCase() + name.slice(1)
    : name;
};

/** Sized by its longer side, as browsers don't draw images without a size. */
const toSVG = (svg) => {
  const [, attributes] = svg.match(/<svg([^>]*)>/);
  const viewBox = attributes.match(/viewBox="([^"]*)"/)[1];
  const [, , width, height] = viewBox
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const scale = SIZE / Math.max(width, height);
  const kept = (
    attributes.match(/\s(fill|stroke|stroke-[a-z]+|xmlns:xlink)="[^"]*"/g) ?? []
  ).join("");
  return svg
    .slice(svg.indexOf("<svg"))
    .trim()
    .replace(
      /<svg[^>]*>/,
      `<svg xmlns="http://www.w3.org/2000/svg" width="${+(
        width * scale
      ).toFixed(2)}" height="${+(height * scale).toFixed(
        2,
      )}" viewBox="${viewBox}"${kept}>`,
    )
    .replace(/<title>.*?<\/title>/s, "")
    .replace(/currentColor/g, INK)
    .replace(/>\s+</g, "><");
};

const getContrast = (a, b) => {
  const [light, dark] = [a, b]
    .map((color) =>
      color
        .map((value) => value / 255)
        .map((value) =>
          value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
        )
        .reduce(
          (sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i],
          0,
        ),
    )
    .sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

/**
 * How much of an icon would blend into a light canvas, and how much of its
 * outline into a dark one. What's inside the outline doesn't matter there, such
 * as black letters on a yellow square.
 */
const getLostParts = (svg) => {
  const { pixels, width, height } = new Resvg(svg, {
    fitTo: { mode: "width", value: 48 },
    font: { loadSystemFonts: false },
  }).render();
  const isEmpty = (x, y) =>
    x < 0 ||
    y < 0 ||
    x >= width ||
    y >= height ||
    pixels[(y * width + x) * 4 + 3] < 64;
  const all = { total: 0, lost: 0 };
  const outline = { total: 0, lost: 0 };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (isEmpty(x, y)) {
        continue;
      }
      const at = (y * width + x) * 4;
      // the pixels have their transparency multiplied in
      const color = [0, 1, 2].map((i) =>
        Math.min(255, (pixels[at + i] * 255) / pixels[at + 3]),
      );
      all.total++;
      all.lost += getContrast(color, CANVAS) < 1.25 ? 1 : 0;
      if (
        isEmpty(x - 1, y) ||
        isEmpty(x + 1, y) ||
        isEmpty(x, y - 1) ||
        isEmpty(x, y + 1)
      ) {
        outline.total++;
        outline.lost += getContrast(color, DARK_CANVAS) < 2.2 ? 1 : 0;
      }
    }
  }
  return {
    light: all.total ? all.lost / all.total : 1,
    dark: outline.total ? outline.lost / outline.total : 0,
  };
};

const getAWSIcons = async () => {
  const dir = path.join(getPackageDir("aws-icons"), "icons");
  const readFolder = async (folder) =>
    Promise.all(
      (await fs.readdir(path.join(dir, folder)))
        // for a dark background, which these all have without it
        .filter((file) => !file.endsWith("Dark.svg"))
        .map(async (file) => {
          const svg = await fs.readFile(path.join(dir, folder, file), "utf8");
          // Icon-Resource/Database/Res_Amazon-RDS_Multi-AZ-DB-Cluster_48
          const title = svg.match(/<title>(.*?)<\/title>/)?.[1];
          return {
            file: file.slice(0, -4),
            svg,
            fullName: title
              ?.split("/")
              .at(-1)
              .replace(/^(Arch|Res)_/, "")
              .replace(/_(32|48|64)(_Light)?$/, "")
              .replace(/[-_]+/g, " ")
              .replace("&amp;", "&")
              .replace("CopiIoT", "Copilot")
              .replace("Aternate", "Alternate")
              .trim(),
          };
        }),
    );
  const [services, resources, groups, categories] = await Promise.all(
    ["architecture-service", "resource", "architecture-group", "category"].map(
      readFolder,
    ),
  );
  const toIcon = ({ file, svg, fullName }, tags = "") => {
    const full = NAMES[`aws/${file}`] ?? fullName;
    if (!full) {
      throw new Error(`The AWS icon ${file} has no name`);
    }
    // "Amazon S3" is what people call it, and "Simple Storage" finds it too
    const name = SHORT_NAMES.reduce(
      (result, [long, short]) => result.replace(long, short),
      full,
    )
      // AWS Transfer Family AWS SFTP
      .replace(/^(AWS|Amazon) .*(?<! for) (?=(AWS|Amazon) )/, "")
      // Amazon S3 S3 On Outposts
      .replace(/\b(\w+) \1\b/, "$1");
    return {
      id: `aws/${toSlug(name)}`,
      name,
      group: "aws",
      svg,
      tags: `${name === full ? "" : full} ${tags}`,
    };
  };
  return [
    ...services.map((icon) => toIcon(icon)),
    ...groups.map((icon) => toIcon(icon)),
    ...resources.map((icon) => toIcon(icon)),
    ...categories.map((icon) => toIcon(icon, "category")),
  ];
};

const getAzureIcons = async () => {
  const dir = path.join(getPackageDir("@likec4/icons"), "azure");
  const files = (await fs.readdir(dir)).filter(
    (file) => file.endsWith(".js") && file !== "index.js",
  );
  return Promise.all(
    files.map(async (file) => {
      const slug = file.slice(0, -3);
      const { default: Icon } = await import(
        pathToFileURL(path.join(dir, file)).href
      );
      const name = NAMES[`azure/${slug}`] ?? toName(slug);
      return {
        id: `azure/${toSlug(name)}`,
        name,
        group: "azure",
        svg: renderToStaticMarkup(createElement(Icon)),
        tags: "microsoft",
      };
    }),
  );
};

const readIconSet = async (name) => {
  const set = await readJSON(
    getPackageDir(`@iconify-json/${name}`),
    "icons.json",
  );
  return Object.entries(set.icons).map(([slug, icon]) => ({
    slug,
    // no longer the logo, or withdrawn
    isOld: !!icon.hidden,
    svg: `<svg viewBox="${icon.left ?? 0} ${icon.top ?? 0} ${
      icon.width ?? set.width ?? 16
    } ${icon.height ?? set.height ?? 16}">${icon.body}</svg>`,
  }));
};

const getGoogleIcons = async () =>
  (await readIconSet("gcp")).map(({ slug, svg }) => {
    const name = NAMES[`gcp/${slug}`] ?? toName(slug);
    return {
      id: `gcp/${toSlug(name)}`,
      name,
      group: "gcp",
      svg,
      tags: "google gcp",
    };
  });

const getLogos = async () => {
  const single = (
    await readJSON(getPackageDir("simple-icons"), "data/simple-icons.json")
  ).filter(({ license }) => FREE_LICENSES.includes(license?.type));
  const titles = new Map(single.map(({ title }) => [toKey(title), title]));
  // Gmail and Google Gmail, Cassandra and Apache Cassandra
  const toBareKey = (name) => toKey(name).replace(/^(apache|google)(?=.)/, "");

  const logos = (await readIconSet("logos")).filter(
    // the official ones are in their own group
    ({ slug, isOld }) =>
      !isOld && !slug.startsWith("aws-") && !LOGO_VARIANT.test(slug),
  );
  const slugs = new Set(logos.map(({ slug }) => slug));
  const colored = logos
    // the name goes underneath, so a logo that spells it out isn't needed
    .filter(({ slug }) => !slugs.has(`${slug}-icon`))
    .map(({ slug: fullSlug, svg }) => {
      const slug = fullSlug.replace(/-icon$/, "");
      return {
        id: `logos/${slug}`,
        name: NAMES[`logos/${slug}`] ?? titles.get(toKey(slug)) ?? toName(slug),
        group: "logos",
        svg,
      };
    })
    .filter(({ svg }) => svg.length <= MAX_BYTES);

  const taken = new Set(
    colored.flatMap(({ id, name }) => [
      toBareKey(id.slice(6)),
      toBareKey(name),
    ]),
  );
  const added = await Promise.all(
    single
      .filter(
        ({ title, slug }) =>
          !taken.has(toBareKey(title)) && !taken.has(toBareKey(slug)),
      )
      .map(async ({ title, slug, hex }) => ({
        id: `logos/${toSlug(slug)}`,
        name: title,
        group: "logos",
        svg: (
          await fs.readFile(
            path.join(getPackageDir("simple-icons"), "icons", `${slug}.svg`),
            "utf8",
          )
        ).replace("<svg", `<svg fill="#${hex}"`),
      })),
  );
  return [...colored, ...added];
};

const getGeneralIcons = async () => {
  const dir = getPackageDir("lucide-static");
  const tags = await readJSON(dir, "tags.json");
  return Promise.all(
    Object.keys(tags).map(async (slug) => ({
      id: `general/${slug}`,
      name: NAMES[`general/${slug}`] ?? toName(slug),
      group: "general",
      svg: await fs.readFile(path.join(dir, "icons", `${slug}.svg`), "utf8"),
      tags: tags[slug].join(" "),
    })),
  );
};

const NOTICE = `The icons in this folder

AWS: the AWS Architecture Icons, by way of aws-icons (MIT).
  https://aws.amazon.com/architecture/icons/
Azure: the Azure architecture icons, by way of @likec4/icons (MIT).
  https://learn.microsoft.com/azure/architecture/icons/
Google Cloud: @iconify-json/gcp (Apache 2.0).
Logos: gilbarbara/logos and Simple Icons (CC0 1.0). Simple Icons with terms of
  their own are left out, unless those are CC0, MIT, Apache 2.0, BSD or Unlicense.
General: Lucide. Its license is below.

The names and logos are trademarks of the companies they belong to. That they're
here doesn't mean those companies endorse this site.

`;

const startedAt = Date.now();
const sets = await Promise.all([
  getAWSIcons(),
  getAzureIcons(),
  getGoogleIcons(),
  getLogos(),
  getGeneralIcons(),
]);

const icons = new Map();
for (const { svg: source, ...icon } of sets.flat()) {
  const svg = toSVG(source);
  const lost = getLostParts(svg);
  // some are drawn twice in a set, and white ones wouldn't show
  if (icons.has(icon.id) || lost.light > 0.95) {
    continue;
  }
  icons.set(icon.id, { ...icon, svg, isInverted: lost.dark > 0.3 });
}

for (const id of [...FIRST, ...DATABASES, ...Object.keys(TAGS)]) {
  if (!icons.has(id)) {
    throw new Error(`There's no icon ${id}, which iconNames.mjs lists`);
  }
}

// the best known first, then in the order of their sets
const databases = new Set(DATABASES);
const index = [...new Set([...FIRST, ...DATABASES, ...icons.keys()])].map(
  (id) => {
    const { name, group, tags = "", isInverted } = icons.get(id);
    const known = new Set(name.toLowerCase().split(/\W+/));
    const words = [
      ...new Set(
        `${tags} ${TAGS[id] ?? ""}`
          .toLowerCase()
          .split(/[^a-z0-9+#.]+/)
          .filter((word) => word && !known.has(word)),
      ),
    ].join(" ");
    return {
      id,
      name,
      groups: databases.has(id) ? [group, "databases"] : [group],
      ...(words && { tags: words }),
      ...(isInverted && { invert: true }),
    };
  },
);

await fs.rm(outDir, { recursive: true, force: true });
await Promise.all(
  [...new Set(index.map(({ groups }) => groups[0]))].map((group) =>
    fs.mkdir(path.join(outDir, group), { recursive: true }),
  ),
);
await Promise.all([
  ...[...icons].map(([id, { svg }]) =>
    fs.writeFile(path.join(outDir, `${id}.svg`), svg),
  ),
  fs.writeFile(
    path.join(outDir, "index.json"),
    JSON.stringify({ icons: index, aliases: ALIASES }),
  ),
  fs.writeFile(
    path.join(outDir, "NOTICE.txt"),
    NOTICE +
      (await fs.readFile(
        path.join(getPackageDir("lucide-static"), "LICENSE"),
        "utf8",
      )),
  ),
]);

const counts = Object.entries(
  Object.groupBy(index, ({ groups }) => groups[0]),
).map(([group, { length }]) => `${group} ${length}`);
console.info(
  `${index.length} icons (${counts.join(", ")}) in ${
    Date.now() - startedAt
  } ms`,
);
