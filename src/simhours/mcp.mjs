// MCP client over Streamable HTTP. Taken from our Week 1 repo (b4ook/trp2-week1-routed-harness, friday-larkspur, friday/src/mcp.mjs), with logging moved to ./log.mjs.
// Minimal MCP client over Streamable HTTP (JSON or SSE responses). No dependencies.
import { log, addSecret } from './log.mjs';

export class McpClient {
  constructor(url, token, name = 'client') {
    this.url = url;
    this.token = token;
    addSecret(token);
    this.name = name;
    this.session = null;
    this.nextId = 1;
    this.ready = null;
    this.tools = null; // name -> tool definition
  }

  async _post(body, { timeoutMs = 60000 } = {}) {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const sessionUsed = this.session;
    if (sessionUsed) headers['mcp-session-id'] = sessionUsed;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(this.url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
    } finally {
      clearTimeout(t);
    }
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.session = sid;
    if (res.status === 202 || res.status === 204) return null;
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status} from ${this.name}: ${text.slice(0, 300)}`);
      err.status = res.status;
      err.sessionUsed = sessionUsed;
      // Streamable HTTP: 404 means the server forgot our session (it restarted); 400 can say the same.
      err.sessionLost = !!sessionUsed && (res.status === 404 || (res.status === 400 && /session/i.test(text)));
      throw err;
    }
    const ctype = res.headers.get('content-type') || '';
    if (ctype.includes('text/event-stream')) {
      // take the last JSON-RPC message that answers our id (SSE allows CRLF, CR or LF line ends)
      let found = null;
      for (const block of text.replace(/\r\n?/g, '\n').split(/\n\n+/)) {
        const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
        if (!data) continue;
        try {
          const msg = JSON.parse(data);
          if (msg.id === body.id) found = msg;
        } catch { /* ignore */ }
      }
      if (!found && body.id !== undefined) {
        const err = new Error(`no JSON-RPC answer for id ${body.id} in the event stream from ${this.name}`);
        err.retryable = true;
        throw err;
      }
      return found;
    }
    return text ? JSON.parse(text) : null;
  }

  async init({ timeoutMs = 20000 } = {}) {
    if (!this.ready) {
      this.ready = (async () => {
        const r = await this._post({
          jsonrpc: '2.0', id: this.nextId++, method: 'initialize',
          params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'trp2-operator-agent', version: '1.0.0' } },
        }, { timeoutMs });
        if (r?.error) throw new Error(`initialize failed: ${JSON.stringify(r.error)}`);
        await this._post({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => {});
        const tools = [];
        let cursor;
        for (let page = 0; page < 10; page++) {
          const tl = await this._post({ jsonrpc: '2.0', id: this.nextId++, method: 'tools/list', params: cursor ? { cursor } : {} }, { timeoutMs });
          tools.push(...(tl?.result?.tools || []));
          cursor = tl?.result?.nextCursor;
          if (!cursor) break;
        }
        this.tools = {};
        for (const t of tools) this.tools[t.name] = t;
        // The full schemas (required fields, enums), so the real field names can be fixed after practice.
        log('mcp', { client: this.name, tools: Object.values(this.tools).map((t) => ({ name: t.name, description: String(t.description || '').slice(0, 300), inputSchema: t.inputSchema ?? null })) });
      })().catch((e) => { this.ready = null; throw e; });
    }
    return this.ready;
  }

  // Keep only the arguments the tool's schema names (when it publishes one).
  _fit(name, args) {
    const schema = this.tools?.[name]?.inputSchema;
    const props = schema?.properties;
    if (!props) return args;
    const out = {};
    for (const [k, v] of Object.entries(args)) if (k in props && v !== undefined) out[k] = this._clamp(name, k, props[k], v);
    const missing = (schema.required || []).filter((k) => out[k] === undefined);
    if (missing.length) log('args_missing_required', { client: this.name, name, missing, sent: Object.keys(out), offered: Object.keys(args) });
    return out;
  }

  // A number outside the schema's minimum/maximum is moved inside it (a page size of 100 where 50 is the most).
  _clamp(tool, key, prop, v) {
    if (typeof v !== 'number' || !prop || typeof prop !== 'object') return v;
    let n = v;
    if (prop.type === 'integer') n = Math.round(n);
    if (typeof prop.maximum === 'number' && n > prop.maximum) n = prop.maximum;
    if (typeof prop.exclusiveMaximum === 'number' && n >= prop.exclusiveMaximum) n = prop.type === 'integer' ? prop.exclusiveMaximum - 1 : prop.exclusiveMaximum;
    if (typeof prop.minimum === 'number' && n < prop.minimum) n = prop.minimum;
    if (typeof prop.exclusiveMinimum === 'number' && n <= prop.exclusiveMinimum) n = prop.type === 'integer' ? prop.exclusiveMinimum + 1 : prop.exclusiveMinimum;
    if (n !== v) log('arg_clamped', { client: this.name, name: tool, key, from: v, to: n });
    return n;
  }

  async call(name, args = {}, { retries = 0, timeoutMs = 60000 } = {}) {
    await this.init();
    let fitted = this._fit(name, args);
    let attempt = 0;
    let reopened = false;
    const delays = [1000, 2000, 4000, 8000, 12000, 15000];
    for (;;) {
      try {
        const r = await this._post({ jsonrpc: '2.0', id: this.nextId++, method: 'tools/call', params: { name, arguments: fitted } }, { timeoutMs });
        if (r?.error) {
          const err = new Error(`${name}: ${JSON.stringify(r.error).slice(0, 400)}`);
          err.rpc = r.error;
          if (/session/i.test(JSON.stringify(r.error))) { err.sessionLost = true; this.session = null; this.ready = null; }
          throw err;
        }
        const res = r?.result;
        const parsed = parseResult(res);
        if (res?.isError) {
          const err = new Error(`${name} isError: ${JSON.stringify(parsed).slice(0, 400)}`);
          err.toolError = parsed;
          err.retryable = /503|unavailable|timeout|try again|temporar/i.test(JSON.stringify(parsed));
          throw err;
        }
        log('tool', { client: this.name, name, args: fitted, result: parsed });
        return parsed;
      } catch (e) {
        const retryable = e.retryable || e.status >= 500 || e.name === 'AbortError' || /fetch failed|ECONNRESET|503/i.test(String(e.message));
        log('tool_error', { client: this.name, name, args: fitted, attempt, error: String(e.message).slice(0, 500), retryable });
        // Forget the session only if no other call has already opened a new one.
        if ((e.status === 404 || e.status === 400) && this.session === e.sessionUsed) { this.session = null; this.ready = null; }
        // A request the server refused for a lost session was not run: open a new session and send it once more.
        if (e.sessionLost && !reopened) {
          reopened = true;
          try { await this.init(); fitted = this._fit(name, args); log('session_reopened', { client: this.name, name }); continue; } catch (e2) { log('session_reopen_failed', { client: this.name, error: String(e2.message).slice(0, 300) }); throw e; }
        }
        if (!retryable || attempt >= retries) throw e;
        await new Promise((r) => setTimeout(r, delays[Math.min(attempt, delays.length - 1)]));
        attempt++;
      }
    }
  }
}

export function parseResult(res) {
  if (!res) return res;
  if (res.structuredContent !== undefined) return res.structuredContent;
  const texts = (res.content || []).filter((c) => c.type === 'text').map((c) => c.text);
  if (texts.length === 1) {
    try { return JSON.parse(texts[0]); } catch { return texts[0]; }
  }
  if (texts.length > 1) return texts.map((t) => { try { return JSON.parse(t); } catch { return t; } });
  return res;
}
