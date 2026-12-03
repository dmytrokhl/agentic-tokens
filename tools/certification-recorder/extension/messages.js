export function installMessages(binding, key) {
  if (globalThis[key]) return;
  const pending = new Set(), ports = new Map(), windows = new WeakMap();
  let nextWindow = 0, nextPort = 0;
  const base64 = (bytes) => {
    let binary = "";
    for (let index = 0; index < bytes.length; index += 32768) binary += String.fromCharCode(...bytes.subarray(index, index + 32768));
    return btoa(binary);
  };
  function serialize(value, seen = new Map(), path = "$", blobs = []) {
    if (value === undefined) return { $type: "undefined" };
    if (typeof value === "bigint") return { $type: "bigint", value: String(value) };
    if (typeof value === "number" && !Number.isFinite(value)) return { $type: "number", value: String(value) };
    if (value === null || typeof value !== "object") return value;
    if (seen.has(value)) return { $ref: seen.get(value) };
    seen.set(value, path);
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      return { $type: value.constructor.name, base64: base64(bytes) };
    }
    if (value instanceof Blob) {
      const result = { $type: value.constructor.name, mimeType: value.type, size: value.size,
        ...(value instanceof File ? { name: value.name, lastModified: value.lastModified } : {}), base64: null };
      blobs.push(value.arrayBuffer().then((buffer) => { result.base64 = base64(new Uint8Array(buffer)); }));
      return result;
    }
    if (value instanceof Date) return { $type: "Date", value: value.toISOString() };
    if (value instanceof RegExp) return { $type: "RegExp", source: value.source, flags: value.flags };
    if (value instanceof MessagePort) return { $type: "MessagePort", id: observePort(value) };
    if (value instanceof Map) {
      const entries = []; let index = 0;
      for (const [k, v] of value) entries.push([serialize(k, seen, `${path}.key${index}`, blobs), serialize(v, seen, `${path}.value${index++}`, blobs)]);
      return { $type: "Map", entries };
    }
    if (value instanceof Set) {
      const entries = []; let index = 0;
      for (const item of value) entries.push(serialize(item, seen, `${path}.${index++}`, blobs));
      return { $type: "Set", entries };
    }
    if (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value))
      && !(value instanceof Error)) throw new Error(`Unsupported structured message type: ${value.constructor?.name}`);
    const result = Array.isArray(value) ? [] : Object.create(null);
    if (value instanceof Error) {
      Object.assign(result, { $type: value.name, message: value.message, stack: value.stack });
      if ("cause" in value) result.cause = serialize(value.cause, seen, `${path}.cause`, blobs);
      if ("errors" in value) result.errors = serialize(value.errors, seen, `${path}.errors`, blobs);
    }
    for (const name of Object.keys(value)) result[name] = serialize(value[name], seen, `${path}.${name}`, blobs);
    return result;
  }
  function sourceInfo(source) {
    if (!source) return { relation: "none" };
    if (!windows.has(source)) windows.set(source, ++nextWindow);
    const relation = source === window ? "self" : source === parent ? "parent" : source === opener ? "opener" : "other-window";
    return { relation, receiverWindowId: windows.get(source) };
  }
  function send(event) { globalThis[binding](JSON.stringify(event)); }
  function observe(event, portId) {
    if (!portId && event.source === window && event.origin === location.origin && event.data?.channel === "vgs-certification-recorder") return;
    const metadata = { type: "postMessage", at: new Date().toISOString(), documentURL: location.href,
      origin: event.origin, lastEventId: event.lastEventId, isTrusted: event.isTrusted,
      source: portId ? { relation: "MessagePort", portId } : sourceInfo(event.source) };
    let task;
    try {
      const blobs = [];
      const evidence = { ...metadata, ports: Array.from(event.ports, observePort), data: serialize(event.data, new Map(), "$", blobs) };
      task = Promise.all(blobs).then(() => send(evidence));
    } catch (error) { task = Promise.reject(error); }
    task = task.catch((error) => send({ ...metadata, type: "gap", reason: `Message serialization failed: ${error.message}` }));
    pending.add(task); void task.finally(() => pending.delete(task));
  }
  function observePort(port) {
    if (!ports.has(port)) {
      const id = ++nextPort, listener = (event) => observe(event, id);
      ports.set(port, { id, listener }); port.addEventListener("message", listener);
    }
    return ports.get(port).id;
  }
  const listener = (event) => observe(event);
  window.addEventListener("message", listener, true);
  globalThis[key] = async () => {
    window.removeEventListener("message", listener, true);
    for (const [port, { listener: portListener }] of ports) port.removeEventListener("message", portListener);
    await Promise.allSettled([...pending]); delete globalThis[key]; delete globalThis[binding];
  };
}
