// Міст між MAIN world та фоновим воркером розширення (ISOLATED world)
window.addEventListener("vot-ext-tts-request", (event) => {
  const detail = event?.detail;
  if (!detail || !detail.reqId) return;
  chrome.runtime.sendMessage({ type: "VOT_BG_TTS", payload: detail }, (resp) => {
    window.dispatchEvent(new CustomEvent("vot-ext-tts-response", {
      detail: { reqId: detail.reqId, ...(resp || { ok: false }) }
    }));
  });
});

window.addEventListener("vot-ext-xhr-request", (event) => {
  const detail = event?.detail;
  if (!detail || !detail.reqId) return;
  chrome.runtime.sendMessage({ type: "VOT_BG_XHR", payload: detail }, (resp) => {
    window.dispatchEvent(new CustomEvent("vot-ext-xhr-response", {
      detail: { reqId: detail.reqId, ...(resp || { ok: false }) }
    }));
  });
});

// На YouTube Edge називає себе Chrome, тож справжню назву браузера повідомляє фоновий воркер
chrome.runtime.sendMessage({ type: "VOT_BG_BROWSER" }, (resp) => {
  if (!chrome.runtime.lastError && resp?.edge) {
    document.documentElement?.setAttribute("data-vot-browser", "edge");
  }
});
