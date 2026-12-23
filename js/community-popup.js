(function () {
"use strict";

var DISMISS_KEY = "meshery.communityPopupDismissed.v1";
var SVG_NS = "http://www.w3.org/2000/svg";
var CLOSE_PATH =
    "M12 2C6.47 2 2 6.47 2 12C2 17.53 6.47 22 12 22C17.53 22 22 17.53 22 12C22 6.47 17.53 2 12 2ZM17 15.59L15.59 17L12 13.41L8.41 17L7 15.59L10.59 12L7 8.41L8.41 7L12 10.59L15.59 7L17 8.41L13.41 12L17 15.59Z";

function isDismissed() {
  try {
    return localStorage.getItem(DISMISS_KEY) === "true";
  } catch {
    return false;
  }
}

function saveDismissed() {
  try {
    localStorage.setItem(DISMISS_KEY, "true");
  } catch {
    // Storage may be unavailable in private browsing or restricted contexts.
  }
}

function createCloseIcon() {
  var svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "28");
  svg.setAttribute("height", "28");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("aria-hidden", "true");

  var path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill-rule", "evenodd");
  path.setAttribute("clip-rule", "evenodd");
  path.setAttribute("d", CLOSE_PATH);
  svg.appendChild(path);
  return svg;
}

function buildPopup() {
  var wrapper = document.createElement("div");
  wrapper.className = "community-corner-popup";
  wrapper.setAttribute("role", "dialog");
  wrapper.setAttribute("aria-modal", "false");
  wrapper.setAttribute("aria-labelledby", "community-popup-heading");

  var popup = document.createElement("div");
  popup.className = "popup";

  var closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "close-btn";
  closeBtn.setAttribute("aria-label", "Close popup");
  closeBtn.appendChild(createCloseIcon());

  var textBox = document.createElement("div");
  textBox.className = "popup-text";

  var heading = document.createElement("h3");
  heading.id = "community-popup-heading";
  heading.textContent = "New Here?";

  var copy = document.createElement("p");
  copy.textContent =
      "Welcome! Fill in the community member form to receive updates about meetings and resources.";

  textBox.appendChild(heading);
  textBox.appendChild(copy);

  var link = document.createElement("a");
  link.className = "popup-button";
  link.href = "https://meshery.io/newcomers";
  link.target = "_blank";
  link.rel = "noopener noreferrer";

  var linkText = document.createElement("p");
  linkText.className = "popup-button-text";
  linkText.textContent = "Community Form";
  link.appendChild(linkText);

  popup.appendChild(closeBtn);
  popup.appendChild(textBox);
  popup.appendChild(link);
  wrapper.appendChild(popup);

  var lastFocused =
      document.activeElement && typeof document.activeElement.focus === "function"
        ? document.activeElement
        : null;

  function dismiss() {
    var hadFocus = typeof wrapper.contains === "function" && wrapper.contains(document.activeElement);
    saveDismissed();
    document.removeEventListener("keydown", onKeydown);
    wrapper.remove();
    if (hadFocus && lastFocused && typeof lastFocused.focus === "function") {
      lastFocused.focus();
    }
  }

  function onKeydown(event) {
    if (event.key === "Escape" || event.key === "Esc") {
      event.preventDefault();
      dismiss();
    }
  }

  closeBtn.addEventListener("click", dismiss);
  document.addEventListener("keydown", onKeydown);

  return wrapper;
}

function show() {
  if (isDismissed()) return;
  var el = buildPopup();
  document.body.appendChild(el);

  requestAnimationFrame(function () {
    el.classList.add("visible");
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", show);
} else {
  show();
}
})();
