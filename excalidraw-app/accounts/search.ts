const toSearchable = (text: string) =>
  text
    .normalize("NFKD")
    // "é" is found with "e"
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/** Whether a name has all the words, or parts of words, in any order. */
export const matchesSearch = (name: string, search: string) => {
  const searchable = toSearchable(name);
  return toSearchable(search)
    .split(/\s+/)
    .every((word) => searchable.includes(word));
};
