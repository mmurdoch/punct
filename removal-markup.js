(function () {
  "use strict";

  const STORAGE_KEY = "punct.removal-markup.v1:" + window.location.pathname;
  let active = false;
  let markers = loadMarkers();

  function loadMarkers() {
    try {
      const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY));
      return Array.isArray(saved) ? saved : [];
    } catch (error) {
      return [];
    }
  }

  function saveMarkers() {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(markers));
  }

  function elementXPath(node) {
    if (node === document.documentElement) return "/html";
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return "";
    const name = node.localName;
    let index = 1;
    let sibling = node.previousElementSibling;
    while (sibling) {
      if (sibling.localName === name) index += 1;
      sibling = sibling.previousElementSibling;
    }
    return elementXPath(node.parentElement) + "/" + name + "[" + index + "]";
  }

  function nodeXPath(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      let index = 1;
      let sibling = node.previousSibling;
      while (sibling) {
        if (sibling.nodeType === Node.TEXT_NODE) index += 1;
        sibling = sibling.previousSibling;
      }
      return elementXPath(node.parentElement) + "/text()[" + index + "]";
    }
    return elementXPath(node);
  }

  function serializeRange(range) {
    return {
      id: "remove-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2),
      text: range.toString().trim(),
      startXPath: nodeXPath(range.startContainer),
      startOffset: range.startOffset,
      endXPath: nodeXPath(range.endContainer),
      endOffset: range.endOffset
    };
  }

  function resolveXPath(xpath) {
    return document.evaluate(
      xpath,
      document,
      null,
      XPathResult.FIRST_ORDERED_NODE_TYPE,
      null
    ).singleNodeValue;
  }

  function deserializedRange(marker) {
    const start = resolveXPath(marker.startXPath);
    const end = resolveXPath(marker.endXPath);
    if (!start || !end) return null;
    const range = document.createRange();
    try {
      range.setStart(start, Math.min(marker.startOffset, start.textContent.length));
      range.setEnd(end, Math.min(marker.endOffset, end.textContent.length));
      return range.collapsed ? null : range;
    } catch (error) {
      return null;
    }
  }

  function textNodesInRange(range) {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: function (node) {
          if (!node.textContent || !node.parentElement) return NodeFilter.FILTER_REJECT;
          if (node.parentElement.closest("[data-removal-markup-ui]")) return NodeFilter.FILTER_REJECT;
          if (node.parentElement.closest("script, style")) return NodeFilter.FILTER_REJECT;
          return range.intersectsNode(node)
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_REJECT;
        }
      }
    );
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return nodes;
  }

  function wrapRange(range, marker) {
    textNodesInRange(range).forEach(function (textNode) {
      const nodeRange = document.createRange();
      nodeRange.selectNodeContents(textNode);
      const start = textNode === range.startContainer
        ? range.startOffset
        : 0;
      const end = textNode === range.endContainer
        ? range.endOffset
        : textNode.textContent.length;
      nodeRange.setStart(textNode, start);
      nodeRange.setEnd(textNode, end);
      if (nodeRange.collapsed) return;
      const mark = document.createElement("mark");
      mark.className = "punct-removal-mark";
      mark.dataset.markerId = marker.id;
      mark.title = "Marked for removal";
      mark.setAttribute("aria-label", "Text marked for removal");
      try {
        nodeRange.surroundContents(mark);
      } catch (error) {
        // Ranges that cross element boundaries are handled one text node at a time.
      }
    });
  }

  function refreshCount() {
    const count = panel ? panel.querySelector("[data-marker-count]") : null;
    if (count) count.textContent = String(markers.length);
  }

  function createUI() {
    const host = document.createElement("div");
    host.className = "removal-markup-ui";
    host.dataset.removalMarkupUi = "true";
    host.innerHTML =
      '<button type="button" data-markup-toggle>Mark text for removal</button>' +
      '<div class="removal-markup-tools" hidden>' +
      '<span><strong data-marker-count>0</strong> marked</span>' +
      '<button type="button" data-markup-export>Export</button>' +
      '<button type="button" data-markup-clear>Clear</button>' +
      '</div>';
    document.body.appendChild(host);

    const toggle = host.querySelector("[data-markup-toggle]");
    const tools = host.querySelector(".removal-markup-tools");
    toggle.addEventListener("click", function () {
      active = !active;
      document.body.classList.toggle("removal-markup-active", active);
      toggle.textContent = active ? "Finish marking" : "Mark text for removal";
      toggle.setAttribute("aria-pressed", String(active));
      tools.hidden = !active;
    });

    host.querySelector("[data-markup-clear]").addEventListener("click", function () {
      markers = [];
      saveMarkers();
      document.querySelectorAll(".punct-removal-mark").forEach(function (mark) {
        mark.replaceWith(document.createTextNode(mark.textContent));
      });
      document.body.normalize();
      refreshCount();
    });

    host.querySelector("[data-markup-export]").addEventListener("click", function () {
      const payload = JSON.stringify({
        page: window.location.pathname,
        markers: markers
      }, null, 2);
      const blob = new Blob([payload], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "punct-removal-" + window.location.pathname.replace(/[^\w.-]+/g, "-") + ".json";
      link.click();
      URL.revokeObjectURL(url);
    });
  }

  let panel = null;

  document.addEventListener("DOMContentLoaded", function () {
    createUI();
    panel = document.querySelector("[data-removal-markup-ui]");
    markers.forEach(function (marker) {
      const range = deserializedRange(marker);
      if (range) wrapRange(range, marker);
    });
    refreshCount();
  });

  document.addEventListener("mouseup", function (event) {
    if (!active || event.target.closest("[data-removal-markup-ui]")) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!range.toString().trim()) return;
    if (range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE &&
        range.commonAncestorContainer.closest("[data-removal-markup-ui], script, style")) {
      return;
    }
    const marker = serializeRange(range);
    if (!marker.text) return;
    markers.push(marker);
    saveMarkers();
    wrapRange(range, marker);
    selection.removeAllRanges();
    refreshCount();
  });
})();
