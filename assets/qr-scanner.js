/*
 * TP Free Tools — QR Scanner (v1.2).
 * Camera scan uses BarcodeDetector where the browser/WebView supports
 * it (QR + common barcodes), otherwise bundled jsQR (Apache-2.0,
 * lazy-loaded) decodes frames. Photo/screenshot decode always works
 * via jsQR. Everything is decoded on-device; frames never leave it.
 */
(function (global) {
  "use strict";
  function $(id) { return document.getElementById(id); }
  function setError(msg) { var el = $("qrs-error"); if (el) el.textContent = msg || ""; }

  var jsQrPromise = null;
  function loadJsQr() {
    if (global.jsQR) return Promise.resolve(global.jsQR);
    if (!jsQrPromise) {
      jsQrPromise = new Promise(function (resolve, reject) {
        var s = document.createElement("script");
        s.src = "assets/vendor/jsQR.js";
        s.onload = function () { resolve(global.jsQR); };
        s.onerror = function () { reject(new Error("jsQR load failed")); };
        document.body.appendChild(s);
      });
    }
    return jsQrPromise;
  }

  function showResult(text, format) {
    var box = $("qrs-result");
    $("qrs-result-text").innerHTML = "";
    var big = document.createElement("span");
    big.className = "big"; big.textContent = text;
    $("qrs-result-text").appendChild(big);
    if (format) {
      var note = document.createElement("div");
      note.textContent = "Format: " + format;
      $("qrs-result-text").appendChild(note);
    }
    box.classList.add("show");
    var open = $("qrs-open");
    if (/^https?:\/\//i.test(text)) { open.href = text; open.style.display = ""; }
    else open.style.display = "none";
    $("qrs-copy").onclick = function () {
      if (navigator.clipboard) navigator.clipboard.writeText(text);
      this.textContent = "Copied";
    };
    if (navigator.vibrate) navigator.vibrate(80);
  }

  function decodeCanvas(canvas) {
    return loadJsQr().then(function (jsQR) {
      var ctx = canvas.getContext("2d");
      var data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      var code = jsQR(data.data, canvas.width, canvas.height,
        { inversionAttempts: "attemptBoth" });
      return code ? code.data : null;
    });
  }

  function init() {
    var fileInput = $("qrs-file"); if (!fileInput) return;
    var video = $("qrs-video");
    var stream = null, rafId = null, detector = null;

    fileInput.addEventListener("change", function () {
      var file = fileInput.files[0]; fileInput.value = "";
      if (!file) return;
      setError("");
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () {
        var maxDim = 1600;
        var scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
        var canvas = document.createElement("canvas");
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        decodeCanvas(canvas).then(function (text) {
          if (text) showResult(text, "QR code");
          else setError("No QR code found in that photo. Try a clearer, closer photo of the code.");
        }).catch(function () { setError("QR decoder could not load. Reopen the tool and try again."); });
      };
      img.onerror = function () { URL.revokeObjectURL(url); setError("Could not read that photo."); };
      img.src = url;
    });

    function stopCamera() {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = null;
      if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
      video.style.display = "none";
      $("qrs-stop-btn").style.display = "none";
      $("qrs-camera-btn").style.display = "";
    }
    $("qrs-stop-btn").addEventListener("click", stopCamera);

    if (!document.documentElement.classList.contains("in-app") &&
        !global.AndroidBridge) {
      /* v1.8 website: upload only, no camera option. */
      $("qrs-camera-btn").style.display = "none";
    }
    $("qrs-camera-btn").addEventListener("click", function () {
      setError("");
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setError("Camera is not available here. Take a photo of the code and choose it below.");
        return;
      }
      navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" }, audio: false
      }).then(function (s) {
        stream = s;
        video.srcObject = s;
        video.style.display = "block";
        $("qrs-stop-btn").style.display = "";
        $("qrs-camera-btn").style.display = "none";
        $("qrs-note").textContent = "Point the camera at the QR code…";
        return video.play();
      }).then(function () {
        if ("BarcodeDetector" in global && !detector) {
          try {
            detector = new global.BarcodeDetector({
              formats: ["qr_code", "ean_13", "ean_8", "code_128", "code_39", "upc_a", "upc_e"]
            });
          } catch (e) { detector = null; }
        }
        var canvas = document.createElement("canvas");
        var lastTry = 0;
        function tick(now) {
          if (!stream) return;
          if (now - lastTry > 220 && video.videoWidth) {
            lastTry = now;
            var done = function (text, format) {
              if (text) { stopCamera(); showResult(text, format); return true; }
              return false;
            };
            if (detector) {
              detector.detect(video).then(function (codes) {
                if (codes && codes.length) done(codes[0].rawValue, codes[0].format);
              }).catch(function () { detector = null; });
            } else {
              var scale = Math.min(1, 900 / video.videoWidth);
              canvas.width = Math.round(video.videoWidth * scale);
              canvas.height = Math.round(video.videoHeight * scale);
              canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
              decodeCanvas(canvas).then(function (text) { done(text, "QR code"); })
                .catch(function () {});
            }
          }
          rafId = requestAnimationFrame(tick);
        }
        rafId = requestAnimationFrame(tick);
      }).catch(function () {
        setError("Camera permission was not given. Allow camera access, or choose a photo of the code below.");
      });
    });
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }
})(typeof window !== "undefined" ? window : globalThis);
