import { getClient, isRedirectOf } from "../mcp/clients";
import { handleRequest } from "../mcp/handler";
import { createSealer, hashVerifier } from "../mcp/seal";

import { iconLibrary } from "./iconFixtures";

const ORIGIN = "https://draw.example";
const env = {
  secret: "test secret",
  icons: iconLibrary,
  firebase: { config: { apiKey: "x", projectId: "x" }, useEmulator: false },
};

const post = (path: string, body: unknown, headers?: HeadersInit) =>
  handleRequest(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      body: JSON.stringify(body),
      headers,
    }),
    env,
  );

const register = async (metadata: object) => {
  const response = await post("/oauth/register", {
    client_name: "Claude",
    ...metadata,
  });
  return { status: response.status, body: await response.json() };
};

const getQuery = async (clientId: string, changes: object = {}) =>
  new URLSearchParams({
    client_id: clientId,
    redirect_uri: "https://app.example/cb",
    response_type: "code",
    code_challenge: await hashVerifier("verifier"),
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
    ...changes,
  }).toString();

const describeRequest = async (query: string, origin = ORIGIN) => {
  const response = await post("/oauth/request", { query }, { Origin: origin });
  return { status: response.status, body: await response.json() };
};

describe("sign-in for AI apps", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("tells apps how to sign in", async () => {
    const response = await post("/mcp", {});
    expect(response.status).toBe(401);
    const [, address] = /resource_metadata="(.*)"/.exec(
      response.headers.get("WWW-Authenticate")!,
    )!;
    const resource = await (
      await handleRequest(new Request(address), env)
    ).json();
    expect(resource).toMatchObject({
      resource: `${ORIGIN}/mcp`,
      authorization_servers: [ORIGIN],
    });
  });

  it("shows who asks and where access goes", async () => {
    const { body } = await register({
      client_name: "Clau\u202ede\n",
      redirect_uris: ["https://app.example/cb"],
    });
    const { body: request } = await describeRequest(
      await getQuery(body.client_id, { state: "s" }),
    );
    expect(request.name).toBe("Claude");
    expect(request.host).toBe("app.example");
    expect(new URL(request.cancelUrl).searchParams.get("error")).toBe(
      "access_denied",
    );
    expect(new URL(request.cancelUrl).searchParams.get("state")).toBe("s");
  });

  it.each([
    // eslint-disable-next-line no-script-url
    "javascript:alert(1)",
    "data:text/html,x",
    "http://app.example/cb",
    "https://app.example/cb#x",
    "https://user:pass@app.example/cb",
    "nonsense",
  ])("refuses to register the redirect address %s", async (redirectUri) => {
    const { status, body } = await register({ redirect_uris: [redirectUri] });
    expect([status, body.error]).toEqual([400, "invalid_redirect_uri"]);
  });

  it.each([
    ["another redirect address", { redirect_uri: "https://evil.example/cb" }],
    ["no PKCE", { code_challenge: "" }],
    ["plain PKCE", { code_challenge_method: "plain" }],
    ["another site", { resource: "https://other.example/mcp" }],
    ["an unknown app", { client_id: "made-up" }],
  ])("refuses a request with %s", async (_, changes) => {
    const { body } = await register({
      redirect_uris: ["https://app.example/cb"],
    });
    const { status } = await describeRequest(
      await getQuery(body.client_id, changes),
    );
    expect(status).toBe(400);
  });

  it("answers only its own page", async () => {
    const { body } = await register({
      redirect_uris: ["https://app.example/cb"],
    });
    const query = await getQuery(body.client_id);
    expect((await describeRequest(query, "https://evil.example")).status).toBe(
      403,
    );
  });

  it("lets apps on a computer use any port, and nothing else", () => {
    const client = { name: "x", redirectUris: ["http://127.0.0.1/callback"] };
    expect(isRedirectOf(client, "http://127.0.0.1:5555/callback")).toBe(true);
    expect(isRedirectOf(client, "http://127.0.0.1:5555/other")).toBe(false);
    expect(isRedirectOf(client, "http://127.0.0.2:5555/callback")).toBe(false);
    const web = { name: "x", redirectUris: ["https://app.example/cb"] };
    expect(isRedirectOf(web, "https://app.example:444/cb")).toBe(false);
  });

  describe("apps known by the address of their details", () => {
    const CLIENT_ID = "https://claude.ai/oauth/client.json";
    const getFrom = async (clientId: string, answer: () => Response) => {
      const fetchMock = vi.fn(async () => answer());
      vi.stubGlobal("fetch", fetchMock);
      vi.spyOn(console, "error").mockImplementation(() => {});
      const sealer = await createSealer("s", ORIGIN);
      return { client: await getClient(sealer, clientId), fetchMock };
    };
    const details = (clientId: string) => () =>
      Response.json({
        client_id: clientId,
        client_name: "Claude",
        redirect_uris: ["https://claude.ai/cb"],
      });

    it("reads them", async () => {
      const { client, fetchMock } = await getFrom(
        CLIENT_ID,
        details(CLIENT_ID),
      );
      expect(client).toEqual({
        name: "Claude",
        redirectUris: ["https://claude.ai/cb"],
      });
      expect(fetchMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ redirect: "error" }),
      );
    });

    it("refuses details that are of another app, or too long", async () => {
      for (const answer of [
        details("https://claude.ai/oauth/other.json"),
        () => new Response("x".repeat(30_000)),
        () => new Response("nope", { status: 404 }),
      ]) {
        expect((await getFrom(CLIENT_ID, answer)).client).toBe(null);
      }
    });

    it.each([
      "https://127.0.0.1/x",
      "https://2130706433/x",
      "https://[::1]/x",
      "https://localhost/x",
      "https://db.internal/x",
      "https://claude.ai:8443/x",
      "https://claude.ai/",
    ])("doesn't ask %s", async (clientId) => {
      const { client, fetchMock } = await getFrom(clientId, details(clientId));
      expect(client).toBe(null);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("only takes tokens of its own, for what they are", async () => {
    const sealer = await createSealer("secret", ORIGIN);
    const client = { name: "x", redirectUris: [] };
    const sealed = await sealer.seal("client", client);
    expect(await sealer.unseal("client", sealed)).toEqual(client);
    expect(await sealer.unseal("access", sealed)).toBe(null);
    expect(await sealer.unseal("client", `${sealed.slice(0, -4)}AAAA`)).toBe(
      null,
    );
    for (const other of [
      await createSealer("other secret", ORIGIN),
      await createSealer("secret", "https://other.example"),
    ]) {
      expect(await other.unseal("client", sealed)).toBe(null);
    }
    vi.useFakeTimers();
    const short = await sealer.seal("client", client, 60);
    vi.setSystemTime(Date.now() + 61_000);
    expect(await sealer.unseal("client", short)).toBe(null);
    vi.useRealTimers();
  });

  it("stays off until it's set up", async () => {
    const response = await handleRequest(new Request(`${ORIGIN}/mcp`), {
      ...env,
      secret: "",
    });
    expect(response.status).toBe(503);
  });
});
