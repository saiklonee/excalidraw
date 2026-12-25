import type { LibraryItem, LibraryItems } from "@excalidraw/excalidraw/types";

import {
  applyLibraryChanges,
  createAccountLibrary,
} from "../../accounts/library";
import { RevisionConflictError } from "../../accounts/store";

const item = (id: string, name = id): LibraryItem => ({
  id,
  name,
  status: "unpublished",
  created: 1,
  elements: [{ id: `${id}-element`, versionNonce: 1 } as any],
});

const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => item(id));

const getIds = (items: LibraryItems) => items.map(({ id }) => id);

/** An account, that can be out of reach. */
const createAccount = (items: LibraryItems | null = null) => {
  let saved = items && {
    revision: 1,
    json: JSON.stringify({ libraryItems: items }),
  };
  const account = {
    isOffline: false,
    getItems: (): LibraryItems =>
      saved ? JSON.parse(saved.json).libraryItems : [],
    store: {
      loadLibrary: async () => {
        if (account.isOffline) {
          throw new Error("offline");
        }
        return saved;
      },
      saveLibrary: async (json: string, baseRevision: number) => {
        if (account.isOffline) {
          throw new Error("offline");
        }
        if ((saved?.revision ?? 0) !== baseRevision) {
          throw new RevisionConflictError();
        }
        saved = { revision: baseRevision + 1, json };
        return saved.revision;
      },
    },
  };
  return account;
};

/** What the editor does with a change. */
const change = async (
  library: ReturnType<typeof createAccountLibrary>,
  getNext: (items: LibraryItems) => LibraryItems,
) => {
  const { libraryItems } = await library.load({ source: "save" });
  await library.save({ libraryItems: getNext(libraryItems) });
};

describe("library of the account", () => {
  it("should do to one library what was done to another", () => {
    const renamed = item("a", "renamed");
    expect(
      applyLibraryChanges([a, b, c], [d, renamed, c], [item("x"), c, b, a]),
    ).toEqual([d, item("x"), c, renamed]);
    // changed here, removed elsewhere: it's kept
    expect(applyLibraryChanges([a, b], [renamed, b], [b])).toEqual([
      renamed,
      b,
    ]);
  });

  it("should keep what two devices add at the same time", async () => {
    const account = createAccount();
    const [one, two] = [1, 2].map(() => createAccountLibrary(account.store));
    await one.load({ source: "load" });
    await two.load({ source: "load" });
    await change(one, (items) => [a, ...items]);
    await change(two, (items) => [b, ...items]);
    expect(getIds(account.getItems())).toEqual(["b", "a"]);
  });

  it("should not bring back what another device removed", async () => {
    const account = createAccount([a, b]);
    const [one, two] = [1, 2].map(() => createAccountLibrary(account.store));
    await one.load({ source: "load" });
    await two.load({ source: "load" });
    await change(one, () => [b]);
    await change(two, (items) => [c, ...items]);
    expect(getIds(account.getItems())).toEqual(["c", "b"]);
  });

  it("should save later what couldn't be saved", async () => {
    const account = createAccount([a]);
    const library = createAccountLibrary(account.store);
    await library.load({ source: "load" });
    account.isOffline = true;
    await expect(change(library, (items) => [b, ...items])).rejects.toThrow();
    account.isOffline = false;
    // meanwhile, on another device
    await change(createAccountLibrary(account.store), (items) => [c, ...items]);
    await library.retry();
    expect(getIds(account.getItems())).toEqual(["b", "c", "a"]);

    account.isOffline = true;
    await expect(change(library, (items) => [d, ...items])).rejects.toThrow();
    account.isOffline = false;
    // with the next drawing that's opened
    const { libraryItems } = await library.load({ source: "load" });
    expect(getIds(libraryItems)).toEqual(["d", "b", "c", "a"]);
  });

  it("should not replace a library that couldn't be loaded", async () => {
    const account = createAccount([a]);
    const library = createAccountLibrary(account.store);
    account.isOffline = true;
    await expect(library.load({ source: "load" })).rejects.toThrow();
    await expect(change(library, () => [b])).rejects.toThrow();
    expect(getIds(account.getItems())).toEqual(["a"]);
    account.isOffline = false;
    await change(library, (items) => [b, ...items]);
    expect(getIds(account.getItems())).toEqual(["b", "a"]);
  });

  it("should add what isn't there yet", async () => {
    const account = createAccount([a]);
    await createAccountLibrary(account.store).add([a, b]);
    expect(getIds(account.getItems())).toEqual(["b", "a"]);
  });
});
