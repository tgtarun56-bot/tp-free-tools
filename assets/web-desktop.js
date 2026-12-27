/* TP Free Tools v1.8 — website (computer) mode.
   Tarun: "Tema photo padvanu option no rakha ta khali upload rakhjo
   ane computer ma mast hale" — on the WEBSITE there is no camera /
   photo-capture option, only file upload, and it must run great on
   a computer. The Android app keeps its camera exactly as before:
   this file does nothing inside the app. */
(function () {
  "use strict";
  var inApp = document.documentElement.classList.contains("in-app") ||
    !!window.AndroidBridge ||
    location.hostname === "appassets.androidplatform.net";
  if (inApp) return;
  document.documentElement.classList.add("web-upload-only");
  window.TP_WEB_UPLOAD_ONLY = true;

  function hide(el) { if (el) el.style.display = "none"; }

  function apply() {
    /* 1) Camera capture inputs: hide input + label (+ wrapper div). */
    document.querySelectorAll('input[type="file"][capture]').forEach(function (input) {
      input.removeAttribute("capture");
      hide(input);
      var label = input.id &&
        document.querySelector('label[for="' + input.id + '"]');
      hide(label);
      var wrap = input.parentElement;
      if (wrap && wrap.children.length <= 2 &&
          !wrap.querySelector('input:not([capture])')) hide(wrap);
    });
    /* 2) QR scanner camera button/video: upload only on web. */
    hide(document.getElementById("qrs-camera-btn"));
    hide(document.getElementById("qrs-stop-btn"));
    hide(document.getElementById("qrs-video"));
    var qrsNote = document.getElementById("qrs-note");
    if (qrsNote) qrsNote.textContent =
      "Upload a photo or screenshot with a QR code — decoded on your computer, nothing is uploaded to a server.";
    var qrsLabel = document.querySelector('label[for="qrs-file"]');
    if (qrsLabel) qrsLabel.textContent = "Upload a photo / screenshot with a QR code";
    /* 3) Scanner: upload wording (camera screen becomes upload panel
          via pdf-tools.js web guard + CSS). */
    var launchNote = document.querySelector("#scan-launch .note");
    if (launchNote) launchNote.textContent =
      "Upload a document photo or PDF page image. AUTO finds the page corners, " +
      "you can drag the 4 dots with your mouse, then Continue for a clean colour-graded scan.";
    var reopen = document.getElementById("scan-reopen");
    if (reopen) reopen.textContent = "Upload document";
    hide(document.getElementById("scan-fallback-camera-app"));
    hide(document.getElementById("scan-fallback-retry"));
    hide(document.getElementById("scan-switch"));
    hide(document.getElementById("scan-flash"));
    hide(document.getElementById("scan-grid-btn"));
    var fbTitle = document.querySelector("#scan-cam-fallback h3");
    if (fbTitle) fbTitle.textContent = "Upload document photo";
    var fbText = document.getElementById("scan-cam-fallback-text");
    if (fbText) fbText.textContent =
      "Choose a photo from your computer, or drag & drop it here.";
    var camNote = document.getElementById("scan-camera-note");
    if (camNote) camNote.textContent = "Upload a document photo to start.";
    /* 4) Generic wording: upload labels first on desktop. */
    document.querySelectorAll("label").forEach(function (l) {
      if (/choose from gallery/i.test(l.textContent)) {
        l.textContent = l.textContent.replace(/choose from gallery/i,
          "upload from your computer");
      }
    });

    /* 5) Drag & drop onto every tool box: first file input wins,
          files assigned + change fired so existing handlers run. */
    document.querySelectorAll(".tool").forEach(function (tool) {
      var inputs = tool.querySelectorAll('input[type="file"]:not([capture])');
      var visible = Array.prototype.filter.call(inputs, function (i) {
        return i.offsetParent !== null || i.id === "scan-files";
      });
      if (!visible.length && !document.getElementById("scan-files")) return;
      tool.classList.add("drop-ready");
      ["dragenter", "dragover"].forEach(function (ev) {
        tool.addEventListener(ev, function (e) {
          e.preventDefault();
          tool.classList.add("drag-over");
        });
      });
      ["dragleave", "drop"].forEach(function (ev) {
        tool.addEventListener(ev, function (e) {
          e.preventDefault();
          tool.classList.remove("drag-over");
        });
      });
      tool.addEventListener("drop", function (e) {
        var files = e.dataTransfer && e.dataTransfer.files;
        if (!files || !files.length) return;
        var target = visible[0] || document.getElementById("scan-files");
        if (!target) return;
        try {
          var dt = new DataTransfer();
          Array.prototype.forEach.call(files, function (f) { dt.items.add(f); });
          target.files = dt.files;
        } catch (err) { /* older browser: user can click upload */ return; }
        target.dispatchEvent(new Event("change", { bubbles: true }));
      });
    });
    /* Scanner screen drag-drop too (upload panel). */
    var scanApp = document.getElementById("scan-app");
    if (scanApp) {
      scanApp.addEventListener("dragover", function (e) { e.preventDefault(); });
      scanApp.addEventListener("drop", function (e) {
        e.preventDefault();
        var files = e.dataTransfer && e.dataTransfer.files;
        var target = document.getElementById("scan-files");
        if (!files || !files.length || !target) return;
        try {
          var dt = new DataTransfer();
          Array.prototype.forEach.call(files, function (f) { dt.items.add(f); });
          target.files = dt.files;
          target.dispatchEvent(new Event("change", { bubbles: true }));
        } catch (err) {}
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", apply);
  } else apply();
})();
