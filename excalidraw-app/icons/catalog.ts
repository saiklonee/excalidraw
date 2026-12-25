/** The list of icons that scripts/buildIcons.mjs makes, and how it's searched. */

export type Icon = {
  /** also where it is: /icons/<id>.svg */
  id: string;
  name: string;
  /** the one it's from, and "databases" for those */
  groups: string[];
  /** other words to find it by */
  tags?: string;
  /** mostly black, so it's drawn in light colors in dark mode */
  invert?: true;
};

export type IconCatalog = {
  /** the best known first */
  icons: Icon[];
  /** what's searched for instead of a word, such as "database" for "db" */
  aliases: Record<string, string>;
};

export const ICON_GROUPS = [
  { id: "aws", name: "AWS" },
  { id: "azure", name: "Azure" },
  { id: "gcp", name: "Google Cloud" },
  { id: "databases", name: "Databases" },
  { id: "logos", name: "Logos" },
  { id: "general", name: "General" },
] as const;

export type IconGroupId = typeof ICON_GROUPS[number]["id"];

const toWords = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^\p{L}\p{N}+#]+/u)
    .filter(Boolean);

type SearchWords = { name: string[]; joined: string; tags: string[] };

const searchWords = new WeakMap<Icon, SearchWords>();

const getSearchWords = (icon: Icon) => {
  let words = searchWords.get(icon);
  if (!words) {
    const name = toWords(icon.name);
    words = {
      name,
      joined: name.join(""),
      tags: [...toWords(icon.tags ?? ""), ...icon.groups],
    };
    searchWords.set(icon, words);
  }
  return words;
};

/** How far a word is from an icon's name, or null if it isn't about it. */
const getDistance = (word: string, { name, joined, tags }: SearchWords) => {
  if (name.includes(word)) {
    return 0;
  }
  if (name.some((other) => other.startsWith(word))) {
    return 1;
  }
  if (tags.includes(word)) {
    return 2;
  }
  // "javascript" is one word, "java script" two, and "sql" is in "mysql"
  if (word.length > 2 && joined.includes(word)) {
    return 3;
  }
  if (word.length > 2 && tags.some((other) => other.startsWith(word))) {
    return 4;
  }
  return null;
};

const getScore = (words: string[], icon: Icon) => {
  const iconWords = getSearchWords(icon);
  let score = iconWords.name.length / 10;
  for (const word of words) {
    const distance = getDistance(word, iconWords);
    if (distance === null) {
      return null;
    }
    score += distance;
  }
  return score;
};

/** The icons that match all words, best first. All of them without a query. */
export const searchIcons = (
  { icons, aliases }: IconCatalog,
  query: string,
  group: IconGroupId | null = null,
): Icon[] => {
  const inGroup = group
    ? icons.filter((icon) => icon.groups.includes(group))
    : icons;
  const words = toWords(query);
  if (!words.length) {
    return inGroup;
  }
  const otherWords = words.flatMap((word) =>
    Object.hasOwn(aliases, word) ? aliases[word].split(" ") : [word],
  );
  return inGroup
    .flatMap((icon) => {
      const scores = [
        getScore(words, icon),
        // "js" is JavaScript, but also in Next.js
        otherWords.join() !== words.join() ? getScore(otherWords, icon) : null,
      ].filter((score) => score !== null);
      return scores.length ? [{ icon, score: Math.min(...scores) }] : [];
    })
    .sort((a, b) => a.score - b.score)
    .map(({ icon }) => icon);
};
