// src/runtime.ts
import readline from "node:readline";
function dispatchInbound(msg, handlers) {
  if (!msg || typeof msg !== "object")
    return;
  if ("method" in msg && msg.method === "sessions.event") {
    handlers.onSessionEvent(msg.params);
  }
}
function setupRuntime(handlers) {
  const pending = /* @__PURE__ */ new Map();
  let nextId = 1;
  const rl = readline.createInterface({ input: process.stdin });
  const send = (msg) => {
    process.stdout.write(JSON.stringify(msg) + "\n");
  };
  const callHost = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    send({ jsonrpc: "2.0", id, method, params });
  });
  rl.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object")
      return;
    if ("id" in msg && ("result" in msg || "error" in msg)) {
      const p = pending.get(msg.id);
      if (!p)
        return;
      pending.delete(msg.id);
      if (msg.error)
        p.reject(new Error(msg.error.message));
      else
        p.resolve(msg.result);
      return;
    }
    if ("method" in msg) {
      if (!("id" in msg)) {
        dispatchInbound(msg, handlers);
        return;
      }
      const handler = handlers[msg.method];
      Promise.resolve(handler ? handler(msg.params) : void 0).then(
        (result) => send({ jsonrpc: "2.0", id: msg.id, result: result ?? null }),
        (err) => send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: err.message } })
      );
    }
  });
  globalThis.__callHost = callHost;
  return { callHost };
}

// src/main.ts
function createPlugin() {
  return {
    activate: async () => ({ ok: true }),
    executeCommand: async () => ({ kind: "message", title: "Feishu Bridge not configured" }),
    deactivate: async () => ({ ok: true }),
    onSessionEvent: () => {
    }
  };
}
function main() {
  if (process.env.NODE_ENV !== "test") {
    setupRuntime(createPlugin());
  }
}
main();
export {
  createPlugin,
  main
};
