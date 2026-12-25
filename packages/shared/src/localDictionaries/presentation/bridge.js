/* Trusted app-authored bytes: packaged unchanged and authorized by CSP hash. */
(function () {
  "use strict";
  var script = document.currentScript;
  var presentationId = script.getAttribute("data-presentation");
  var capability = script.getAttribute("data-capability");
  var themeStyle = document.getElementById("ld-theme");
  var nativeBridge = window.NoQuitLingoDictionaryNative;
  var scrollTimer = null;
  var audio = null;
  var retired = false;
  var readyTimer = null;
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
    retired = true;
    if (readyTimer !== null) clearTimeout(readyTimer);
    if (scrollTimer !== null) clearTimeout(scrollTimer);
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio = null;
    }
  });
  document.addEventListener("DOMContentLoaded", function () {
    var shown = false;
    var show = function () {
      if (shown || retired) return;
      shown = true;
      if (readyTimer !== null) clearTimeout(readyTimer);
      document.documentElement.removeAttribute("data-ld-pending");
      emit("ready");
    };
    var pending = [];
    // Keep below-the-fold images lazy. Only the first viewport must settle
    // before the first visible paint; never preload audio or all entry assets.
    Array.prototype.forEach.call(document.images, function (img) {
      var rect = img.getBoundingClientRect();
      if (
        rect.top > window.innerHeight ||
        rect.bottom < 0 ||
        pending.length >= 16
      )
        return;
      img.loading = "eager";
      var loaded = img.complete
        ? Promise.resolve()
        : new Promise(function (resolve) {
            img.addEventListener("load", resolve, { once: true });
            img.addEventListener("error", resolve, { once: true });
          });
      pending.push(
        loaded.then(function () {
          return typeof img.decode === "function"
            ? img.decode().catch(function () {})
            : undefined;
        }),
      );
    });
    if (document.fonts && document.fonts.ready)
      pending.push(document.fonts.ready);
    // Direct Android reads can take longer than 1.2s on the first viewport.
    // Reveal as soon as it settles, with a finite escape hatch for stalled media.
    readyTimer = setTimeout(show, 2000);
    Promise.all(pending).then(function () {
      requestAnimationFrame(show);
    }, show);
  });
})();
