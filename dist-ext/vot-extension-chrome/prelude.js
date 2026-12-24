// Встановлює прапорець розширення та поліфіли GM_* у MAIN world для роботи в Google Chrome
globalThis.__VOT_EXT_BG_BRIDGE__ = true;
if (typeof globalThis.GM_addStyle !== "function") {
  globalThis.GM_addStyle = function(css) {
    const style = document.createElement("style");
    style.textContent = String(css ?? "");
    (document.head || document.documentElement).appendChild(style);
    return style;
  };
}
if (typeof globalThis.GM_info === "undefined") {
  globalThis.GM_info = {
    script: { name: "VOT Extension", version: "1.12.7" },
    scriptHandler: "Tampermonkey",
    version: "1.12.7"
  };
}
if (typeof globalThis.GM_xmlhttpRequest !== "function") {
  globalThis.GM_xmlhttpRequest = function(details) {
    const reqId = "vot_xhr_" + Date.now() + "_" + Math.random().toString(36).slice(2, 9);
    const onResponse = (event) => {
      const d = event?.detail;
      if (!d || d.reqId !== reqId) return;
      window.removeEventListener("vot-ext-xhr-response", onResponse);
      if (!d.ok) {
        details.onerror?.({ error: d.error || "Network error" });
        return;
      }
      try {
        const binary = atob(d.base64 || "");
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: d.contentType || "application/octet-stream" });
        details.onload?.({
          status: d.status,
          statusText: d.statusText,
          finalUrl: d.finalUrl,
          responseHeaders: d.responseHeaders,
          response: blob
        });
      } catch (e) {
        details.onerror?.({ error: String(e) });
      }
    };
    window.addEventListener("vot-ext-xhr-response", onResponse);
    window.dispatchEvent(new CustomEvent("vot-ext-xhr-request", {
      detail: {
        reqId,
        url: details.url,
        method: details.method || "GET",
        headers: details.headers || {},
        body: typeof details.data === "string" ? details.data : undefined
      }
    }));
    return { abort: () => window.removeEventListener("vot-ext-xhr-response", onResponse) };
  };
}
