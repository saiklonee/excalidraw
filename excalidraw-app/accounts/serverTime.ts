/**
 * The time according to the site's server. The device's clock can be wrong,
 * which must not get anything deleted early.
 */
export const getServerTime = async (): Promise<number> => {
  const response = await fetch("/", { method: "HEAD", cache: "no-store" });
  const time = Date.parse(response.headers.get("Date") ?? "");
  if (Number.isNaN(time)) {
    throw new Error("The server didn't say what time it is");
  }
  return time;
};
