/**
 * Teams and moving drawings to them. Runs against the emulators: see
 * firebase-accounts/README.md.
 */
import { get, ref, set } from "firebase/database";

import { createTeamAccess } from "../../accounts/live/teamAccess";
import { createStore } from "../../accounts/store";
import { moveDrawing, PlaceFullError } from "../../accounts/teams/moveDrawing";
import { canWriteIn, loadTeam } from "../../accounts/teams/teamData";
import { createTeamStore, loadInvite } from "../../accounts/teams/teamStore";
import * as tree from "../../accounts/tree";

import {
  connectDatabase,
  connectFirestore,
  createImage,
  DATABASE_EMULATOR,
  FIRESTORE_EMULATOR,
  getEmail,
  newUid,
} from "./emulator";

import type { Team } from "../../accounts/teams/teamData";
import type {
  Invite,
  InvitedRole,
  TeamAccess,
  TeamMember,
} from "../../accounts/teams/teamStore";

const denied = { code: "permission-denied" };

vi.setConfig({ testTimeout: 60_000 });

const createPerson = (name: string) => {
  const id = newUid();
  const db = connectFirestore(id);
  const database = connectDatabase(id);
  const access = createTeamAccess(database);
  return {
    user: { id, name, email: getEmail(id) },
    db,
    database,
    access,
    teams: createTeamStore(db, id, access),
    store: createStore(db, id),
  };
};
type Person = ReturnType<typeof createPerson>;

const scene = { json: '{"elements":[]}', imageIds: [] as string[] };

/** What a list has once `isDone`. */
const waitFor = <T>(
  watch: (
    onItems: (items: T) => void,
    onError: (error: Error) => void,
  ) => () => void,
  isDone: (items: T) => boolean,
) =>
  new Promise<T>((resolve, reject) => {
    const stop = watch((items) => {
      if (isDone(items)) {
        setTimeout(() => stop());
        resolve(items);
      }
    }, reject);
  });

const getTeams = ({ teams }: Person, count: number) =>
  waitFor<Team[]>(teams.watchTeams, (items) => items.length === count);
const getMembers = ({ teams }: Person, teamId: string, count: number) =>
  waitFor<TeamMember[]>(
    (...args) => teams.watchMembers(teamId, ...args),
    (items) => items.length === count,
  );
const getInvites = ({ teams }: Person, teamId: string) =>
  waitFor<Invite[]>(
    (...args) => teams.watchInvites(teamId, ...args),
    () => true,
  );

const createTeam = async (owner: Person, name = "Design") => {
  const id = await owner.teams.create(name, owner.user);
  return (await loadTeam(owner.db, id, owner.user.id))!;
};

const addMember = async (owner: Person, team: Team, role: InvitedRole) => {
  await owner.teams.replaceInvite(team, role);
  const [{ code }] = await getInvites(owner, team.id);
  const person = createPerson(role);
  const invite = await loadInvite(person.db, team.id, code);
  await person.teams.join(team.id, invite!, person.user);
  return {
    ...person,
    team: (await loadTeam(person.db, team.id, person.user.id))!,
    content: createStore(person.db, team.id, "teams"),
    invite: invite!,
  };
};

const canDrawLive = ({ database }: Person, teamId: string) =>
  set(ref(database, `teams/${teamId}/live/d1/pointers/m1`), "{}").then(
    () => true,
    () => false,
  );

const canSeeLive = ({ database }: Person, teamId: string) =>
  get(ref(database, `teams/${teamId}/live/d1/members`)).then(
    () => true,
    () => false,
  );

(FIRESTORE_EMULATOR && DATABASE_EMULATOR ? describe : describe.skip)(
  "teams",
  () => {
    it("should be made, and joined with an invite", async () => {
      const owner = createPerson("Ann");
      const team = await createTeam(owner);
      expect(team).toEqual({
        id: team.id,
        name: "Design",
        ownerId: owner.user.id,
        role: "owner",
      });
      expect(await getTeams(owner, 1)).toEqual([team]);

      const editor = await addMember(owner, team, "editor");
      const viewer = await addMember(owner, team, "viewer");
      expect(editor.invite.teamName).toBe("Design");
      expect(await getTeams(viewer, 1)).toEqual([{ ...team, role: "viewer" }]);
      expect([owner, editor, viewer].length).toBe(3);
      expect([team, editor.team, viewer.team].map(canWriteIn)).toEqual([
        true,
        true,
        false,
      ]);

      const members = await getMembers(owner, team.id, 3);
      expect(
        members.map(({ name, email, role }) => [name, email, role]).sort(),
      ).toEqual(
        [
          ["Ann", owner.user.email, "owner"],
          ["editor", editor.user.email, "editor"],
          ["viewer", viewer.user.email, "viewer"],
        ].sort(),
      );

      const id = await editor.content.createDrawing("Plan", null, scene);
      expect((await viewer.content.loadScene(id)).drawing.name).toBe("Plan");
      await expect(viewer.content.rename("drawing", id, "No")).rejects.toEqual(
        expect.objectContaining(denied),
      );
      expect(await canDrawLive(editor, team.id)).toBe(true);
      expect(await canDrawLive(viewer, team.id)).toBe(false);
      expect(await canSeeLive(viewer, team.id)).toBe(true);

      // once more changes nothing
      await editor.teams.join(team.id, editor.invite, editor.user);
      expect(await getTeams(editor, 1)).toHaveLength(1);
    });

    it("should replace invites, so that the previous ones don't work", async () => {
      const owner = createPerson("Ann");
      const team = await createTeam(owner);
      await owner.teams.replaceInvite(team, "editor");
      const [first] = await getInvites(owner, team.id);
      await owner.teams.replaceInvite(team, "viewer");
      const [second, ...others] = await getInvites(owner, team.id);
      expect(others).toEqual([]);
      expect(second.role).toBe("viewer");

      const stranger = createPerson("Eve");
      expect(await loadInvite(stranger.db, team.id, first.code)).toBeNull();
      expect(await loadInvite(stranger.db, "../users", first.code)).toBeNull();
      await expect(
        stranger.teams.join(team.id, first, stranger.user),
      ).rejects.toThrow();
      await expect(
        stranger.teams.join(
          team.id,
          { ...second, role: "editor" },
          stranger.user,
        ),
      ).rejects.toThrow();
      expect(await loadTeam(stranger.db, team.id, stranger.user.id)).toBeNull();
      expect(await canSeeLive(stranger, team.id)).toBe(false);
    });

    it("should show a new name to members and in the invite", async () => {
      const owner = createPerson("Ann");
      const team = await createTeam(owner);
      const viewer = await addMember(owner, team, "viewer");
      await owner.teams.rename(team, "Product");
      const teams = await waitFor<Team[]>(
        viewer.teams.watchTeams,
        ([team]) => team?.name === "Product",
      );
      expect(teams).toHaveLength(1);
      const invite = await loadInvite(viewer.db, team.id, viewer.invite.code);
      expect(invite?.teamName).toBe("Product");
    });

    it("should take away what a member could do, and the invite", async () => {
      const owner = createPerson("Ann");
      const team = await createTeam(owner);
      const member = await addMember(owner, team, "editor");
      const id = await member.content.createDrawing("Plan", null, scene);

      await owner.teams.setRole(team, member.user.id, "viewer");
      await expect(
        member.content.rename("drawing", id, "No"),
      ).rejects.toMatchObject(denied);
      expect(await canDrawLive(member, team.id)).toBe(false);
      expect(await canSeeLive(member, team.id)).toBe(true);
      // which would make them an editor again
      expect(
        await loadInvite(member.db, team.id, member.invite.code),
      ).toBeNull();

      await owner.teams.setRole(team, member.user.id, "editor");
      await member.content.rename("drawing", id, "Yes");
      expect(await canDrawLive(member, team.id)).toBe(true);

      await owner.teams.removeMember(team, member.user.id);
      await expect(member.content.loadScene(id)).rejects.toMatchObject(denied);
      expect(await canSeeLive(member, team.id)).toBe(false);
      // what they made stays
      const content = createStore(owner.db, team.id, "teams");
      expect(await content.listDrawings()).toHaveLength(1);
      // and they don't look there anymore
      expect(await getTeams(member, 0)).toEqual([]);
    });

    it("should change nothing if live access can't be taken away", async () => {
      const owner = createPerson("Ann");
      const team = await createTeam(owner);
      const member = await addMember(owner, team, "editor");
      const failing: TeamAccess = {
        ...owner.access,
        update: () => Promise.reject(new Error("no connection")),
      };
      await expect(
        createTeamStore(owner.db, owner.user.id, failing).removeMember(
          team,
          member.user.id,
        ),
      ).rejects.toThrow("no connection");
      expect(await loadTeam(member.db, team.id, member.user.id)).not.toBeNull();
      expect(await canDrawLive(member, team.id)).toBe(true);
    });

    it("should bring live access in line with the members", async () => {
      const owner = createPerson("Ann");
      const team = await createTeam(owner);
      const member = await addMember(owner, team, "editor");
      const stranger = createPerson("Eve");
      // e.g. what joining left behind when it was cut short
      await stranger.access.join(team.id, stranger.user.id, member.invite);
      await set(
        ref(owner.database, `teams/${team.id}/members/${member.user.id}`),
        {
          role: "viewer",
        },
      );
      await owner.teams.syncAccess(team);
      expect(await canDrawLive(member, team.id)).toBe(true);
      expect(await canSeeLive(stranger, team.id)).toBe(false);
    });

    it("should let members leave, but not the owner", async () => {
      const owner = createPerson("Ann");
      const team = await createTeam(owner);
      const member = await addMember(owner, team, "editor");
      await member.teams.leave(team.id);
      expect(await getTeams(member, 0)).toEqual([]);
      expect(await getMembers(owner, team.id, 1)).toHaveLength(1);
      expect(await canSeeLive(member, team.id)).toBe(false);
      await expect(owner.teams.leave(team.id)).rejects.toMatchObject(denied);
      // back with the same invite
      await member.teams.join(team.id, member.invite, member.user);
      expect(await getTeams(member, 1)).toHaveLength(1);
    });

    it("should be deleted with all that's in them, also after a cut", async () => {
      const owner = createPerson("Ann");
      const team = await createTeam(owner);
      const member = await addMember(owner, team, "editor");
      const folderId = await member.content.createFolder("Work", null);
      const image = createImage("image-1");
      await member.content.saveImage(image);
      const id = await member.content.createDrawing("Plan", folderId, {
        ...scene,
        imageIds: [image.id],
      });
      await expect(member.teams.delete(team.id)).rejects.toThrow();

      // as if that was as far as it got
      await owner.access.remove(team.id);
      await owner.teams.delete(team.id);
      expect(await getTeams(owner, 0)).toEqual([]);
      expect(await getTeams(member, 0)).toEqual([]);
      expect(
        await loadInvite(member.db, team.id, member.invite.code),
      ).toBeNull();
      await expect(member.content.loadScene(id)).rejects.toMatchObject(denied);
    });

    it("should be deleted or left before their account goes", async () => {
      const ann = createPerson("Ann");
      const bo = createPerson("Bo");
      const own = await createTeam(ann, "Own");
      const other = await createTeam(bo, "Other");
      await bo.teams.replaceInvite(other, "viewer");
      const [invite] = await getInvites(bo, other.id);
      await ann.teams.join(other.id, invite, ann.user);

      await ann.teams.leaveAll();
      expect(await getTeams(ann, 0)).toEqual([]);
      expect(await loadTeam(ann.db, own.id, ann.user.id)).toBeNull();
      expect(await getMembers(bo, other.id, 1)).toHaveLength(1);
    });
  },
);

(FIRESTORE_EMULATOR && DATABASE_EMULATOR ? describe : describe.skip)(
  "moving a drawing",
  () => {
    const nothing = () => Promise.resolve();

    const setUp = async () => {
      const owner = createPerson("Ann");
      const team = await createTeam(owner);
      const content = createStore(owner.db, team.id, "teams");
      const image = createImage("image-1");
      await owner.store.saveImage(image);
      const id = await owner.store.createDrawing("Plan", null, {
        json: '{"elements":[1]}',
        imageIds: [image.id],
      });
      const drawing = await owner.store.loadDrawing(id);
      return { ...owner, team, content, image, drawing };
    };

    it("should take it to a team with its images, and back", async () => {
      const { store, content, image, drawing } = await setUp();
      const newId = await moveDrawing(store, content, drawing, nothing);
      expect(await store.listDrawings()).toEqual([]);
      const moved = await content.loadScene(newId);
      expect(moved.json).toBe('{"elements":[1]}');
      expect(moved.drawing).toMatchObject({
        name: "Plan",
        parentId: null,
        share: null,
      });
      const loaded = await content.loadImage(image.id);
      expect(loaded?.dataURL).toBe(image.dataURL);
      expect(await store.loadImage(image.id)).toBeNull();

      await moveDrawing(content, store, moved.drawing, nothing);
      expect(await content.listDrawings()).toEqual([]);
      expect(await store.listDrawings()).toHaveLength(1);
    });

    it("should take along what's saved meanwhile", async () => {
      const { store, content, drawing } = await setUp();
      let saves = 0;
      const newId = await moveDrawing(store, content, drawing, async () => {
        if (saves < 2) {
          saves++;
          await store.saveScene(drawing.id, {
            json: `{"elements":[${saves + 1}]}`,
            imageIds: [],
            baseRevision: saves,
            saveId: "",
            previousSaveIds: [],
          });
        }
      });
      const { json } = await content.loadScene(newId);
      expect(json).toBe('{"elements":[3]}');
    });

    it("should lose nothing if it's cut short", async () => {
      const { store, content, drawing, image } = await setUp();
      const cutShort = {
        ...content,
        createDrawing: () => Promise.reject(new Error("no connection")),
      };
      await expect(
        moveDrawing(store, cutShort, drawing, nothing),
      ).rejects.toThrow("no connection");
      await expect(
        moveDrawing(store, content, drawing, () =>
          Promise.reject(new Error("no connection")),
        ),
      ).rejects.toThrow("no connection");
      const kept = await store.loadScene(drawing.id);
      expect(kept.drawing.trashedAt).toBeNull();
      expect(await store.loadImage(image.id)).not.toBeNull();
    });

    it("should be refused where there's no room, or no right", async () => {
      const owner = await setUp();
      const { store, content, drawing, team } = owner;
      const full = {
        ...content,
        listDrawings: async () =>
          Array.from({ length: tree.MAX_DRAWINGS }, () => drawing),
      };
      await expect(
        moveDrawing(store, full, drawing, nothing),
      ).rejects.toBeInstanceOf(PlaceFullError);

      const viewer = await addMember(owner, team, "viewer");
      const id = await viewer.store.createDrawing("Mine", null, scene);
      await expect(
        moveDrawing(
          viewer.store,
          viewer.content,
          await viewer.store.loadDrawing(id),
          nothing,
        ),
      ).rejects.toMatchObject(denied);
      expect(await viewer.store.listDrawings()).toHaveLength(1);
    });
  },
);
