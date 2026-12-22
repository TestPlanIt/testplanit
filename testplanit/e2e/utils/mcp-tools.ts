import path from "node:path";

/**
 * Runs MCP tools from the server's own source (packages/mcp-server) against
 * the app under test, so a spec asserts on what an agent receives.
 */

const TOOLS_DIR = path.resolve(
  __dirname,
  "../../../packages/mcp-server/src/tools"
);

export interface McpEnv {
  apiUrl: string;
  apiToken: string;
}

interface McpToolResult {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
}

type McpToolHandler = (args: Record<string, unknown>) => Promise<McpToolResult>;

interface McpToolRegistry {
  registerTool(name: string, config: unknown, handler: McpToolHandler): void;
}

type RegisterTool = (server: McpToolRegistry, deps: { env: McpEnv }) => void;

const RUN_TOOL_MODULES: Array<[file: string, register: string]> = [
  ["runs/list", "registerRunsList"],
  ["runs/get", "registerRunsGet"],
  ["runs/cases", "registerRunsCasesList"],
];

export type McpToolCaller = <T>(
  name: string,
  args: Record<string, unknown>
) => Promise<T>;

export function loadMcpRunTools(env: McpEnv): McpToolCaller {
  const handlers = new Map<string, McpToolHandler>();
  const server: McpToolRegistry = {
    registerTool: (name, _config, handler) => {
      handlers.set(name, handler);
    },
  };
  for (const [file, register] of RUN_TOOL_MODULES) {
    // Loaded by path: the package is not a dependency of the app.
    const tools = require(path.join(TOOLS_DIR, file)) as Record<
      string,
      RegisterTool
    >;
    tools[register](server, { env });
  }

  return async function callTool<T>(
    name: string,
    args: Record<string, unknown>
  ): Promise<T> {
    const handler = handlers.get(name);
    if (!handler) throw new Error(`MCP tool not loaded: ${name}`);
    const result = await handler(args);
    if (result.isError) {
      throw new Error(
        `${name} failed: ${result.content?.[0]?.text ?? "no error text"}`
      );
    }
    return result.structuredContent as T;
  };
}
