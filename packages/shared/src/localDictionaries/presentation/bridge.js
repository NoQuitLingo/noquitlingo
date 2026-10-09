/* Trusted app-authored bytes: packaged unchanged and authorized by CSP hash. */
(function () {
  "use strict";
  var script = document.currentScript;
  var presentationId = script.getAttribute("data-presentation");
  var capability = script.getAttribute("data-capability");
  var themeStyle = document.getElementById("ld-theme");
  var nativeBridge = window.LumoraDictionaryNative;
  var scrollTimer = null;
  var audio = null;
  var emit = function (type, value) {
    var message = {
      type: type,
      presentationId: presentationId,
      capability: capability,
    };
    if (value !== undefined) message.value = value;
    if (nativeBridge && typeof nativeBridge.postMessage === "function")
      nativeBridge.postMessage(JSON.stringify(message));
    else window.parent.postMessage(message, "*");
  };
  document.addEventListener("click", function (event) {
    var node = event.target;
    while (node && node !== document) {
      if (node.nodeType === 1 && node.hasAttribute("data-ld-link")) {
        event.preventDefault();
        emit("action", node.getAttribute("data-ld-link"));
        return;
      }
      node = node.parentNode;
    }
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") {
      event.preventDefault();
      emit("close");
    }
  });
  document.addEventListener(
    "error",
    function (event) {
      if (event.target && event.target.tagName === "IMG") emit("asset-error");
    },
    true,
  );
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var message = event.data;
    if (
      !message ||
      message.presentationId !== presentationId ||
      message.capability !== capability
    )
      return;
    if (
      message.type === "theme" &&
      typeof message.css === "string" &&
      message.css.length <= 4096
    ) {
      themeStyle.textContent = message.css;
      if (message.preserveColors)
        document.head.insertBefore(themeStyle, document.head.firstChild);
      else document.head.appendChild(themeStyle);
    } else if (
      message.type === "restore-scroll" &&
      typeof message.value === "number" &&
      isFinite(message.value) &&
      message.value >= 0 &&
      message.value <= 33554432
    )
      window.scrollTo(0, message.value);
    else if (
      message.type === "audio" &&
      typeof message.url === "string" &&
      message.url.indexOf(script.getAttribute("data-assets")) === 0
    ) {
      if (audio) {
        audio.pause();
        audio.removeAttribute("src");
      }
      audio = new Audio(message.url);
      audio.play().catch(function () {
        emit("media-error");
      });
    } else if (message.type === "stop-audio" && audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio = null;
    }
  });
  window.addEventListener(
    "scroll",
    function () {
      if (scrollTimer !== null) return;
      scrollTimer = setTimeout(function () {
        scrollTimer = null;
        emit("scroll", window.scrollY);
      }, 150);
    },
    { passive: true },
  );
  document.addEventListener("visibilitychange", function () {
    if (document.hidden && audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio = null;
    }
  });
  window.addEventListener("pagehide", function () {
    if (scrollTimer !== null) clearTimeout(scrollTimer);
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio = null;
    }
  });
  document.addEventListener("DOMContentLoaded", function () {
    emit("ready");
  });
})();
