// MCP access (Node). Mirrored in src/php/Plugin.php.
// Tokens come from the oauth plugin: this plugin only says what an MCP token is for (describe) and what it may call
// (check). The oauth plugin verifies the token and passes the grant on in the x-hax-oauth-grant header.

const GRANT_HEADER = "x-hax-oauth-grant";
const READ = "mcp:read";
const WRITE = "mcp:write";
const writesAllowed = (ctx) => ctx.settings.readOnly === false;
const isWrite = (method) => String(method || "GET").toUpperCase() !== "GET";

// What a token may reach on core's own routes. Anything not named here is refused, so a route core gains later stays
// closed to agents until someone decides otherwise. Settings that hold keys, plugins, themes and accounts are never
// among them; a site's own API is, with the write scope for changes.
const SYSTEM_READS = /^(|openapi.*|session|session\/user|session\/connection-settings|sites(\/.*)?|archived-sites|jobs(\/.*)?|status|system\/version|entities(\/.*)?|schemas|themes|blocks|skeletons(\/.*)?|languages(\/.*)?|integrations\/app-store(\/.*)?|configuration\/(media|localization|performance)|plugins(\/contributions|\/openapi\.(json|yaml))?)$/;
const SYSTEM_WRITES = /^(sites(\/.*)?|archived-sites\/.*|site\/import\/.*|actions\/.*|jobs\/[^/]+\/cancel)$/;
/** Whether a core route is one MCP offers. Compared in lower case: a backend may match routes in any case. */
function offered(path, write) {
  const p = String(path || "").toLowerCase().replace(/\/+$/, "");
  if (/^\/x\/api(\/|$)/.test(p)) return !/^\/x\/api\/v1\/plugins\//.test(p) || (!write && /\/plugins\/(contributions|openapi\.(json|yaml))$/.test(p));
  const m = /^\/system\/api(?:\/v1)?(?:\/(.*))?$/.exec(p);
  return !!m && (write ? SYSTEM_WRITES : SYSTEM_READS).test(m[1] || "");
}

/** The grant the oauth plugin verified for this request, or null (it removes any copy a client sends). */
function grantOf(ctx, req) {
  try {
    const g = JSON.parse((req.headers || {})[GRANT_HEADER] || "null");
    return g && g.resource === ctx.settings.serverUrl && (g.scopes || []).includes(READ) ? g : null;
  } catch {
    return null;
  }
}

export default {
  contracts: {
    "oauth.resource": {
      /**
       * Implements contract oauth.resource, operation describe.
       *
       * Names the haxcms-mcp server URL as the audience tokens are issued for, with mcp:read always and mcp:write only when this instance allows writes.
       *
       * @param {object} ctx  Platform context (spec/13); ctx.settings.serverUrl, readOnly.
       * @returns {Promise<object>}  { resource, title, scopes }, or { error } when the server URL is not set.
       */
      async describe(ctx) {
        if (!ctx.settings.serverUrl) return { error: "serverUrl is not set" };
        const scopes = [{ scope: READ, title: "Read your sites", description: "See your sites, pages, files and settings, as you can", write: false }];
        if (writesAllowed(ctx)) scopes.push({ scope: WRITE, title: "Change your sites", description: "Create, edit and delete pages, files and sites, as you can", write: true });
        return { resource: ctx.settings.serverUrl, title: "MCP (AI agents)", scopes };
      },
      /**
       * Implements contract oauth.resource, operation check.
       *
       * Decides what an MCP token may call: reads need mcp:read; writes need mcp:write and an instance that allows writes; a plugin operation must be marked x-hax-mcp; a token bound to a site stays on that site.
       *
       * @param {object} ctx  Platform context (spec/13); ctx.settings.readOnly; ctx.site.
       * @param {object} input  { grant: { scopes, site }, request: { operationId, method, path, plugin } }.
       * @returns {Promise<object>}  { allow: true } or { allow: false, message }.
       */
      async check(ctx, input) {
        const g = input.grant || {};
        const r = input.request || {};
        const scopes = g.scopes || [];
        if (!scopes.includes(READ)) return { allow: false, message: "this token has no mcp:read scope" };
        if (r.operationId === "mcpDiscovery") return { allow: true };
        if (isWrite(r.method) && !(writesAllowed(ctx) && scopes.includes(WRITE))) return { allow: false, message: "this MCP token is read-only" };
        if (r.plugin) {
          const op = (await ctx.plugins.operations({})).find((o) => o.operationId === r.operationId);
          if (!op || !op.mcp) return { allow: false, message: `${r.operationId || "this"} is not offered to MCP` };
        } else if (!offered(r.path, isWrite(r.method))) return { allow: false, message: "this is not offered to MCP" };
        // the site the request is for; the site in context stands for it when the request does not say
        const c = ctx.site && (!r.site || r.site === ctx.site.name || r.site === ctx.site.id) ? [ctx.site.name, ctx.site.id] : [];
        const here = [r.site, ...c];
        if (g.site && (ctx.site || r.site || isWrite(r.method)) && !here.includes(g.site)) return { allow: false, message: `this MCP token is for the site ${g.site}` };
        return { allow: true };
      },
    },
  },
  operations: {
    /**
     * Implements operation mcpDiscovery.
     *
     * Tells the MCP server what the calling token may use: the operations marked x-hax-mcp within its read-only state, and every plugin's prompts.
     *
     * @param {object} ctx  Platform context (spec/13).
     * @param {object} req  req.headers["x-hax-oauth-grant"]: set by the oauth plugin for a valid MCP token.
     * @returns {Promise<object>}  { site, readOnly, scopes, operations, prompts }, or { status: 401, body: { error } }.
     */
    async mcpDiscovery(ctx, req) {
      const g = grantOf(ctx, req);
      if (!g) return { status: 401, body: { error: "an MCP token from the oauth plugin is required" } };
      const readOnly = !(writesAllowed(ctx) && g.scopes.includes(WRITE));
      const operations = (await ctx.plugins.operations({ mcp: true })).filter((op) => !readOnly || !isWrite(op.method)).map(({ plugin, operationId, method, path, summary }) => ({ plugin, operationId, method, path, summary }));
      const prompts = (await ctx.plugins.prompts()).filter((p) => p.mcp !== false).map(({ plugin, id, title, prompt }) => ({ plugin, id, title, prompt }));
      return { site: g.site, readOnly, scopes: g.scopes, operations, prompts };
    },
  },
};
