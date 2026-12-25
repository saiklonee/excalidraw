import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { SceneTooLargeError } from "../accounts/chunks";
import { getEditURL } from "../accounts/router";
import { DrawingMissingError, RevisionConflictError } from "../accounts/store";
import { matchesSearch } from "../accounts/search";
import { canWriteIn } from "../accounts/teams/teamData";
import {
  getDepth,
  isInTrash,
  MAX_DRAWINGS,
  MAX_FOLDER_DEPTH,
} from "../accounts/tree";

import { ICON_GROUPS, searchIcons } from "../icons/catalog";
import { toIconImage } from "../icons/iconElements";

import {
  createElements,
  describeElements,
  editElements,
  MAX_SHAPES_PER_CALL,
  newShapeSchema,
  ShapeError,
  shapeUpdateSchema,
} from "./shapes";

import type { AccountStore } from "../accounts/store";
import type { Team } from "../accounts/teams/teamData";
import type { Drawing, Folder, ParentId } from "../accounts/types";
import type { IconLibrary } from "./iconLibrary";
import type { IconImages, NewShape } from "./shapes";

const MAX_TRIES = 3;

const INSTRUCTIONS = `Diagrams and sketches in the person's own Excalidraw account.

Laying out a drawing:
- Units are pixels; x grows to the right and y downwards.
- Put labels in shapes with "text" rather than as separate text shapes. A box for a few words is about 200 by 80.
- Leave 100 or more between shapes, and more where an arrow has a label.
- Show services, products, databases, people and devices as icons: look up all you need with find_icons in one go, then add shapes of the type "icon". Each comes with its name below it; give "text" to say what it's for instead.
- Icons are 80 by 80, and names up to 150 wide, so put them 220 or more apart. Lay flows out from left to right, as an arrow that goes down crosses the name.
- Join shapes with arrows by id ("from", "to"): they then stay attached when shapes move.
- Later shapes cover earlier ones, so add backgrounds first.
- Text in several languages works. Emoji do too, sparingly.

Teams the person is in may be listed as well. Their drawings are seen by everyone in the team, so put new ones there only if asked to.

Read a drawing before editing it. Give people the link you get back, so they can open the drawing. Nothing here deletes drawings or folders: people do that themselves.`;

/** Something to tell the app. Other errors are ours. */
class ToolError extends Error {}

const name = z.string().trim().min(1).max(200);
const itemId = z.string().regex(/^[\w:-]{1,128}$/);
const inFolder = itemId
  .optional()
  .describe(
    "Id of the folder or team to put it in. Top level of the person's own if left out",
  );

/** The account, for which `team` is `null`, or a team. */
type Place = { team: Team | null; store: AccountStore };

/** Items of a team have its id in theirs, as that's where to look. */
const TEAM_ITEM_ID = /^([^:]+):([^:]+)$/;

const getErrorMessage = (error: any) => {
  if (error instanceof ToolError || error instanceof ShapeError) {
    return error.message;
  }
  if (error instanceof SceneTooLargeError) {
    return "The drawing would be too large to save.";
  }
  if (error instanceof DrawingMissingError) {
    return "There's no drawing with that id. It may have been deleted.";
  }
  if (error instanceof RevisionConflictError) {
    return "The person is changing the drawing right now. Try again in a moment.";
  }
  if (error?.code === "resource-exhausted") {
    return "The site has reached its limit for today. Try again tomorrow.";
  }
  console.error(error);
  return "Something went wrong on our side. Nothing was changed.";
};

const run = async (action: () => Promise<unknown>) => {
  try {
    const result = await action();
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result) }],
    };
  } catch (error) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: getErrorMessage(error) }],
    };
  }
};

/** Up to this many for each search. */
const MAX_ICONS = 6;

/** Loads what the icons among the shapes need, by the ids of the icons. */
const loadIconImages = async (
  library: IconLibrary,
  shapes: readonly NewShape[] = [],
): Promise<IconImages> => {
  const ids = new Set(
    shapes.flatMap(({ type, icon }) => (type === "icon" && icon ? [icon] : [])),
  );
  if (!ids.size) {
    return new Map();
  }
  const catalog = await library.getCatalog();
  const icons = new Map(catalog.icons.map((icon) => [icon.id, icon]));
  return new Map(
    await Promise.all(
      [...ids].map(async (id) => {
        const icon = icons.get(id);
        if (!icon) {
          const similar = searchIcons(catalog, id.split("/").at(-1)!)
            .slice(0, MAX_ICONS)
            .map(({ id }) => `"${id}"`);
          throw new ToolError(
            `There's no icon "${id}". ${
              similar.length
                ? `There's ${similar.join(", ")}.`
                : "Look for one with find_icons."
            }`,
          );
        }
        return [id, await toIconImage(icon, await library.getSVG(id))] as const;
      }),
    ),
  );
};

const getImageIds = (elements: readonly ExcalidrawElement[]) => [
  ...new Set(
    elements.flatMap((element) =>
      element.type === "image" && element.fileId ? [element.fileId] : [],
    ),
  ),
];

export const createServer = ({
  store,
  loadTeams,
  icons,
  origin,
  appName,
}: {
  store: AccountStore;
  /** those that the app may use */
  loadTeams: () => Promise<{ team: Team; store: AccountStore }[]>;
  icons: IconLibrary;
  origin: string;
  /** who's asking, as the person knows it */
  appName: string;
}) => {
  const server = new McpServer(
    { name: "excalidraw", title: "Excalidraw", version: "1.0.0" },
    { instructions: INSTRUCTIONS },
  );
  const account: Place = { team: null, store };
  let teamPlaces: ReturnType<typeof loadTeams> | null = null;
  const getTeamPlaces = () => (teamPlaces ??= loadTeams());

  const toId = ({ team }: Place, id: string) =>
    team ? `${team.id}:${id}` : id;
  const getLink = ({ team }: Place, id: string) =>
    `${origin}${getEditURL(id, team?.id)}`;

  /** Finds out where the folder or drawing is. */
  const locate = async (id: string): Promise<{ place: Place; id: string }> => {
    const [, teamId, idInTeam] = TEAM_ITEM_ID.exec(id) ?? [];
    if (!teamId) {
      return { place: account, id };
    }
    const place = (await getTeamPlaces()).find(
      ({ team }) => team.id === teamId,
    );
    if (!place) {
      throw new ToolError(
        "The person isn't in that team, or hasn't allowed access to it. They can disconnect and connect again to allow it.",
      );
    }
    return { place, id: idInTeam };
  };

  const checkCanWrite = ({ team }: Place) => {
    if (team && !canWriteIn(team)) {
      throw new ToolError(
        `The person can only view the drawings of the team "${team.name}".`,
      );
    }
  };

  /** Where something new goes. */
  const openFolder = async (inFolder: string | undefined) => {
    let place = account;
    let folderId: ParentId = null;
    if (inFolder !== undefined) {
      const located = await locate(inFolder);
      ({ place, id: folderId } = located);
      if (!place.team) {
        const team = (await getTeamPlaces()).find(
          ({ team }) => team.id === inFolder,
        );
        if (team) {
          place = team;
          folderId = null;
        }
      }
    }
    checkCanWrite(place);
    const folders = await place.store.listFolders();
    const folder = folders.find((folder) => folder.id === folderId);
    if (folderId !== null && !folder) {
      throw new ToolError(`There's no folder with the id "${inFolder}".`);
    }
    if (folder && isInTrash(folders, folder)) {
      throw new ToolError("That folder is in the trash. Use another one.");
    }
    return { place, folderId, folders };
  };

  const checkNotInTrash = async ({ store }: Place, drawing: Drawing) => {
    if (await store.isInTrash(drawing)) {
      throw new ToolError(
        "That drawing is in the trash. The person can restore it from there.",
      );
    }
  };

  server.registerTool(
    "list_drawings",
    {
      title: "List drawings and folders",
      description:
        "Lists the folders and drawings in the account, and of the teams the app may use, with their ids. The latest changed come first.",
      inputSchema: z.object({
        search: z.string().max(200).optional().describe("Part of a name"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ search }) =>
      run(async () => {
        const teamPlaces = await getTeamPlaces();
        const lists = await Promise.all(
          [account, ...teamPlaces].map(async (place) => {
            const [folders, drawings] = await Promise.all([
              place.store.listFolders(),
              place.store.listDrawings(),
            ]);
            const matches = (item: Folder | Drawing) =>
              !isInTrash(folders, item) &&
              matchesSearch(item.name, search ?? "");
            // the top level of a team goes by the team's id
            const getParent = ({ parentId }: Folder | Drawing) =>
              parentId === null
                ? place.team?.id ?? null
                : toId(place, parentId);
            return {
              folders: folders.filter(matches).map((folder) => ({
                id: toId(place, folder.id),
                name: folder.name,
                inFolder: getParent(folder),
              })),
              drawings: drawings.filter(matches).map((drawing) => ({
                updatedAt: drawing.updatedAt,
                item: {
                  id: toId(place, drawing.id),
                  name: drawing.name,
                  inFolder: getParent(drawing),
                  changed: new Date(drawing.updatedAt).toISOString(),
                  link: getLink(place, drawing.id),
                },
              })),
            };
          }),
        );
        return {
          ...(teamPlaces.length > 0 && {
            teams: teamPlaces.map(({ team }) => ({
              id: team.id,
              name: team.name,
              canChange: canWriteIn(team),
            })),
          }),
          folders: lists.flatMap(({ folders }) => folders),
          drawings: lists
            .flatMap(({ drawings }) => drawings)
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map(({ item }) => item),
        };
      }),
  );

  server.registerTool(
    "read_drawing",
    {
      title: "Read a drawing",
      description: `Gives the shapes in a drawing, back to front: ids, positions, texts and what arrows join. Up to ${MAX_SHAPES_PER_CALL} at a time.`,
      inputSchema: z.object({
        id: itemId,
        start: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('"next" of the previous part'),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ id: itemId, start = 0 }) =>
      run(async () => {
        const { place, id } = await locate(itemId);
        const { drawing, json } = await place.store.loadScene(id);
        await checkNotInTrash(place, drawing);
        const shapes = describeElements(JSON.parse(json).elements);
        const end = start + MAX_SHAPES_PER_CALL;
        return {
          name: drawing.name,
          link: getLink(place, id),
          shapeCount: shapes.length,
          shapes: shapes.slice(start, end),
          ...(end < shapes.length && { next: end }),
        };
      }),
  );

  server.registerTool(
    "create_folder",
    {
      title: "Create a folder",
      description: "Creates a folder for drawings.",
      inputSchema: z.object({
        name,
        inFolder,
      }),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    ({ name, inFolder }) =>
      run(async () => {
        const { place, folderId, folders } = await openFolder(inFolder);
        if (getDepth(folders, folderId) >= MAX_FOLDER_DEPTH) {
          throw new ToolError(
            `Folders can be ${MAX_FOLDER_DEPTH} deep, so this one can't have more in it.`,
          );
        }
        return {
          id: toId(place, await place.store.createFolder(name, folderId)),
        };
      }),
  );

  server.registerTool(
    "find_icons",
    {
      title: "Find icons",
      description:
        "Finds icons to use in drawings, by name or by what they show: AWS, Azure and Google Cloud services, databases, company and product logos, and general ones such as a user or a server.",
      inputSchema: z.object({
        searches: z
          .array(z.string().min(1).max(100))
          .min(1)
          .max(50)
          .describe('One for each icon, such as ["s3", "postgres", "user"]'),
        group: z
          .enum(ICON_GROUPS.map(({ id }) => id))
          .optional()
          .describe("Looks only there"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ searches, group }) =>
      run(async () => {
        const catalog = await icons.getCatalog();
        return {
          found: searches.map((search) => ({
            search,
            icons: searchIcons(catalog, search, group)
              .slice(0, MAX_ICONS)
              .map(({ id, name }) => ({ id, name })),
          })),
        };
      }),
  );

  /** Uploads icons that a drawing doesn't have yet. */
  const saveIcons = (
    { store }: Place,
    images: IconImages,
    savedIds: readonly string[] = [],
    sharedDrawingId?: string,
  ) =>
    Promise.all(
      [...images.values()].flatMap(({ file }) =>
        savedIds.includes(file.id)
          ? []
          : [store.saveImage(file, sharedDrawingId)],
      ),
    );

  server.registerTool(
    "create_drawing",
    {
      title: "Create a drawing",
      description:
        "Creates a drawing from shapes, icons, arrows and text. Returns its id and link.",
      inputSchema: z.object({
        name,
        inFolder,
        shapes: z.array(newShapeSchema).max(MAX_SHAPES_PER_CALL),
      }),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    ({ name, inFolder, shapes }) =>
      run(async () => {
        const images = await loadIconImages(icons, shapes);
        const { elements, addedIds } = createElements(shapes, images);
        const { place, folderId, folders } = await openFolder(inFolder);
        const drawings = await place.store.listDrawings();
        if (
          drawings.filter((drawing) => !isInTrash(folders, drawing)).length >=
          MAX_DRAWINGS
        ) {
          throw new ToolError(
            `The ${
              place.team ? "team" : "account"
            } has ${MAX_DRAWINGS} drawings, which is the most it can have. The person has to delete one first.`,
          );
        }
        await saveIcons(place, images);
        const id = await place.store.createDrawing(name, folderId, {
          json: JSON.stringify({
            type: "excalidraw",
            version: 2,
            source: origin,
            elements,
            appState: {},
          }),
          imageIds: getImageIds(elements),
        });
        return {
          id: toId(place, id),
          link: getLink(place, id),
          shapeIds: addedIds,
        };
      }),
  );

  server.registerTool(
    "edit_drawing",
    {
      title: "Edit a drawing",
      description:
        "Removes, adds and changes shapes in a drawing, in that order: all of it, or nothing if something's wrong. Moving a shape takes its label and the arrows attached to it along. The person can go back to how it was before.",
      inputSchema: z.object({
        id: itemId,
        remove: z
          .array(z.string().max(200))
          .max(MAX_SHAPES_PER_CALL)
          .optional()
          .describe("Ids of shapes"),
        add: z.array(newShapeSchema).max(MAX_SHAPES_PER_CALL).optional(),
        update: z
          .array(shapeUpdateSchema)
          .max(MAX_SHAPES_PER_CALL)
          .optional()
          .describe("Only what's given changes"),
      }),
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    ({ id: itemId, add, update, remove }) =>
      run(async () => {
        if (!add?.length && !update?.length && !remove?.length) {
          throw new ToolError('Give something to "add", "update" or "remove".');
        }
        const { place, id } = await locate(itemId);
        checkCanWrite(place);
        const images = await loadIconImages(icons, add);
        for (let tries = 1; ; tries++) {
          const { drawing, json } = await place.store.loadScene(id);
          await checkNotInTrash(place, drawing);
          const scene = JSON.parse(json);
          const { elements, addedIds } = editElements(
            scene.elements,
            { add, update, remove },
            images,
          );
          await saveIcons(
            place,
            images,
            getImageIds(scene.elements),
            drawing.share ? id : undefined,
          );
          try {
            await place.store.saveSceneAsApp(id, {
              json: JSON.stringify({ ...scene, elements }),
              imageIds: getImageIds(elements),
              baseRevision: drawing.revision,
              appName,
            });
            return { link: getLink(place, id), addedIds };
          } catch (error) {
            // saved by the person meanwhile: again, on top of that
            if (
              !(error instanceof RevisionConflictError) ||
              tries === MAX_TRIES
            ) {
              throw error;
            }
          }
        }
      }),
  );

  server.registerTool(
    "rename_drawing",
    {
      title: "Rename a drawing",
      description:
        "Changes the name of a drawing, and nothing else. Its link stays the same.",
      inputSchema: z.object({
        id: itemId,
        name,
      }),
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    ({ id: itemId, name }) =>
      run(async () => {
        const { place, id } = await locate(itemId);
        checkCanWrite(place);
        await checkNotInTrash(place, await place.store.loadDrawing(id));
        await place.store.rename("drawing", id, name);
        return { id: itemId, name, link: getLink(place, id) };
      }),
  );

  server.registerTool(
    "rename_folder",
    {
      title: "Rename a folder",
      description:
        "Changes the name of a folder, and nothing else. Not for teams.",
      inputSchema: z.object({
        id: itemId,
        name,
      }),
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    ({ id: itemId, name }) =>
      run(async () => {
        const { place, id } = await locate(itemId);
        checkCanWrite(place);
        const folders = await place.store.listFolders();
        const folder = folders.find((folder) => folder.id === id);
        if (!folder) {
          throw new ToolError(`There's no folder with the id "${itemId}".`);
        }
        if (isInTrash(folders, folder)) {
          throw new ToolError(
            "That folder is in the trash. The person can restore it from there.",
          );
        }
        await place.store.rename("folder", id, name);
        return { id: itemId, name };
      }),
  );

  return server;
};
