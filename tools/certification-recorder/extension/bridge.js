(() => {
  if (window.top !== window) return;
  const bridgeKey = "vgsCertificationRecorderBridge";
  if (globalThis[bridgeKey]) window.removeEventListener("message", globalThis[bridgeKey]);
  const receive = (event) => {
    const message = event.data;
    if (event.source !== window || event.origin !== location.origin || message?.channel !== "vgs-certification-recorder"
      || message.direction !== "request" || typeof message.requestId !== "string") return;
    if (!["start", "stop", "ping", "prepare-popup"].includes(message.command)) return;
    chrome.runtime.sendMessage({ command: message.command, payload: message.payload }).then(
      (response) => window.postMessage({ channel: message.channel, direction: "response", requestId: message.requestId, ...response }, location.origin),
      () => window.postMessage({ channel: message.channel, direction: "response", requestId: message.requestId,
        error: "The recorder extension is unavailable. Reload the demo after loading the extension." }, location.origin),
    );
  };
  globalThis[bridgeKey] = receive;
  window.addEventListener("message", receive);
})();
