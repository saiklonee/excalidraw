import { matchesSearch } from "../../accounts/search";

describe("search", () => {
  it.each([
    ["System design", "sys", true],
    ["System design", "DESIGN system", true],
    ["System design", "design plan", false],
    ["Café menu", "cafe", true],
    ["Cafe menu", "café", true],
    ["Plan (v2.1)", "(v2", true],
    ["設計図", "計", true],
    ["Anything", "  ", true],
  ])("should look for %j by %j", (name, search, isFound) => {
    expect(matchesSearch(name, search)).toBe(isFound);
  });
});
