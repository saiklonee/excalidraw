/**
 * Stands in for `firebase/firestore` in the server's bundle (see
 * scripts/buildMcpServer.mjs), so that it can use the store of the app. The
 * lite version has no cache and no live updates, which a server has no use for.
 */
export * from "firebase/firestore/lite";
export {
  getDoc as getDocFromServer,
  getDocs as getDocsFromServer,
} from "firebase/firestore/lite";

export const onSnapshot = () => {
  throw new Error("There are no live updates on the server");
};
