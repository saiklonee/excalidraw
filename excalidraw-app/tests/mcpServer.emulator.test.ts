/**
 * The server for AI apps, with the official MCP client, against the Firebase
 * emulators. Skipped without them: see firebase-accounts/README.md.
 */
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";

import { createStore } from "../accounts/store";
import { createTeamStore } from "../accounts/teams/teamStore";
import { withStore } from "../mcp/firebaseUser";
import { handleRequest } from "../mcp/handler";
import { createSealer } from "../mcp/seal";

import { iconLibrary } from "./iconFixtures";

import type { Firestore } from "firebase/firestore";

import type { AccountStore } from "../accounts/store";
import type { InvitedRole, TeamAccess } from "../accounts/teams/teamStore";

import type { OAuthClientProvider } from "@modelcontextprotocol/client";

// as in the server's bundle
vi.mock("firebase/firestore", () => import("../mcp/firestoreLite"));
vi.setConfig({ testTimeout: 30_000 });

const ORIGIN = "https://draw.example";
const CALLBACK = "https://app.example/callback";
const firebase = {
  config: { apiKey: "demo", projectId: "demo-excalidraw" },
  useEmulator: true,
};
const env = { secret: "test secret", firebase, icons: iconLibrary };

const site = (path: string, init?: RequestInit) =>
  handleRequest(new Request(`${ORIGIN}${path}`, init), env);

const fetchSite = async (url: string | URL, init?: RequestInit) =>
  handleRequest(
    new Request(url, {
      ...init,
      // jsdom's isn't what Node's Request takes
      body:
        init?.body instanceof URLSearchParams
          ? init.body.toString()
          : init?.body,
      signal: undefined,
    }),
    env,
  );

/** As with Google. */
const signUp = async () => {
  const sub = Math.random().toString(36).slice(2);
  const email = `${sub}@example.com`;
  const response = await fetch(
    "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=demo",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        returnSecureToken: true,
        requestUri: "http://localhost",
        postBody: new URLSearchParams({
          providerId: "google.com",
          id_token: JSON.stringify({ sub, email, email_verified: true }),
        }).toString(),
      }),
    },
  );
  const { localId, idToken, refreshToken } = await response.json();
  return {
    user: { id: localId as string, name: "Ann", email },
    refreshToken: refreshToken as string,
    inStore: <T>(
      callback: (store: AccountStore, db: Firestore) => Promise<T>,
    ) => withStore(firebase, { uid: localId, idToken }, callback),
  };
};
type Account = Awaited<ReturnType<typeof signUp>>;

const askPage = (path: string, body: unknown, origin = ORIGIN) =>
  site(path, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const approve = async (
  account: Account,
  query: string,
  teamIds?: readonly string[],
) => {
  const response = await askPage("/oauth/approve", {
    query,
    firebaseToken: account.refreshToken,
    teamIds,
  });
  const answer = await response.json();
  expect(answer).toEqual({ redirectUrl: expect.any(String) });
  return new URL(answer.redirectUrl);
};

/** An app as the official library makes them. */
const createApp = () => {
  const saved: Record<string, any> = {};
  let authorizationURL: URL | undefined;
  const provider: OAuthClientProvider = {
    redirectUrl: CALLBACK,
    clientMetadata: { client_name: "Claude", redirect_uris: [CALLBACK] },
    state: () => "some state",
    clientInformation: () => saved.client,
    saveClientInformation: (client) => {
      saved.client = client;
    },
    tokens: () => saved.tokens,
    saveTokens: (tokens) => {
      saved.tokens = tokens;
    },
    redirectToAuthorization: (url) => {
      authorizationURL = url;
    },
    saveCodeVerifier: (verifier) => {
      saved.verifier = verifier;
    },
    codeVerifier: () => saved.verifier,
    saveDiscoveryState: (state) => {
      saved.discovery = state;
    },
    discoveryState: () => saved.discovery,
  };
  const createTransport = () =>
    new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      authProvider: provider,
      fetch: fetchSite,
    });
  const connect = async () => {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(createTransport());
    return client;
  };
  return {
    saved,
    connect,
    getQuery: () => authorizationURL!.search,
    start: async () => {
      await expect(connect()).rejects.toThrow();
      expect(authorizationURL!.href).toContain(`${ORIGIN}/connect?`);
    },
    finish: (redirect: URL) =>
      createTransport().finishAuth(redirect.searchParams),
  };
};

/** The live part isn't what's tested here. */
const noAccess: TeamAccess = {
  claim: async () => {},
  sync: async () => {},
  update: async () => {},
  join: async () => {},
  leave: async () => {},
  remove: async () => {},
};

const createTeam = ({ inStore, user }: Account, name: string) =>
  inStore((_, db) => createTeamStore(db, user.id, noAccess).create(name, user));

const joinTeam = async (
  owner: Account,
  id: string,
  role: InvitedRole,
  { inStore, user }: Account,
) => {
  let code = "";
  await owner.inStore((_, db) =>
    createTeamStore(db, owner.user.id, {
      ...noAccess,
      update: async (_, { invite }) => {
        code = invite!.code;
      },
    }).replaceInvite(
      { id, name: "Team", ownerId: owner.user.id, role: "owner" },
      role,
    ),
  );
  await inStore((_, db) =>
    createTeamStore(db, user.id, noAccess).join(id, { code, role }, user),
  );
};

const connectApp = async (account: Account, teamIds?: readonly string[]) => {
  const app = createApp();
  await app.start();
  await app.finish(await approve(account, app.getQuery(), teamIds));
  return { app, client: await app.connect() };
};

const call = async (client: Client, name: string, args: object = {}) => {
  const result: any = await client.callTool({
    name,
    arguments: args as Record<string, unknown>,
  });
  const { text } = result.content[0];
  return result.isError ? { error: text } : JSON.parse(text);
};

const postToken = (params: Record<string, string>) =>
  site("/oauth/token", {
    method: "POST",
    body: new URLSearchParams(params).toString(),
  });

(process.env.FIRESTORE_EMULATOR_HOST ? describe : describe.skip)(
  "server for AI apps",
  () => {
    it("lets an app draw, read and edit once it's allowed to", async () => {
      const account = await signUp();
      const { client } = await connectApp(account);
      const { tools } = await client.listTools();
      expect(tools.map(({ name }) => name).sort()).toEqual([
        "create_drawing",
        "create_folder",
        "edit_drawing",
        "find_icons",
        "list_drawings",
        "read_drawing",
        "rename_drawing",
        "rename_folder",
      ]);

      const folder = await call(client, "create_folder", { name: "Plans" });
      const drawing = await call(client, "create_drawing", {
        name: "Flow",
        inFolder: folder.id,
        shapes: [
          { id: "a", type: "rectangle", x: 0, y: 0, text: "Start" },
          { id: "b", type: "ellipse", x: 400, y: 0, text: "End" },
          { type: "arrow", from: "a", to: "b" },
        ],
      });
      expect(drawing.link).toBe(`${ORIGIN}/edit?file=${drawing.id}`);
      expect(drawing.shapeIds.slice(0, 2)).toEqual(["a", "b"]);

      expect(await call(client, "list_drawings")).toMatchObject({
        folders: [{ id: folder.id, name: "Plans" }],
        drawings: [{ id: drawing.id, name: "Flow", inFolder: folder.id }],
      });
      expect(
        (await call(client, "list_drawings", { search: "zzz" })).drawings,
      ).toEqual([]);

      await call(client, "edit_drawing", {
        id: drawing.id,
        update: [{ id: "b", text: "Done", y: 200 }],
      });
      const read = await call(client, "read_drawing", { id: drawing.id });
      expect(read.shapes[1]).toMatchObject({ id: "b", y: 200, text: "Done" });
      expect(read.shapes[2]).toMatchObject({ from: "a", to: "b" });

      // how it was is kept, with the name of who changed it
      await account.inStore(async (store) => {
        const { backup } = (await store.loadScene(drawing.id)).drawing;
        expect(backup).toMatchObject({ appName: "Claude", revision: 1 });
        expect(await store.loadBackup(drawing.id, 1)).toContain("End");
        expect(await store.listDrawings()).toHaveLength(1);
      });
    });

    it("lets an app use icons", async () => {
      const account = await signUp();
      const { client } = await connectApp(account);
      const { found } = await call(client, "find_icons", {
        searches: ["s3", "nothing like it"],
      });
      expect(found).toMatchObject([
        {
          search: "s3",
          icons: [{ id: "aws/amazon-s3", name: "Amazon S3" }, {}],
        },
        { search: "nothing like it", icons: [] },
      ]);

      const { id } = await call(client, "create_drawing", {
        name: "Photos",
        shapes: [
          { id: "s3", type: "icon", icon: found[0].icons[0].id, x: 0, y: 0 },
        ],
      });
      await call(client, "edit_drawing", {
        id,
        add: [
          { type: "icon", icon: "logos/mysql", x: 300, y: 0 },
          { type: "icon", icon: "aws/amazon-s3", x: 600, y: 0 },
        ],
      });
      expect(
        (await call(client, "read_drawing", { id })).shapes.map(
          ({ icon }: any) => icon,
        ),
      ).toEqual(["aws/amazon-s3", "logos/mysql", "aws/amazon-s3"]);
      expect(
        (
          await call(client, "edit_drawing", {
            id,
            add: [{ type: "icon", icon: "aws/s3", x: 0, y: 0 }],
          })
        ).error,
      ).toContain('"aws/amazon-s3"');

      await account.inStore(async (store) => {
        const { imageIds } = (await store.loadScene(id)).drawing;
        expect(imageIds).toHaveLength(2);
        for (const imageId of imageIds) {
          expect(await store.loadImage(imageId as any)).toMatchObject({
            mimeType: "image/svg+xml",
          });
        }
      });
    });

    it("tells the app what's wrong, and changes nothing", async () => {
      const account = await signUp();
      const { client } = await connectApp(account);
      const { id } = await call(client, "create_drawing", {
        name: "A",
        shapes: [{ id: "a", type: "rectangle", x: 0, y: 0 }],
      });
      expect(
        (
          await call(client, "edit_drawing", {
            id,
            update: [{ id: "a", x: 50 }, { id: "nope" }],
          })
        ).error,
      ).toContain("nope");
      expect((await call(client, "read_drawing", { id })).shapes[0].x).toBe(0);
      expect(
        (await call(client, "read_drawing", { id: "missing" })).error,
      ).toContain("no drawing");
      expect(
        (
          await call(client, "create_drawing", {
            name: "B",
            inFolder: "missing",
            shapes: [],
          })
        ).error,
      ).toContain("no folder");
    });

    it("uses the teams it's allowed to, as the person can", async () => {
      const account = await signUp();
      const other = await signUp();
      const own = await createTeam(account, "Own");
      const secret = await createTeam(account, "Secret");
      const viewed = await createTeam(other, "Viewed");
      await joinTeam(other, viewed, "viewer", account);
      const [secretDrawing, viewedDrawing] = await Promise.all(
        (
          [
            [account, secret],
            [other, viewed],
          ] as const
        ).map(([{ inStore }, id]) =>
          inStore((_, db) =>
            createStore(db, id, "teams").createDrawing("Theirs", null, {
              json: '{"elements":[]}',
              imageIds: [],
            }),
          ),
        ),
      );
      const { client } = await connectApp(account, [own, viewed]);
      const shapes = [{ type: "text", x: 0, y: 0, text: "Hi" }];

      const folder = await call(client, "create_folder", {
        name: "Plans",
        inFolder: own,
      });
      expect(folder.id.startsWith(`${own}:`)).toBe(true);
      const top = await call(client, "create_drawing", {
        name: "Top",
        inFolder: own,
        shapes: [],
      });
      const inside = await call(client, "create_drawing", {
        name: "Inside",
        inFolder: folder.id,
        shapes,
      });
      const idInTeam = inside.id.slice(own.length + 1);
      expect(inside.link).toBe(`${ORIGIN}/edit?team=${own}&file=${idInTeam}`);
      await call(client, "edit_drawing", { id: inside.id, add: shapes });
      const read = await call(client, "read_drawing", { id: inside.id });
      expect(read).toMatchObject({ link: inside.link, shapeCount: 2 });

      const list = await call(client, "list_drawings");
      expect(list.teams).toEqual([
        { id: own, name: "Own", canChange: true },
        { id: viewed, name: "Viewed", canChange: false },
      ]);
      expect(list.folders).toEqual([
        { id: folder.id, name: "Plans", inFolder: own },
      ]);
      expect(
        list.drawings.map(({ id, inFolder }: any) => [id, inFolder]).sort(),
      ).toEqual(
        [
          [top.id, own],
          [inside.id, folder.id],
          [`${viewed}:${viewedDrawing}`, viewed],
        ].sort(),
      );
      // not in the account
      await account.inStore(async (store) => {
        expect(await store.listDrawings()).toEqual([]);
      });

      await call(client, "read_drawing", { id: `${viewed}:${viewedDrawing}` });
      for (const [tool, args] of [
        ["edit_drawing", { id: `${viewed}:${viewedDrawing}`, add: shapes }],
        ["create_drawing", { name: "No", inFolder: viewed, shapes }],
      ] as const) {
        expect((await call(client, tool, args)).error).toContain("only view");
      }
      expect(
        (
          await call(client, "read_drawing", {
            id: `${secret}:${secretDrawing}`,
          })
        ).error,
      ).toContain("hasn't allowed");
      expect(
        (
          await call(client, "create_drawing", {
            name: "No",
            inFolder: secret,
            shapes,
          })
        ).error,
      ).toContain("no folder");

      // once they've left, that's it for the app as well
      await account.inStore((_, db) =>
        createTeamStore(db, account.user.id, noAccess).leave(viewed),
      );
      const { teams } = await call(client, "list_drawings");
      expect(teams).toHaveLength(1);
    });

    it("renames drawings and folders, and changes nothing else", async () => {
      const account = await signUp();
      const { client } = await connectApp(account);
      const folder = await call(client, "create_folder", { name: "Plans" });
      const inner = await call(client, "create_folder", {
        name: "Inner",
        inFolder: folder.id,
      });
      const drawing = await call(client, "create_drawing", {
        name: "Flow",
        inFolder: folder.id,
        shapes: [{ id: "a", type: "rectangle", x: 0, y: 0, text: "Start" }],
      });
      const load = () =>
        account.inStore(async (store) => ({
          scene: await store.loadScene(drawing.id),
          folders: await store.listFolders(),
        }));
      await account.inStore((store) => store.setShare(drawing.id, "view"));
      const before = await load();

      expect(
        await call(client, "rename_drawing", {
          id: drawing.id,
          name: "  New flow ",
        }),
      ).toEqual({ id: drawing.id, name: "New flow", link: drawing.link });
      expect(
        await call(client, "rename_folder", { id: inner.id, name: "Deeper" }),
      ).toEqual({ id: inner.id, name: "Deeper" });

      const after = await load();
      expect(after.scene).toEqual({
        ...before.scene,
        drawing: { ...before.scene.drawing, name: "New flow" },
      });
      expect(after.scene.drawing).toMatchObject({
        parentId: folder.id,
        share: "view",
        revision: 1,
      });
      expect(after.folders).toEqual(
        before.folders.map((item) =>
          item.id === inner.id ? { ...item, name: "Deeper" } : item,
        ),
      );
    });

    it("takes names of 1 to 200 characters", async () => {
      const account = await signUp();
      const { client } = await connectApp(account);
      const { id: folder } = await call(client, "create_folder", { name: "F" });
      const { id: drawing } = await call(client, "create_drawing", {
        name: "D",
        shapes: [],
      });
      const list = () => call(client, "list_drawings");
      for (const [tool, id, kind] of [
        ["rename_drawing", drawing, "drawings"],
        ["rename_folder", folder, "folders"],
      ] as const) {
        for (const name of ["x", "y".repeat(200)]) {
          await call(client, tool, { id, name });
          expect((await list())[kind][0].name).toBe(name);
        }
        const before = await list();
        for (const args of [
          { id, name: "" },
          { id, name: "   " },
          { id, name: "z".repeat(201) },
          { id },
        ]) {
          expect((await call(client, tool, args)).error).toContain("name");
        }
        expect(await list()).toEqual(before);
      }
    });

    it("renames only what the person may edit", async () => {
      const [account, other] = await Promise.all([signUp(), signUp()]);
      const create = (owner: Account, team?: string) =>
        owner.inStore(async (own, db) => {
          const store = team ? createStore(db, team, "teams") : own;
          const prefix = team ? `${team}:` : "";
          const scene = { json: '{"elements":[]}', imageIds: [] };
          return {
            drawing:
              prefix + (await store.createDrawing("Before", null, scene)),
            folder: prefix + (await store.createFolder("Before", null)),
          };
        });
      const own = await createTeam(account, "Own");
      const edited = await createTeam(other, "Edited");
      const viewed = await createTeam(other, "Viewed");
      const hidden = await createTeam(account, "Hidden");
      await joinTeam(other, edited, "editor", account);
      await joinTeam(other, viewed, "viewer", account);
      const items = {
        own: await create(account, own),
        edited: await create(other, edited),
        viewed: await create(other, viewed),
        hidden: await create(account, hidden),
        others: await create(other),
      };
      const { client } = await connectApp(account, [own, edited, viewed]);
      const rename = async ({ drawing, folder }: typeof items.own) => [
        await call(client, "rename_drawing", { id: drawing, name: "After" }),
        await call(client, "rename_folder", { id: folder, name: "After" }),
      ];

      for (const [team, ids] of [
        [own, items.own],
        [edited, items.edited],
      ] as const) {
        const link = `${ORIGIN}/edit?team=${team}&file=${
          ids.drawing.split(":")[1]
        }`;
        expect(await rename(ids)).toEqual([
          { id: ids.drawing, name: "After", link },
          { id: ids.folder, name: "After" },
        ]);
      }
      for (const { error } of await rename(items.viewed)) {
        expect(error).toContain("only view");
      }
      for (const { error } of await rename(items.hidden)) {
        expect(error).toContain("hasn't allowed");
      }
      const [drawing, folder] = await rename(items.others);
      expect(drawing.error).toContain("no drawing");
      expect(folder.error).toContain("no folder");
      // a team isn't a folder
      expect(
        (await call(client, "rename_folder", { id: own, name: "After" })).error,
      ).toContain("no folder");

      const getNames = (owner: Account, team?: string) =>
        owner.inStore(async (own, db) => {
          const store = team ? createStore(db, team, "teams") : own;
          return [
            ...(await store.listDrawings()),
            ...(await store.listFolders()),
          ].map(({ name }) => name);
        });
      expect(await getNames(account, own)).toEqual(["After", "After"]);
      expect(await getNames(other, edited)).toEqual(["After", "After"]);
      expect(await getNames(other, viewed)).toEqual(["Before", "Before"]);
      expect(await getNames(account, hidden)).toEqual(["Before", "Before"]);
      expect(await getNames(other)).toEqual(["Before", "Before"]);
    });

    it("doesn't rename what's in the trash", async () => {
      const account = await signUp();
      const { client } = await connectApp(account);
      const { id: folder } = await call(client, "create_folder", { name: "F" });
      const { id: inner } = await call(client, "create_folder", {
        name: "Inner",
        inFolder: folder,
      });
      const { id: inside } = await call(client, "create_drawing", {
        name: "Inside",
        inFolder: folder,
        shapes: [],
      });
      await account.inStore((store) => store.trash("folder", folder));
      for (const [tool, id] of [
        ["rename_drawing", inside],
        ["rename_folder", folder],
        ["rename_folder", inner],
      ] as const) {
        expect((await call(client, tool, { id, name: "New" })).error).toContain(
          "in the trash",
        );
      }
      await account.inStore(async (store) => {
        expect((await store.loadDrawing(inside)).name).toBe("Inside");
        expect(
          (await store.listFolders()).map(({ name }) => name).sort(),
        ).toEqual(["F", "Inner"]);
      });
    });

    it("keeps to what isn't in the trash", async () => {
      const account = await signUp();
      const { client } = await connectApp(account);
      const create = async (name: string, inFolder?: string) =>
        (await call(client, "create_drawing", { name, inFolder, shapes: [] }))
          .id as string;
      const { id: folder } = await call(client, "create_folder", { name: "F" });
      const inside = await create("Inside", folder);
      const alone = await create("Alone");
      const kept = await create("Kept");
      await account.inStore(async (store) => {
        await store.trash("folder", folder);
        await store.trash("drawing", alone);
      });

      const { folders, drawings } = await call(client, "list_drawings");
      expect(folders).toEqual([]);
      expect(drawings.map(({ id }: any) => id)).toEqual([kept]);
      const shapes = [{ type: "text", x: 0, y: 0, text: "Hi" }];
      for (const id of [inside, alone]) {
        for (const answer of [
          await call(client, "read_drawing", { id }),
          await call(client, "edit_drawing", { id, add: shapes }),
        ]) {
          expect(answer.error).toContain("in the trash");
        }
      }
      for (const [tool, args] of [
        ["create_folder", { name: "G", inFolder: folder }],
        ["create_drawing", { name: "G", inFolder: folder, shapes }],
      ] as const) {
        expect((await call(client, tool, args)).error).toContain(
          "in the trash",
        );
      }
      await account.inStore(async (store) => {
        expect((await store.loadDrawing(alone)).revision).toBe(1);
      });
    });

    it("keeps each account to itself", async () => {
      const [alice, bob] = await Promise.all([signUp(), signUp()]);
      const [a, b] = await Promise.all([connectApp(alice), connectApp(bob)]);
      const { id } = await call(a.client, "create_drawing", {
        name: "Secret",
        shapes: [],
      });
      expect((await call(b.client, "list_drawings")).drawings).toEqual([]);
      expect((await call(b.client, "read_drawing", { id })).error).toContain(
        "no drawing",
      );
    });

    it("shuts an app out as soon as it's disconnected", async () => {
      const account = await signUp();
      const { app, client } = await connectApp(account);
      const { refresh_token, access_token } = app.saved.tokens;
      const payload = await (
        await createSealer(env.secret, ORIGIN)
      ).unseal("access", access_token);
      await account.inStore((store) =>
        store.deleteConnection(payload!.connectionId),
      );
      await expect(call(client, "list_drawings")).rejects.toThrow();
      const refresh = await postToken({
        grant_type: "refresh_token",
        refresh_token,
        client_id: app.saved.client.client_id,
      });
      expect(refresh.status).toBe(400);
      expect((await refresh.json()).error).toBe("invalid_grant");
    });

    it("renews access with each refresh token", async () => {
      const account = await signUp();
      const { app } = await connectApp(account);
      const { client_id } = app.saved.client;
      const refresh = async (refresh_token: string) => {
        const response = await postToken({
          grant_type: "refresh_token",
          refresh_token,
          client_id,
        });
        return (await response.json()) as Record<string, any>;
      };
      const second = await refresh(app.saved.tokens.refresh_token);
      expect(second.expires_in).toBeGreaterThan(3000);
      const third = await refresh(second.refresh_token);
      app.saved.tokens = third;
      expect(
        (await call(await app.connect(), "list_drawings")).drawings,
      ).toEqual([]);
      // an old one means that someone copied it: access ends for both
      expect((await refresh(app.saved.tokens.refresh_token)).error).toBe(
        undefined,
      );
      expect((await refresh(second.refresh_token)).error).toBe("invalid_grant");
      expect((await refresh(third.refresh_token)).error).toBe("invalid_grant");
    });

    it("gives access only for the code, to the app that asked", async () => {
      const account = await signUp();
      const app = createApp();
      await app.start();
      const redirect = await approve(account, app.getQuery());
      expect(redirect.origin + redirect.pathname).toBe(CALLBACK);
      expect(redirect.searchParams.get("state")).toBe("some state");
      expect(redirect.searchParams.get("iss")).toBe(ORIGIN);

      const right = {
        grant_type: "authorization_code",
        code: redirect.searchParams.get("code")!,
        client_id: app.saved.client.client_id,
        redirect_uri: CALLBACK,
        code_verifier: app.saved.verifier,
      };
      for (const wrong of [
        { code: "made up" },
        { client_id: "someone else" },
        { redirect_uri: "https://evil.example/callback" },
        { code_verifier: "x".repeat(43) },
        { code: right.code, grant_type: "refresh_token" },
      ]) {
        expect((await postToken({ ...right, ...wrong })).status).toBe(400);
      }
      expect((await postToken(right)).status).toBe(200);
      expect((await postToken(right)).status).toBe(400);
    });

    it("refuses a sign-in that isn't one", async () => {
      const app = createApp();
      await app.start();
      const response = await askPage("/oauth/approve", {
        query: app.getQuery(),
        firebaseToken: "made up",
      });
      expect(response.status).toBe(401);
    });
  },
);
