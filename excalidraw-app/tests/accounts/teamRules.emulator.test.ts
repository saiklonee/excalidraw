/**
 * Who can do what in a team, as in firebase-accounts/firestore.rules and
 * database.rules.json. Runs against the emulators: see
 * firebase-accounts/README.md.
 */
import { get, ref, remove, set } from "firebase/database";
import {
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";

import {
  connectDatabase,
  connectFirestore,
  DATABASE_EMULATOR,
  FIRESTORE_EMULATOR,
  getEmail,
  newAnonymousUid,
  newUid,
} from "./emulator";

import type { Firestore } from "firebase/firestore";

const denied = { code: "permission-denied" };

vi.setConfig({ testTimeout: 60_000 });

const CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const newId = () =>
  Array.from(
    { length: 20 },
    () => CHARS[Math.floor(Math.random() * CHARS.length)],
  ).join("");

const team = (ownerId: string) => ({
  name: "Team",
  ownerId,
  createdAt: serverTimestamp(),
});
const member = (uid: string, role: string, inviteCode?: string) => ({
  role,
  name: "Ann",
  email: getEmail(uid),
  joinedAt: serverTimestamp(),
  ...(inviteCode && { inviteCode }),
});
const drawing = {
  name: "Plan",
  parentId: null,
  revision: 1,
  saveId: "",
  chunkCount: 1,
  imageIds: [],
  updatedAt: serverTimestamp(),
};

const createTeam = async (db: Firestore, uid: string, id = newId()) => {
  const batch = writeBatch(db);
  batch.set(doc(db, `teams/${id}`), team(uid));
  batch.set(doc(db, `teams/${id}/members/${uid}`), member(uid, "owner"));
  await batch.commit();
  return id;
};

(FIRESTORE_EMULATOR ? describe : describe.skip)("the rules of teams", () => {
  const newUser = () => {
    const uid = newUid();
    return { uid, db: connectFirestore(uid) };
  };

  const setup = async () => {
    const owner = newUser();
    const id = await createTeam(owner.db, owner.uid);
    const path = `teams/${id}`;
    const join = async (role: string) => {
      const code = newId();
      await setDoc(doc(owner.db, `${path}/invites/${code}`), {
        role,
        teamName: "Team",
        createdAt: serverTimestamp(),
      });
      const user = newUser();
      await setDoc(
        doc(user.db, `${path}/members/${user.uid}`),
        member(user.uid, role, code),
      );
      await deleteDoc(doc(owner.db, `${path}/invites/${code}`));
      return user;
    };
    await setDoc(doc(owner.db, `${path}/drawings/a`), drawing);
    const anonymousUid = newAnonymousUid();
    return {
      id,
      path,
      owner,
      editor: await join("editor"),
      viewer: await join("viewer"),
      outsiders: [
        newUser(),
        { uid: anonymousUid, db: connectFirestore(anonymousUid) },
        { uid: "nobody", db: connectFirestore(null) },
      ],
    };
  };

  it("should keep outsiders out of everything", async () => {
    const { id, path, owner, editor, outsiders } = await setup();
    for (const { uid, db } of outsiders) {
      for (const place of [
        path,
        `${path}/drawings/a`,
        `${path}/members/${owner.uid}`,
        `${path}/members/${editor.uid}`,
        `users/${editor.uid}/teams/${id}`,
      ]) {
        await expect(getDoc(doc(db, place))).rejects.toMatchObject(denied);
        await expect(deleteDoc(doc(db, place))).rejects.toMatchObject(denied);
      }
      for (const place of [
        "teams",
        `${path}/drawings`,
        `${path}/folders`,
        `${path}/images`,
        `${path}/members`,
        `${path}/invites`,
        `${path}/drawings/a/chunks`,
        `${path}/drawings/a/comments`,
        `${path}/drawings/a/backup`,
      ]) {
        await expect(getDocs(collection(db, place))).rejects.toMatchObject(
          denied,
        );
      }
      for (const group of ["drawings", "members", "invites", "chunks"]) {
        await expect(getDocs(collectionGroup(db, group))).rejects.toMatchObject(
          denied,
        );
      }
      await expect(
        setDoc(doc(db, `${path}/drawings/b`), drawing),
      ).rejects.toMatchObject(denied);
      await expect(
        updateDoc(doc(db, `${path}/drawings/a`), { name: "x" }),
      ).rejects.toMatchObject(denied);
      await expect(
        updateDoc(doc(db, path), { name: "x" }),
      ).rejects.toMatchObject(denied);
      // making oneself a member
      for (const data of [
        member(uid, "owner"),
        member(uid, "editor"),
        member(uid, "viewer", newId()),
        member(uid, "editor", ".."),
      ]) {
        await expect(
          setDoc(doc(db, `${path}/members/${uid}`), data),
        ).rejects.toMatchObject(denied);
      }
      await expect(
        setDoc(doc(db, `${path}/invites/${newId()}`), {
          role: "editor",
          teamName: "x",
          createdAt: serverTimestamp(),
        }),
      ).rejects.toMatchObject(denied);
      // taking over the team
      await expect(createTeam(db, uid, id)).rejects.toMatchObject(denied);
    }
  });

  it("should let members do what their role says", async () => {
    const { path, owner, editor, viewer } = await setup();
    for (const { db } of [owner, editor]) {
      const ref = doc(db, `${path}/drawings/${newId()}`);
      await setDoc(ref, drawing);
      await updateDoc(ref, { share: "edit" });
      await setDoc(doc(db, `${path}/folders/f`), {
        name: "Folder",
        parentId: null,
        updatedAt: serverTimestamp(),
      });
      await getDocs(collection(db, `${path}/drawings`));
      await deleteDoc(ref);
    }
    for (const place of [path, `${path}/drawings/a`, `${path}/folders/f`]) {
      expect((await getDoc(doc(viewer.db, place))).exists()).toBe(true);
    }
    await getDocs(collection(viewer.db, `${path}/drawings`));
    await getDocs(collection(viewer.db, `${path}/drawings/a/chunks`));

    const refusedWrites = [
      () => setDoc(doc(viewer.db, `${path}/drawings/b`), drawing),
      () => updateDoc(doc(viewer.db, `${path}/drawings/a`), { name: "x" }),
      () => updateDoc(doc(viewer.db, `${path}/drawings/a`), { share: "edit" }),
      () =>
        updateDoc(doc(viewer.db, `${path}/drawings/a`), {
          revision: 2,
          updatedAt: serverTimestamp(),
        }),
      () => deleteDoc(doc(viewer.db, `${path}/drawings/a`)),
      () => deleteDoc(doc(viewer.db, `${path}/folders/f`)),
      () => deleteDoc(doc(viewer.db, `${path}/drawings/a/chunks/0`)),
      () => deleteDoc(doc(viewer.db, `${path}/images/a`)),
    ];
    for (const write of refusedWrites) {
      await expect(write()).rejects.toMatchObject(denied);
    }
  });

  it("should let every member comment, also if it isn't shared", async () => {
    const { path, viewer, editor } = await setup();
    const ref = doc(viewer.db, `${path}/drawings/a/comments/c`);
    await setDoc(ref, {
      threadId: null,
      authorId: viewer.uid,
      authorName: "Ann",
      text: "Hello",
      createdAt: serverTimestamp(),
      isResolved: false,
      x: 0,
      y: 0,
    });
    await updateDoc(doc(viewer.db, `${path}/drawings/a`), {
      commentedAt: serverTimestamp(),
    });
    expect(
      (await getDocs(collection(editor.db, `${path}/drawings/a/comments`)))
        .size,
    ).toBe(1);
  });

  it("should leave managing the team to its owner", async () => {
    const { id, path, owner, editor, viewer } = await setup();
    for (const { uid, db } of [editor, viewer]) {
      await expect(
        updateDoc(doc(db, path), { name: "x" }),
      ).rejects.toMatchObject(denied);
      await expect(deleteDoc(doc(db, path))).rejects.toMatchObject(denied);
      for (const role of ["owner", "editor", "viewer"]) {
        await expect(
          updateDoc(doc(db, `${path}/members/${uid}`), { role, name: "x" }),
        ).rejects.toMatchObject(denied);
      }
      await expect(
        updateDoc(doc(db, `${path}/members/${uid}`), { role: "owner" }),
      ).rejects.toMatchObject(denied);
      await expect(
        getDocs(collection(db, `${path}/members`)),
      ).rejects.toMatchObject(denied);
      await expect(
        getDocs(collection(db, `${path}/invites`)),
      ).rejects.toMatchObject(denied);
      await expect(
        setDoc(doc(db, `${path}/invites/${newId()}`), {
          role: "editor",
          teamName: "x",
          createdAt: serverTimestamp(),
        }),
      ).rejects.toMatchObject(denied);
      await expect(
        deleteDoc(doc(db, `${path}/members/${owner.uid}`)),
      ).rejects.toMatchObject(denied);
      await expect(createTeam(db, uid, id)).rejects.toMatchObject(denied);
    }
    await expect(
      deleteDoc(doc(viewer.db, `${path}/members/${editor.uid}`)),
    ).rejects.toMatchObject(denied);

    const { db } = owner;
    await updateDoc(doc(db, path), { name: "New name" });
    await expect(
      updateDoc(doc(db, path), { ownerId: editor.uid }),
    ).rejects.toMatchObject(denied);
    expect((await getDocs(collection(db, `${path}/members`))).size).toBe(3);
    await updateDoc(doc(db, `${path}/members/${viewer.uid}`), {
      role: "editor",
    });
    await updateDoc(doc(viewer.db, `${path}/drawings/a`), { name: "x" });
    for (const change of [{ role: "owner" }, { role: "x" }, { name: "x" }]) {
      await expect(
        updateDoc(doc(db, `${path}/members/${viewer.uid}`), change),
      ).rejects.toMatchObject(denied);
    }
    // the team can't be left without an owner
    await expect(
      deleteDoc(doc(db, `${path}/members/${owner.uid}`)),
    ).rejects.toMatchObject(denied);
    await expect(
      updateDoc(doc(db, `${path}/members/${owner.uid}`), { role: "viewer" }),
    ).rejects.toMatchObject(denied);
  });

  it("should let people in with the invite only, and as it says", async () => {
    const { path, owner } = await setup();
    const code = newId();
    const invite = doc(owner.db, `${path}/invites/${code}`);
    await setDoc(invite, {
      role: "viewer",
      teamName: "Team",
      createdAt: serverTimestamp(),
    });
    const { uid, db } = newUser();
    expect((await getDoc(doc(db, invite.path))).data()!.teamName).toBe("Team");
    const ref = doc(db, `${path}/members/${uid}`);
    for (const data of [
      member(uid, "editor", code),
      member(uid, "owner", code),
      member(uid, "viewer", newId()),
      { ...member(uid, "viewer", code), email: "boss@example.com" },
      { ...member(uid, "viewer", code), extra: 1 },
    ]) {
      await expect(setDoc(ref, data)).rejects.toMatchObject(denied);
    }
    await expect(
      setDoc(
        doc(db, `${path}/members/${newUid()}`),
        member(uid, "viewer", code),
      ),
    ).rejects.toMatchObject(denied);
    const anonymousUid = newAnonymousUid();
    const anonymous = connectFirestore(anonymousUid);
    await expect(
      setDoc(
        doc(anonymous, `${path}/members/${anonymousUid}`),
        member(anonymousUid, "viewer", code),
      ),
    ).rejects.toMatchObject(denied);

    await setDoc(ref, member(uid, "viewer", code));
    await getDoc(doc(db, `${path}/drawings/a`));
    // removed, and the link replaced
    await deleteDoc(invite);
    await deleteDoc(doc(owner.db, ref.path));
    await expect(getDoc(doc(db, `${path}/drawings/a`))).rejects.toMatchObject(
      denied,
    );
    await expect(
      getDocs(collection(db, `${path}/drawings`)),
    ).rejects.toMatchObject(denied);
    await expect(
      setDoc(ref, member(uid, "viewer", code)),
    ).rejects.toMatchObject(denied);
  });

  it("should let members leave, and the owner delete the team", async () => {
    const { path, owner, editor } = await setup();
    await deleteDoc(doc(editor.db, `${path}/members/${editor.uid}`));
    await expect(
      getDoc(doc(editor.db, `${path}/drawings/a`)),
    ).rejects.toMatchObject(denied);

    const batch = writeBatch(owner.db);
    batch.delete(doc(owner.db, path));
    batch.delete(doc(owner.db, `${path}/members/${owner.uid}`));
    await batch.commit();
    await expect(getDoc(doc(owner.db, path))).rejects.toMatchObject(denied);
  });

  it("should open a shared drawing for whoever has the link, and no other", async () => {
    const { path, owner, outsiders } = await setup();
    await setDoc(doc(owner.db, `${path}/drawings/b`), drawing);
    await updateDoc(doc(owner.db, `${path}/drawings/a`), { share: "view" });
    for (const { db } of outsiders) {
      expect((await getDoc(doc(db, `${path}/drawings/a`))).exists()).toBe(true);
      await getDocs(collection(db, `${path}/drawings/a/chunks`));
      await expect(getDoc(doc(db, `${path}/drawings/b`))).rejects.toMatchObject(
        denied,
      );
      for (const drawings of [
        collection(db, `${path}/drawings`),
        query(collection(db, `${path}/drawings`), where("name", "==", "Plan")),
      ]) {
        await expect(getDocs(drawings)).rejects.toMatchObject(denied);
      }
      await expect(getDoc(doc(db, path))).rejects.toMatchObject(denied);
      await expect(
        updateDoc(doc(db, `${path}/drawings/a`), { name: "x" }),
      ).rejects.toMatchObject(denied);
    }
  });

  it("should not mix up teams and accounts", async () => {
    const { uid, db } = newUser();
    // a team's rules don't apply to an account, nor to anything else
    const victim = newUser();
    await setDoc(doc(victim.db, `users/${victim.uid}/drawings/a`), drawing);
    for (const place of [
      `users/${victim.uid}/members/${uid}`,
      `users/${victim.uid}/teams/${newId()}`,
      `other/${uid}/drawings/a`,
      `teams/${victim.uid}`,
    ]) {
      await expect(
        setDoc(doc(db, place), member(uid, "owner")),
      ).rejects.toMatchObject(denied);
    }
    await expect(createTeam(db, uid, victim.uid)).rejects.toMatchObject(denied);
    await expect(
      getDoc(doc(db, `users/${victim.uid}/drawings/a`)),
    ).rejects.toMatchObject(denied);
    await expect(
      setDoc(doc(db, `other/${uid}/drawings/a`), drawing),
    ).rejects.toMatchObject(denied);
  });
});

(DATABASE_EMULATOR ? describe : describe.skip)("live in teams", () => {
  const refused = /permission.denied/i;
  const element = (version: number) => ({ version, nonce: 1, json: "{}" });
  const present = (canEdit: boolean) => ({ name: "Bob", canEdit, joinedAt: 1 });

  const setup = async () => {
    const id = newId();
    const path = `teams/${id}`;
    const ownerUid = newUid();
    const owner = connectDatabase(ownerUid);
    await set(ref(owner, `${path}/ownerId`), ownerUid);
    const join = async (role: string) => {
      const uid = newUid();
      const db = connectDatabase(uid);
      const code = newId();
      await set(ref(owner, `${path}/invite`), { code, role });
      await set(ref(db, `${path}/members/${uid}`), { code, role });
      return { uid, db, code };
    };
    const editor = await join("editor");
    const viewer = await join("viewer");
    return {
      path,
      live: `${path}/live/drawing`,
      ownerUid,
      owner,
      editor,
      viewer,
      outsider: connectDatabase(newUid()),
      nobody: connectDatabase(null),
    };
  };

  it("should keep outsiders out", async () => {
    const { path, live, viewer, outsider, nobody } = await setup();
    for (const db of [outsider, nobody]) {
      for (const place of [
        "teams",
        path,
        live,
        `${path}/live`,
        `${path}/invite`,
        `${path}/members`,
        `${path}/ownerId`,
      ]) {
        await expect(get(ref(db, place))).rejects.toThrow(refused);
        await expect(remove(ref(db, place))).rejects.toThrow(refused);
      }
      for (const [place, value] of [
        ["ownerId", "x"],
        ["invite", { code: newId(), role: "editor" }],
        ["members/x", { role: "editor", code: viewer.code }],
        ["live/drawing/access", "edit"],
        ["live/drawing/elements/a", element(1)],
        ["live/drawing/members/b", present(false)],
      ] as const) {
        await expect(set(ref(db, `${path}/${place}`), value)).rejects.toThrow(
          refused,
        );
      }
    }
  });

  it("should let members do what their role says", async () => {
    const { live, owner, editor, viewer } = await setup();
    for (const [index, db] of [owner, editor.db].entries()) {
      await set(ref(db, `${live}/elements/a`), element(index + 1));
      await set(ref(db, `${live}/members/m${index}`), present(true));
      await set(ref(db, `${live}/pointers/m${index}`), "{}");
      await get(ref(db, live));
    }
    await get(ref(viewer.db, live));
    await set(ref(viewer.db, `${live}/members/v`), present(false));
    for (const [place, value] of [
      ["elements/a", element(9)],
      ["elements/a", null],
      ["pointers/v", "{}"],
      ["access", "edit"],
      ["members/v", present(true)],
      ["", null],
    ] as const) {
      await expect(
        set(ref(viewer.db, `${live}/${place}`), value),
      ).rejects.toThrow(refused);
    }
    await remove(ref(editor.db, live));
  });

  it("should leave managing the team to its owner", async () => {
    const { path, ownerUid, owner, editor, viewer } = await setup();
    for (const { uid, db } of [editor, viewer]) {
      for (const [place, value] of [
        ["ownerId", uid],
        ["invite", { code: newId(), role: "editor" }],
        [`members/${uid}`, { role: "editor" }],
        [`members/${uid}`, { role: "editor", code: viewer.code }],
        [`members/${newUid()}`, { role: "viewer", code: viewer.code }],
        ["", null],
      ] as const) {
        await expect(set(ref(db, `${path}/${place}`), value)).rejects.toThrow(
          refused,
        );
      }
      await expect(get(ref(db, `${path}/members`))).rejects.toThrow(refused);
      await expect(get(ref(db, `${path}/invite`))).rejects.toThrow(refused);
    }
    await expect(
      remove(ref(editor.db, `${path}/members/${viewer.uid}`)),
    ).rejects.toThrow(refused);
    // the owner's stays the owner's
    await expect(set(ref(owner, `${path}/ownerId`), "x")).rejects.toThrow(
      refused,
    );
    expect(
      Object.keys((await get(ref(owner, `${path}/members`))).val()).sort(),
    ).toEqual([editor.uid, viewer.uid].sort());
    await set(ref(owner, `${path}/members/${viewer.uid}/role`), "editor");
    await set(ref(viewer.db, `${path}/live/drawing/elements/b`), element(1));
    await remove(ref(owner, path));
    await expect(get(ref(editor.db, `${path}/live/drawing`))).rejects.toThrow(
      refused,
    );
    expect(ownerUid).toBeTruthy();
  });

  it("should shut out who's removed, also with the old code", async () => {
    const { path, live, owner, viewer } = await setup();
    await set(ref(owner, `${path}/invite`), { code: newId(), role: "viewer" });
    await remove(ref(owner, `${path}/members/${viewer.uid}`));
    await expect(get(ref(viewer.db, live))).rejects.toThrow(refused);
    await expect(
      set(ref(viewer.db, `${path}/members/${viewer.uid}`), {
        role: "viewer",
        code: viewer.code,
      }),
    ).rejects.toThrow(refused);
  });

  it("should let who's removed take themselves off the list", async () => {
    const { live, path, owner, editor, viewer } = await setup();
    await set(ref(editor.db, `${live}/members/e`), present(true));
    await set(ref(editor.db, `${live}/pointers/e`), "{}");
    await remove(ref(owner, `${path}/members/${editor.uid}`));
    await expect(
      set(ref(editor.db, `${live}/members/e`), present(true)),
    ).rejects.toThrow(refused);
    await expect(
      set(ref(editor.db, `${live}/pointers/e`), "{}"),
    ).rejects.toThrow(refused);
    await remove(ref(editor.db, `${live}/members/e`));
    await remove(ref(editor.db, `${live}/pointers/e`));
    expect((await get(ref(viewer.db, `${live}/members`))).val()).toBeNull();
  });

  it("should open for whoever has the link once it's shared", async () => {
    const { live, path, editor, nobody } = await setup();
    await set(ref(editor.db, `${live}/access`), "view");
    await get(ref(nobody, live));
    await set(ref(nobody, `${live}/members/n`), present(false));
    await expect(
      set(ref(nobody, `${live}/elements/a`), element(1)),
    ).rejects.toThrow(refused);
    await expect(get(ref(nobody, `${path}/live/other`))).rejects.toThrow(
      refused,
    );
    await set(ref(editor.db, `${live}/access`), "edit");
    await set(ref(nobody, `${live}/elements/a`), element(1));
    await remove(ref(editor.db, live));
    await expect(get(ref(nobody, live))).rejects.toThrow(refused);
  });

  it("should take a team from its maker only", async () => {
    const uid = newUid();
    const db = connectDatabase(uid);
    await expect(set(ref(db, "teams/short/ownerId"), uid)).rejects.toThrow(
      refused,
    );
    await expect(
      set(ref(db, `teams/${newId()}/ownerId`), newUid()),
    ).rejects.toThrow(refused);
    // without an invite there's no code that fits
    const id = newId();
    await set(ref(db, `teams/${id}/ownerId`), uid);
    const otherUid = newUid();
    for (const data of [{ role: "editor" }, { role: "editor", code: "" }]) {
      await expect(
        set(
          ref(connectDatabase(otherUid), `teams/${id}/members/${otherUid}`),
          data,
        ),
      ).rejects.toThrow(refused);
    }
    const anonymousUid = newAnonymousUid();
    await expect(
      set(
        ref(connectDatabase(anonymousUid), `teams/${newId()}/ownerId`),
        anonymousUid,
      ),
    ).rejects.toThrow(refused);
  });
});
