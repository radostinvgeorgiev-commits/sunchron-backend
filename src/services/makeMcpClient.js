// A small client of the official Make MCP server over stateless Streamable
// HTTP: https://developers.make.com/mcp-server . The address is fixed; the
// token never goes anywhere else.
export const MAKE_MCP_URL = "https://mcp.make.com";
const PROTOCOL_VERSION = "2025-06-18";
const MAX_RESPONSE_LENGTH = 200_000;

export class MakeMcpError extends Error {
  // `definite` means that Make surely did not run anything.
  constructor(message, status = 502, code = "MAKE_MCP_ERROR", { definite = false } = {}) {
    super(message);
    this.name = "MakeMcpError";
    this.status = status;
    this.code = code;
    this.definite = definite;
  }
}

// The answer is one JSON message or an event stream that carries it.
function messageWithId(text, contentType, id) {
  const candidates = contentType.includes("text/event-stream")
    ? text
        .split(/\r?\n\r?\n/u)
        .map((event) =>
          event
            .split(/\r?\n/u)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim())
            .join("\n"),
        )
    : [text];
  for (const candidate of candidates) {
    try {
      const message = JSON.parse(candidate);
      if (message?.id === id) return message;
    } catch {
      // A keep-alive or another event.
    }
  }
  return null;
}

export function createMakeMcpClient({ accessToken, fetchImpl = fetch } = {}) {
  let nextId = 0;
  let mcpSessionId = "";

  async function send(method, params, { notification = false, timeoutMs = 20_000 } = {}) {
    const id = notification ? undefined : (nextId += 1);
    let response;
    let text;
    try {
      response = await fetchImpl(MAKE_MCP_URL, {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": PROTOCOL_VERSION,
          ...(mcpSessionId ? { "Mcp-Session-Id": mcpSessionId } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          ...(notification ? {} : { id }),
          method,
          ...(params ? { params } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await response.text();
    } catch {
      throw new MakeMcpError("Make не отговори навреме.", 504, "MAKE_MCP_UNREACHABLE");
    }
    if (!response.ok) {
      const refused = [400, 401, 403, 404].includes(response.status);
      throw new MakeMcpError(
        response.status === 401 || response.status === 403
          ? "Make отказа достъпа. Свържи Make отново."
          : "Make не прие заявката.",
        response.status,
        response.status === 401 || response.status === 403 ? "MAKE_MCP_AUTH_FAILED" : "MAKE_MCP_REJECTED",
        { definite: refused },
      );
    }
    mcpSessionId = response.headers.get("mcp-session-id") || mcpSessionId;
    if (notification) return null;
    const message =
      text.length <= MAX_RESPONSE_LENGTH
        ? messageWithId(text, response.headers.get("content-type") || "", id)
        : null;
    if (!message) {
      throw new MakeMcpError("Make върна неясен отговор.", 502, "MAKE_MCP_BAD_ANSWER");
    }
    if (message.error) {
      // Unknown method or wrong arguments: the call was not executed.
      const definite = [-32601, -32602].includes(message.error.code);
      throw new MakeMcpError("Make върна грешка.", 502, "MAKE_MCP_REJECTED", { definite });
    }
    return message.result || {};
  }

  return Object.freeze({
    async connect() {
      await send("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "NovariumAI", version: "1.0.0" },
      });
      await send("notifications/initialized", undefined, { notification: true });
    },
    async listTools() {
      const tools = [];
      let cursor;
      for (let page = 0; page < 5; page += 1) {
        const result = await send("tools/list", cursor ? { cursor } : {});
        tools.push(...(Array.isArray(result.tools) ? result.tools : []));
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      return tools;
    },
    // Sent exactly once. Make holds the call for up to about 40 seconds.
    callTool: (name, args) =>
      send("tools/call", { name, arguments: args }, { timeoutMs: 45_000 }),
  });
}
