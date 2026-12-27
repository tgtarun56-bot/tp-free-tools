/*
 * TP Free Tools — Passport Photo Studio + Aadhaar Card Print (v1.6).
 * Background removal runs fully on-device with bundled open-source
 * model (BiRefNet-lite, MIT; see
 * assets/vendor/). The model and PDF libraries are lazy-loaded only
 * when the user taps the button that needs them, so pages open fast.
 * Photos and ID files are never uploaded or stored.
 */
(function (global) {
  "use strict";
  function $(id) { return document.getElementById(id); }
  function setError(id, msg) { var el = $(id); if (el) el.textContent = msg || ""; }
  function fmtBytes(b) {
    if (b < 1024) return b + " B";
    if (b < 1048576) return (b / 1024).toFixed(1) + " KB";
    return (b / 1048576).toFixed(2) + " MB";
  }

  /* ---------- Pure helpers (unit-tested in scripts/test-v12.js) ---------- */
  var MM_TO_PT = 72 / 25.4;
  function mmToPt(mm) { return mm * MM_TO_PT; }
  function mmToPx(mm, dpi) { return Math.round(mm / 25.4 * (dpi || 300)); }

  var PASSPORT_SIZES = {
    india: { label: "India passport 35 × 45 mm", wMm: 35, hMm: 45 },
    us: { label: "2 × 2 inch (51 × 51 mm)", wMm: 50.8, hMm: 50.8 },
    stamp: { label: "Stamp size 20 × 25 mm", wMm: 20, hMm: 25 },
    custom: { label: "Custom size (mm)", wMm: 35, hMm: 45 }
  };
  var SHEET_SIZES = {
    "4x6": { label: "4 × 6 inch photo paper", wMm: 101.6, hMm: 152.4 },
    a4: { label: "A4 paper", wMm: 210, hMm: 297 }
  };

  /* Grid layout of copies on a sheet. Returns positions in mm from the
     top-left of the sheet, plus how many copies fit at most. */
  function sheetLayout(sheetWMm, sheetHMm, itemWMm, itemHMm, copies, marginMm, gapMm) {
    marginMm = marginMm == null ? 4 : marginMm;
    gapMm = gapMm == null ? 3 : gapMm;
    var cols = Math.max(1, Math.floor((sheetWMm - marginMm * 2 + gapMm) / (itemWMm + gapMm)));
    var rows = Math.max(1, Math.floor((sheetHMm - marginMm * 2 + gapMm) / (itemHMm + gapMm)));
    var maxFit = cols * rows;
    var count = Math.max(1, Math.min(copies || maxFit, maxFit));
    var usedCols = Math.min(cols, count);
    var usedRows = Math.ceil(count / cols);
    var gridW = usedCols * itemWMm + (usedCols - 1) * gapMm;
    var gridH = usedRows * itemHMm + (usedRows - 1) * gapMm;
    var startX = (sheetWMm - gridW) / 2;
    var startY = (sheetHMm - gridH) / 2;
    var positions = [];
    for (var i = 0; i < count; i++) {
      var c = i % cols, r = Math.floor(i / cols);
      positions.push({ xMm: startX + c * (itemWMm + gapMm), yMm: startY + r * (itemHMm + gapMm) });
    }
    return { cols: cols, rows: rows, maxFit: maxFit, count: count, positions: positions };
  }

  /* Aadhaar PVC card is 85.6 × 54 mm. On an A4 sheet the front goes in
     the upper half and the back below it, both centred, with room for
     cut guides. Positions in mm from top-left. */
  var AADHAAR_CARD = { wMm: 85.6, hMm: 54 };
  function aadhaarLayout() {
    var pageW = 210, pageH = 297;
    var x = (pageW - AADHAAR_CARD.wMm) / 2;
    return {
      pageWMm: pageW, pageHMm: pageH, cardWMm: AADHAAR_CARD.wMm, cardHMm: AADHAAR_CARD.hMm,
      front: { xMm: x, yMm: 45 },
      back: { xMm: x, yMm: 45 + AADHAAR_CARD.hMm + 18 }
    };
  }


  /* Auto-detect the two card boxes on an e-Aadhaar page.
     Input: grayscale 0..255, w, h (caller downscales to ~420 wide).
     The standard layout has front (left) and back (right) cards in the
     bottom strip with borders/fill. Finds large ink components there;
     returns {front:{x0,y0,x1,y1}, back:{...}} normalized 0..1, or
     null when not confident (caller falls back to preset fractions). */
  function detectCardBoxes(gray, w, h) {
    if (w < 80 || h < 80) return null;
    var ink = new Uint8Array(w * h);
    for (var i = 0; i < w * h; i++) ink[i] = gray[i] < 232 ? 1 : 0;
    var seen = new Uint8Array(w * h);
    var comps = [];
    var stack = [];
    for (var y = Math.floor(h * 0.42); y < h; y++) {
      for (var x = 0; x < w; x++) {
        var idx = y * w + x;
        if (!ink[idx] || seen[idx]) continue;
        var minX = x, maxX = x, minY = y, maxY = y, count = 0;
        stack.length = 0; stack.push(idx); seen[idx] = 1;
        while (stack.length) {
          var cur = stack.pop();
          var cx = cur % w, cy = (cur / w) | 0;
          count++;
          if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
          var nb = [cur - 1, cur + 1, cur - w, cur + w];
          for (var k = 0; k < 4; k++) {
            var n = nb[k];
            if (n < 0 || n >= w * h || seen[n] || !ink[n]) continue;
            if (k === 0 && cx === 0) continue;
            if (k === 1 && cx === w - 1) continue;
            if (((n / w) | 0) < h * 0.42) continue;
            seen[n] = 1; stack.push(n);
          }
        }
        var bw = maxX - minX + 1, bh = maxY - minY + 1;
        if (bw > w * 0.24 && bh > h * 0.07 && count > w * h * 0.0015) {
          var aspect = bw / bh;
          if (aspect > 1.15 && aspect < 2.4) {
            comps.push({ x0: minX / w, y0: minY / h, x1: (maxX + 1) / w,
                         y1: (maxY + 1) / h, area: bw * bh });
          }
        }
      }
    }
    comps.sort(function (a, b) { return b.area - a.area; });
    var picked = [];
    comps.forEach(function (c) {
      if (picked.length >= 2) return;
      var overlap = picked.some(function (p) {
        return c.x0 < p.x1 && c.x1 > p.x0 && c.y0 < p.y1 && c.y1 > p.y0;
      });
      if (!overlap) picked.push(c);
    });
    if (picked.length === 2) {
      picked.sort(function (a, b) { return a.x0 - b.x0; });
      /* Front must be left of back, roughly same row. */
      if (picked[0].x1 < picked[1].x0 + 0.04 &&
          Math.abs(picked[0].y0 - picked[1].y0) < 0.08) {
        return { front: picked[0], back: picked[1] };
      }
      return null;
    }
    if (picked.length === 1 && picked[0].x1 - picked[0].x0 > 0.7) {
      /* One wide component = both cards joined by a line: split at the
         emptiest column in the middle third. */
      var box = picked[0];
      var bestX = Math.floor(w / 2), bestInk = Infinity;
      for (var cx2 = Math.floor(w * 0.38); cx2 < w * 0.62; cx2++) {
        var colInk = 0;
        for (var cy2 = Math.floor(box.y0 * h); cy2 < box.y1 * h; cy2++) {
          if (ink[cy2 * w + cx2]) colInk++;
        }
        if (colInk < bestInk) { bestInk = colInk; bestX = cx2; }
      }
      var mid = bestX / w;
      return {
        front: { x0: box.x0, y0: box.y0, x1: mid, y1: box.y1 },
        back: { x0: mid, y0: box.y0, x1: box.x1, y1: box.y1 }
      };
    }
    return null;
  }

  /* Source rectangle for cover-fit framing with zoom/move sliders. */
  function coverRect(imgW, imgH, aspect, zoom, moveX, moveY) {
    var scale = Math.max(1, zoom || 1);
    var cropW = imgW, cropH = imgW / aspect;
    if (cropH > imgH) { cropH = imgH; cropW = imgH * aspect; }
    cropW /= scale; cropH /= scale;
    var cx = imgW / 2 + (moveX || 0) * imgW;
    var cy = imgH / 2 + (moveY || 0) * imgH;
    var x = Math.min(Math.max(cx - cropW / 2, 0), imgW - cropW);
    var y = Math.min(Math.max(cy - cropH / 2, 0), imgH - cropH);
    return { x: x, y: y, w: cropW, h: cropH };
  }

  /* Box-blur a 0..255 alpha mask (for soft cutout edges). */
  function blurMask(mask, w, h, radius) {
    if (!radius) return mask;
    var tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    var x, y, i, sum, count;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      sum = 0; count = 0;
      for (i = -radius; i <= radius; i++) {
        var xx = x + i; if (xx < 0 || xx >= w) continue;
        sum += mask[y * w + xx]; count++;
      }
      tmp[y * w + x] = sum / count;
    }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      sum = 0; count = 0;
      for (i = -radius; i <= radius; i++) {
        var yy = y + i; if (yy < 0 || yy >= h) continue;
        sum += tmp[yy * w + x]; count++;
      }
      out[y * w + x] = sum / count;
    }
    return out;
  }

  /* Apply an alpha mask (0..255 per pixel, same w×h) to RGBA data.
     threshold 0..1 shifts the edge: higher keeps less background fringe. */
  function applyAlphaMask(rgba, mask, threshold) {
    var t = (threshold == null ? 0.5 : threshold) * 255;
    var soft = 60; // feather band in alpha units
    for (var i = 0, p = 0; i < mask.length; i++, p += 4) {
      var a = (mask[i] - (t - soft / 2)) / soft;
      a = a < 0 ? 0 : a > 1 ? 255 : a * 255;
      rgba[p + 3] = Math.round(a);
    }
    return rgba;
  }

  /* ---------- Download / print / share ---------- */
  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result).split(",")[1]); };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }
  function downloadBlob(blob, filename) {
    if (global.AndroidBridge && global.AndroidBridge.saveBase64) {
      blobToBase64(blob).then(function (b64) {
        global.AndroidBridge.saveBase64(filename, blob.type || "application/octet-stream", b64);
      });
      return;
    }
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  /* Direct print: in the app this opens Android's print screen
     (Wi-Fi / USB printer picker) via PrintManager. On the web it opens
     the PDF so the browser print dialog can be used. */
  function printPdfBlob(blob, filename) {
    if (global.AndroidBridge && global.AndroidBridge.printPdfBase64) {
      blobToBase64(blob).then(function (b64) {
        global.AndroidBridge.printPdfBase64(filename, b64);
      });
      return "app";
    }
    var url = URL.createObjectURL(blob);
    var win = global.open(url, "_blank");
    if (!win) downloadBlob(blob, filename);
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    return win ? "web" : "download";
  }
  /* Share to WhatsApp / cyber cafe etc. App: Android share sheet.
     Web: Web Share API when available, else plain download. */
  function shareBlob(blob, filename) {
    if (global.AndroidBridge && global.AndroidBridge.shareBase64) {
      blobToBase64(blob).then(function (b64) {
        global.AndroidBridge.shareBase64(filename, blob.type || "application/octet-stream", b64);
      });
      return Promise.resolve("app");
    }
    try {
      var file = new File([blob], filename, { type: blob.type });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        return navigator.share({ files: [file], title: filename }).then(function () { return "web"; });
      }
    } catch (e) { /* fall through to download */ }
    downloadBlob(blob, filename);
    return Promise.resolve("download");
  }

  /* ---------- Lazy library loading (keeps first screen fast) ---------- */
  var scriptCache = {};
  function loadScript(src) {
    if (scriptCache[src]) return scriptCache[src];
    scriptCache[src] = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src; s.onload = resolve;
      s.onerror = function () { reject(new Error("Could not load " + src)); };
      document.body.appendChild(s);
    });
    return scriptCache[src];
  }
  function loadPdfLib() {
    if (global.PDFLib) return Promise.resolve(global.PDFLib);
    return loadScript("assets/vendor/pdf-lib.min.js").then(function () { return global.PDFLib; });
  }
  function loadPdfJs() {
    if (global.pdfjsLib) return Promise.resolve(global.pdfjsLib);
    return loadScript("assets/vendor/pdf.min.js").then(function () {
      global.pdfjsLib.GlobalWorkerOptions.workerSrc = "assets/vendor/pdf.worker.min.js";
      return global.pdfjsLib;
    });
  }
  /* ---- AI background removal v1.6: BiRefNet-lite (MIT) ----
     Model: BiRefNet_lite 512x512 (Zheng et al., MIT licence),
     weights stored int8 (weight-only) = 56 MB bundled file.
     App ma native ONNX Runtime (fast, multi-thread, flip TTA),
     website ma ONNX Runtime Web WASM. Photo kyarey upload thato
     nathi. Remote config thi navo model (trusted host + SHA-256)
     update vagar aavi shake chhe; na male to bundled model.
     RMBG model vapratu nathi (non-commercial licence). */
  var BG_MODEL = {
    type: "birefnet", size: 512, version: 1,
    url: "assets/vendor/birefnet-lite-512-w8.onnx",
    sha256: "fc0558a2b066f04e2d0203ca77953ac0fc02f113fc86a728560766dad04a75dd"
  };
  var bgSessionPromise = null;
  var bgSessionKey = "";

  function bgModelConfig() {
    var cfg = global.TP_REMOTE_ACTIVE && global.TP_REMOTE_ACTIVE.bgModel;
    if (cfg && cfg.enabled && cfg.url && cfg.sha256 &&
        cfg.version > BG_MODEL.version) {
      return { type: cfg.type || "birefnet", size: cfg.size || 512,
               version: cfg.version, url: cfg.url, sha256: cfg.sha256,
               remote: true };
    }
    return BG_MODEL;
  }

  function sha256Hex(buffer) {
    if (!global.crypto || !crypto.subtle) return Promise.resolve("");
    return crypto.subtle.digest("SHA-256", buffer).then(function (hash) {
      return Array.prototype.map.call(new Uint8Array(hash), function (b) {
        return ("0" + b.toString(16)).slice(-2);
      }).join("");
    });
  }

  /* Remote model download (trusted URL remote.js validate kare chhe),
     SHA-256 check pachhi j cache / native ma save thay. */
  function fetchRemoteModel(model) {
    return fetch(model.url).then(function (r) {
      if (!r.ok) throw new Error("model download " + r.status);
      return r.arrayBuffer();
    }).then(function (buf) {
      if (buf.byteLength < 1048576 || buf.byteLength > 220 * 1048576) {
        throw new Error("model size bad");
      }
      return sha256Hex(buf).then(function (hex) {
        if (hex && hex !== model.sha256) throw new Error("model checksum");
        return buf;
      });
    });
  }

  function loadOrt() {
    if (global.ort) return Promise.resolve(global.ort);
    return loadScript("assets/vendor/ort.wasm.min.js").then(function () {
      global.ort.env.wasm.wasmPaths =
        new URL("assets/vendor/", document.baseURI).href;
      global.ort.env.wasm.numThreads = 1;
      return global.ort;
    });
  }

  function loadBgSession(model) {
    var key = model.version + ":" + model.sha256;
    if (bgSessionPromise && bgSessionKey === key) return bgSessionPromise;
    bgSessionKey = key;
    bgSessionPromise = loadOrt().then(function (ort) {
      var opts = { executionProviders: ["wasm"],
                   graphOptimizationLevel: "basic" };
      if (!model.remote) {
        return ort.InferenceSession.create(model.url, opts);
      }
      var cacheName = "tp-bg-model-" + model.version;
      var cached = ("caches" in global)
        ? caches.open("tp-bg-models").then(function (cache) {
            return cache.match(cacheName);
          }).then(function (hit) {
            return hit ? hit.arrayBuffer() : null;
          }).catch(function () { return null; })
        : Promise.resolve(null);
      return cached.then(function (buf) {
        if (buf) return buf;
        return fetchRemoteModel(model).then(function (fresh) {
          if ("caches" in global) {
            caches.open("tp-bg-models").then(function (cache) {
              cache.put(cacheName, new Response(fresh.slice(0)));
            }).catch(function () {});
          }
          return fresh;
        });
      }).then(function (buf) {
        return ort.InferenceSession.create(new Uint8Array(buf), opts);
      }).catch(function () {
        /* Remote model fail: bundled model thi chalse. */
        return ort.InferenceSession.create(BG_MODEL.url, opts);
      });
    });
    return bgSessionPromise;
  }

  /* Model input canvas: photo ne square ma resize (model ej rite
     trained chhe; letterbox pad thi kyarek akhi photo subject
     bani jay chhe, test ma joyu). */
  function letterbox(work, workW, workH, size) {
    var c = document.createElement("canvas");
    c.width = size; c.height = size;
    c.getContext("2d").drawImage(work, 0, 0, size, size);
    return { canvas: c, ox: 0, oy: 0, nw: size, nh: size };
  }

  function modelInput(canvas, size, type) {
    var data = canvas.getContext("2d").getImageData(0, 0, size, size).data;
    var input = new Float32Array(3 * size * size);
    var mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
    for (var i = 0; i < size * size; i++) {
      for (var ch = 0; ch < 3; ch++) {
        var v = data[i * 4 + ch] / 255;
        input[ch * size * size + i] = type === "isnet"
          ? v - 0.5 : (v - mean[ch]) / std[ch];
      }
    }
    return input;
  }

  function wasmAlpha(work, workW, workH, model) {
    var box = letterbox(work, workW, workH, model.size);
    return loadBgSession(model).then(function (session) {
      var ort = global.ort;
      var feeds = {};
      feeds[session.inputNames[0]] = new ort.Tensor(
        "float32", modelInput(box.canvas, model.size, model.type),
        [1, 3, model.size, model.size]);
      return session.run(feeds).then(function (out) {
        var raw = out[session.outputNames[0]].data;
        return { raw: raw, box: box };
      });
    });
  }

  /* Native (app) path: RGB bytes bridge thi jay, alpha pachhu ave.
     Native flip TTA pan kare chhe etle edge vadhu stable. */
  var bgCallbackSeq = 0;
  var bgCallbacks = {};
  global.__tpBgCallback = function (id, alphaB64, error) {
    var cb = bgCallbacks[id];
    if (!cb) return;
    delete bgCallbacks[id];
    if (error || !alphaB64) { cb.reject(new Error(error || "native bg")); return; }
    try {
      var bin = atob(alphaB64);
      var raw = new Float32Array(bin.length);
      for (var i = 0; i < bin.length; i++) raw[i] = bin.charCodeAt(i) / 255;
      cb.resolve(raw);
    } catch (e) { cb.reject(e); }
  };

  function bytesToBase64(bytes) {
    var out = "";
    var chunk = 32768;
    for (var i = 0; i < bytes.length; i += chunk) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(out);
  }

  function nativeAlpha(work, workW, workH, model) {
    var bridge = global.AndroidBridge;
    if (!bridge || !bridge.bgRemoveStart) return null;
    var box = letterbox(work, workW, workH, model.size);
    var data = box.canvas.getContext("2d")
      .getImageData(0, 0, model.size, model.size).data;
    var rgb = new Uint8Array(model.size * model.size * 3);
    for (var i = 0, j = 0; i < data.length; i += 4, j += 3) {
      rgb[j] = data[i]; rgb[j + 1] = data[i + 1]; rgb[j + 2] = data[i + 2];
    }
    var id = "bg" + (++bgCallbackSeq);
    var promise = new Promise(function (resolve, reject) {
      bgCallbacks[id] = { resolve: resolve, reject: reject };
      setTimeout(function () {
        if (bgCallbacks[id]) {
          delete bgCallbacks[id];
          reject(new Error("native bg timeout"));
        }
      }, 240000);
    });
    var started = false;
    try {
      started = bridge.bgRemoveStart(id, bytesToBase64(rgb),
        model.size, model.type, model.version);
    } catch (e) { started = false; }
    if (!started) { delete bgCallbacks[id]; return null; }
    return promise.then(function (raw) { return { raw: raw, box: box }; });
  }

  /* Remote model app ma hoy to native cache ma muko (checksum sathe),
     pachhi native engine ej vaparshe. Ek var j download thashe. */
  function ensureNativeModel(model) {
    var bridge = global.AndroidBridge;
    if (!model.remote || !bridge || !bridge.bgModelInfo) {
      return Promise.resolve();
    }
    var info = null;
    try { info = JSON.parse(bridge.bgModelInfo()); } catch (e) {}
    if (info && info.version >= model.version &&
        info.sha256 === model.sha256) return Promise.resolve();
    return fetchRemoteModel(model).then(function (buf) {
      var bytes = new Uint8Array(buf);
      if (!bridge.bgModelBegin(model.version, model.sha256,
            model.type, model.size)) throw new Error("model begin");
      for (var i = 0; i < bytes.length; i += 393216) {
        if (!bridge.bgModelChunk(
              bytesToBase64(bytes.subarray(i, i + 393216)))) {
          throw new Error("model chunk");
        }
      }
      if (!bridge.bgModelCommit()) throw new Error("model commit");
    }).catch(function () { /* bundled model chalshe */ });
  }

  function rawToAlpha(result, model, workW, workH) {
    var size = model.size, box = result.box, raw = result.raw;
    var mc = document.createElement("canvas");
    mc.width = box.nw; mc.height = box.nh;
    var mctx = mc.getContext("2d");
    var mdata = mctx.createImageData(box.nw, box.nh);
    for (var y = 0; y < box.nh; y++) {
      for (var x = 0; x < box.nw; x++) {
        var v = raw[(y + box.oy) * size + (x + box.ox)];
        if (model.type !== "isnet" && v > 1.5) {
          v = 1 / (1 + Math.exp(-v)); /* logits (WASM) */
        }
        v = Math.max(0, Math.min(1, v)) * 255;
        var q = (y * box.nw + x) * 4;
        mdata.data[q] = mdata.data[q + 1] = mdata.data[q + 2] = v;
        mdata.data[q + 3] = 255;
      }
    }
    mctx.putImageData(mdata, 0, 0);
    var big = document.createElement("canvas");
    big.width = workW; big.height = workH;
    var bctx = big.getContext("2d");
    bctx.imageSmoothingEnabled = true;
    bctx.drawImage(mc, 0, 0, workW, workH);
    var pixels = bctx.getImageData(0, 0, workW, workH).data;
    var alpha = new Float32Array(workW * workH);
    for (var j = 0; j < alpha.length; j++) alpha[j] = pixels[j * 4];
    return alpha;
  }

  /* Separable box blur (sliding window, O(n)) Float32 0..255. */
  function boxBlurFloat(src, w, h, radius) {
    var tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    var x, y, i, sum;
    var win = radius * 2 + 1;
    for (y = 0; y < h; y++) {
      sum = 0;
      for (i = -radius; i <= radius; i++) {
        sum += src[y * w + Math.min(w - 1, Math.max(0, i))];
      }
      for (x = 0; x < w; x++) {
        tmp[y * w + x] = sum / win;
        sum -= src[y * w + Math.max(0, x - radius)];
        sum += src[y * w + Math.min(w - 1, x + radius + 1)];
      }
    }
    for (x = 0; x < w; x++) {
      sum = 0;
      for (i = -radius; i <= radius; i++) {
        sum += tmp[Math.min(h - 1, Math.max(0, i)) * w + x];
      }
      for (y = 0; y < h; y++) {
        out[y * w + x] = sum / win;
        sum -= tmp[Math.max(0, y - radius) * w + x];
        sum += tmp[Math.min(h - 1, y + radius + 1) * w + x];
      }
    }
    return out;
  }

  /* Guided filter: alpha ni edge photo ni edge sathe male, halo
     ochho thay. Guide = photo RGB, p = alpha 0..255. */
  function guidedFilterAlpha(rgba, alpha, w, h) {
    /* v1.8 speed: single luminance guide instead of 3 colour channels
       (3x fewer box blurs; edge quality visually same in samples). */
    var radius = Math.max(2, Math.round(w / 400));
    var eps = 0.015 * 255 * 255;
    var n = w * h, i;
    var guide = new Float32Array(n);
    for (i = 0; i < n; i++) {
      guide[i] = (rgba[i * 4] + rgba[i * 4 + 1] + rgba[i * 4 + 2]) / 3;
    }
    var meanP = boxBlurFloat(alpha, w, h, radius);
    var meanI = boxBlurFloat(guide, w, h, radius);
    var ip = new Float32Array(n), ii = new Float32Array(n);
    for (i = 0; i < n; i++) { ip[i] = guide[i] * alpha[i]; ii[i] = guide[i] * guide[i]; }
    var meanIP = boxBlurFloat(ip, w, h, radius);
    var meanII = boxBlurFloat(ii, w, h, radius);
    var aArr = new Float32Array(n), bArr = new Float32Array(n);
    for (i = 0; i < n; i++) {
      var cov = meanIP[i] - meanI[i] * meanP[i];
      var varI = meanII[i] - meanI[i] * meanI[i];
      var a = cov / (varI + eps);
      aArr[i] = a;
      bArr[i] = meanP[i] - a * meanI[i];
    }
    var aMean = boxBlurFloat(aArr, w, h, radius);
    var bMean = boxBlurFloat(bArr, w, h, radius);
    var out = new Float32Array(n);
    for (i = 0; i < n; i++) {
      out[i] = Math.max(0, Math.min(255, aMean[i] * guide[i] + bMean[i]));
    }
    return out;
  }

  /* Erode a 0..255 mask (separable min filter). */
  function erodeMask(mask, w, h, radius) {
    var tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    var x, y, i, m;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      m = 255;
      for (i = -radius; i <= radius; i++) {
        var xx = x + i; if (xx < 0 || xx >= w) continue;
        if (mask[y * w + xx] < m) m = mask[y * w + xx];
      }
      tmp[y * w + x] = m;
    }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      m = 255;
      for (i = -radius; i <= radius; i++) {
        var yy = y + i; if (yy < 0 || yy >= h) continue;
        if (tmp[yy * w + x] < m) m = tmp[yy * w + x];
      }
      out[y * w + x] = m;
    }
    return out;
  }

  /* Nana background tukda (pag vachche leela dagh vagere) kadho,
     be ke vadhare manas hoy to badha mota tukda rakho, hole bharo. */
  function cleanupAlpha(alpha, w, h) {
    var n = w * h;
    var bin = new Uint8Array(n);
    var i;
    for (i = 0; i < n; i++) bin[i] = alpha[i] > 127 ? 1 : 0;
    var label = new Int32Array(n).fill(-1);
    var comps = [];
    var stack = new Int32Array(n);
    for (var s = 0; s < n; s++) {
      if (!bin[s] || label[s] >= 0) continue;
      var id = comps.length;
      var size = 0, x0 = w, x1 = 0, y0 = h, y1 = 0, sp = 0;
      stack[sp++] = s; label[s] = id;
      while (sp > 0) {
        var p = stack[--sp];
        size++;
        var px = p % w, py = (p / w) | 0;
        if (px < x0) x0 = px; if (px > x1) x1 = px;
        if (py < y0) y0 = py; if (py > y1) y1 = py;
        if (px > 0 && bin[p - 1] && label[p - 1] < 0) { label[p - 1] = id; stack[sp++] = p - 1; }
        if (px < w - 1 && bin[p + 1] && label[p + 1] < 0) { label[p + 1] = id; stack[sp++] = p + 1; }
        if (py > 0 && bin[p - w] && label[p - w] < 0) { label[p - w] = id; stack[sp++] = p - w; }
        if (py < h - 1 && bin[p + w] && label[p + w] < 0) { label[p + w] = id; stack[sp++] = p + w; }
      }
      comps.push({ size: size, x0: x0, x1: x1, y0: y0, y1: y1 });
    }
    if (!comps.length) return alpha;
    var main = comps.reduce(function (a, b) { return b.size > a.size ? b : a; });
    var padX = w * 0.15, padY = h * 0.15;
    var keep = comps.map(function (c) {
      if (c === main) return true;
      if (c.size >= n * 0.01) return true; /* bijo manas / moto bhag */
      if (c.size < n * 0.002) {
        var scx = (c.x0 + c.x1) / 2, scy = (c.y0 + c.y1) / 2;
        return c.size >= n * 0.0008 && scy > (main.y0 + main.y1) / 2 &&
               scx > main.x0 && scx < main.x1;
      }
      var cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2;
      return cx > main.x0 - padX && cx < main.x1 + padX &&
             cy > main.y0 - padY && cy < main.y1 + padY;
    });
    for (i = 0; i < n; i++) {
      if (bin[i] && !keep[label[i]]) alpha[i] = 0;
    }
    var seen = new Uint8Array(n);
    var sp2 = 0;
    function seed(p) { if (!bin[p] && !seen[p]) { seen[p] = 1; stack[sp2++] = p; } }
    var x, y;
    for (x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
    for (y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (sp2 > 0) {
      var p2 = stack[--sp2];
      var qx = p2 % w, qy = (p2 / w) | 0;
      if (qx > 0) seed(p2 - 1);
      if (qx < w - 1) seed(p2 + 1);
      if (qy > 0) seed(p2 - w);
      if (qy < h - 1) seed(p2 + w);
    }
    for (i = 0; i < n; i++) {
      if (!bin[i] && !seen[i] && alpha[i] < 200) alpha[i] = 255;
    }
    return alpha;
  }

  /* Colour decontamination (halvu): edge par original background
     no rang (leelo/bhuro halo) ochho karo, kapda no rang na bagde. */
  function decontaminate(rgba, alpha, w, h) {
    var n = w * h, radius = 10;
    var bgMask = new Float32Array(n);
    var i;
    for (i = 0; i < n; i++) bgMask[i] = alpha[i] < 25 ? 1 : 0;
    var wSum = boxBlurFloat(bgMask, w, h, radius);
    for (var ch = 0; ch < 3; ch++) {
      var weighted = new Float32Array(n);
      for (i = 0; i < n; i++) weighted[i] = rgba[i * 4 + ch] * bgMask[i];
      var bgSum = boxBlurFloat(weighted, w, h, radius);
      for (i = 0; i < n; i++) {
        var a = alpha[i] / 255;
        if (a <= 0.04 || a >= 0.96 || wSum[i] < 0.02) continue;
        var bgc = bgSum[i] / wSum[i];
        var orig = rgba[i * 4 + ch];
        var fixed = (orig - (1 - a) * bgc) / Math.max(a, 0.04);
        rgba[i * 4 + ch] = Math.max(0, Math.min(255,
          orig + 0.7 * (fixed - orig)));
      }
    }
    return rgba;
  }

  function refineAlpha(work, alpha, workW, workH) {
    alpha = cleanupAlpha(alpha, workW, workH);
    var rgba = work.getContext("2d").getImageData(0, 0, workW, workH).data;
    alpha = guidedFilterAlpha(rgba, alpha, workW, workH);
    /* Alpha shrink: faint halo 0 thai jay, solid bhag solid rahe. */
    var shrink = 0.04 * 255;
    for (var i = 0; i < alpha.length; i++) {
      alpha[i] = Math.max(0, Math.min(255,
        (alpha[i] - shrink) * 255 / (255 - 2 * shrink)));
    }
    alpha = cleanupAlpha(alpha, workW, workH);
    return alpha;
  }


  /* v1.8: preload native AI session in background when a BG/passport
     tool opens, so first tap does not pay session-create cost. */
  var aiWarmed = false;
  function warmupAi() {
    if (aiWarmed) return;
    aiWarmed = true;
    try {
      var bridge = global.AndroidBridge;
      if (bridge && bridge.bgWarmup) bridge.bgWarmup(bgModelConfig().version);
    } catch (e) {}
  }

  /* v1.8 loading UI: spinner + step text + % bar + elapsed + Cancel.
     Percent is an honest stage estimate: it creeps during the long
     inference stage and never claims 100% before the result is ready.
     Cancel hides the UI at once and discards the result (native
     inference itself cannot be interrupted mid-run). */
  function aiLoading(noteEl, onCancel) {
    var box = document.createElement("div");
    box.className = "ai-loading";
    box.setAttribute("role", "status");
    box.innerHTML =
      '<div class="ai-spin" aria-hidden="true"></div>' +
      '<div class="ai-load-main">' +
      '<div class="ai-load-step">Loading AI…</div>' +
      '<div class="ai-load-bar"><i></i></div>' +
      '<div class="ai-load-meta"><span class="ai-load-pct">0%</span>' +
      '<span class="ai-load-time">0s</span></div></div>' +
      '<button type="button" class="btn alt small ai-load-cancel">Cancel</button>';
    if (noteEl && noteEl.parentNode) {
      noteEl.parentNode.insertBefore(box, noteEl.nextSibling);
    } else {
      document.body.appendChild(box);
    }
    var stepEl = box.querySelector(".ai-load-step");
    var barEl = box.querySelector(".ai-load-bar i");
    var pctEl = box.querySelector(".ai-load-pct");
    var timeEl = box.querySelector(".ai-load-time");
    var token = { cancelled: false };
    var pct = 0, target = 8, started = Date.now(), timer = null;
    function render() {
      var shown = Math.min(100, Math.round(pct));
      barEl.style.width = shown + "%";
      pctEl.textContent = shown + "%";
      timeEl.textContent = Math.round((Date.now() - started) / 1000) + "s";
    }
    timer = setInterval(function () {
      if (pct < target) pct = Math.min(target, pct + Math.max(0.4, (target - pct) * 0.06));
      render();
    }, 200);
    render();
    box.querySelector(".ai-load-cancel").addEventListener("click", function () {
      token.cancelled = true;
      api.hide();
      if (onCancel) onCancel();
    });
    var api = {
      token: token,
      set: function (nextTarget, text) {
        target = Math.max(target, nextTarget);
        if (text) stepEl.textContent = text;
        if (pct < target - 25) pct = target - 25;
        render();
      },
      finish: function () {
        pct = 100; target = 100;
        stepEl.textContent = "Done ✓";
        render();
        setTimeout(api.hide, 450);
      },
      hide: function () {
        if (timer) { clearInterval(timer); timer = null; }
        if (box.parentNode) box.parentNode.removeChild(box);
      }
    };
    return api;
  }

  /* Person bounding box + head centre from alpha (passport auto-frame). */
  function personFrame(alpha, w, h) {
    var x0 = w, x1 = -1, y0 = h, y1 = -1, i, x, y;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      if (alpha[y * w + x] > 127) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    if (x1 < 0) return null;
    var headBottom = y0 + (y1 - y0) * 0.38, hx = 0, hn = 0;
    for (y = y0; y < headBottom; y++) for (x = x0; x <= x1; x++) {
      if (alpha[y * w + x] > 127) { hx += x; hn++; }
    }
    return { x0: x0 / w, x1: x1 / w, y0: y0 / h, y1: y1 / h,
             headCx: hn ? (hx / hn) / w : (x0 + x1) / 2 / w };
  }

  /* Shared on-device AI segmentation (Passport + BG Remover).
     Returns {alpha:Float32Array 0..255, w, h}. */
  function runSegmentation(img, onProgress, token) {
    function stage(pct, text) { if (onProgress) onProgress(pct, text); }
    function checkCancel() {
      if (token && token.cancelled) throw new Error("cancelled");
    }
    var t0 = Date.now();
    stage(8, "Preparing photo…");
    /* v1.8: 1280 max (was 1600) — post-processing ~36% fewer pixels,
       still well above passport print size (413×531 @300dpi). */
    var maxDim = 1280;
    var scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    var workW = Math.round(img.naturalWidth * scale);
    var workH = Math.round(img.naturalHeight * scale);
    var work = document.createElement("canvas");
    work.width = workW; work.height = workH;
    work.getContext("2d").drawImage(img, 0, 0, workW, workH);
    var model = bgModelConfig();
    stage(18, "Loading AI…");
    return ensureNativeModel(model).then(function () {
      checkCancel();
      stage(32, "Removing background…");
      var native = nativeAlpha(work, workW, workH, model);
      var attempt = native
        ? native.catch(function () {
            return wasmAlpha(work, workW, workH, BG_MODEL)
              .then(function (r) { return { r: r, m: BG_MODEL }; });
          }).then(function (res) {
            return res && res.r ? res : { r: res, m: model };
          })
        : wasmAlpha(work, workW, workH, model)
            .then(function (r) { return { r: r, m: model }; });
      return attempt;
    }).then(function (res) {
      checkCancel();
      stage(88, "Cleaning edges…");
      /* Let the loading UI paint before heavy JS post-processing. */
      return new Promise(function (resolve) {
        setTimeout(function () { resolve(res); }, 30);
      });
    }).then(function (res) {
      checkCancel();
      var alpha = rawToAlpha(res.r, res.m, workW, workH);
      alpha = refineAlpha(work, alpha, workW, workH);
      var personPx = 0;
      for (var i = 0; i < alpha.length; i++) if (alpha[i] > 127) personPx++;
      if (personPx < alpha.length * 0.02) throw new Error("no person found");
      stage(100, "Done ✓");
      return { alpha: alpha, w: workW, h: workH,
               debug: { model: res.m.type, version: res.m.version,
                        ms: Date.now() - t0 } };
    });
  }
  function cutoutFromMask(img, seg, threshold) {
    var canvas = document.createElement("canvas");
    canvas.width = seg.w; canvas.height = seg.h;
    var ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, seg.w, seg.h);
    var data = ctx.getImageData(0, 0, seg.w, seg.h);
    decontaminate(data.data, seg.alpha, seg.w, seg.h);
    applyAlphaMask(data.data, seg.alpha, threshold);
    ctx.putImageData(data, 0, 0);
    return canvas;
  }

  function loadImageFile(file) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () { resolve({ img: img, url: url }); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("bad image")); };
      img.src = url;
    });
  }
  function canvasBlob(canvas, type, quality) {
    return new Promise(function (resolve) { canvas.toBlob(resolve, type, quality); });
  }
  function busy(btn, label) {
    if (!btn) return function () {};
    var old = btn.textContent;
    btn.disabled = true; btn.textContent = label || "Working…";
    return function () { btn.disabled = false; btn.textContent = old; };
  }

  /* Build a print PDF from a sheet canvas at exact physical size. */
  function sheetCanvasToPdf(canvas, sheetWMm, sheetHMm) {
    return loadPdfLib().then(function (PDFLib) {
      return canvasBlob(canvas, "image/jpeg", 0.95).then(function (blob) {
        return blob.arrayBuffer();
      }).then(function (buf) {
        return PDFLib.PDFDocument.create().then(function (doc) {
          return doc.embedJpg(new Uint8Array(buf)).then(function (jpg) {
            var page = doc.addPage([mmToPt(sheetWMm), mmToPt(sheetHMm)]);
            page.drawImage(jpg, { x: 0, y: 0, width: mmToPt(sheetWMm), height: mmToPt(sheetHMm) });
            doc.setTitle("TP Free Tools print sheet");
            doc.setProducer("TP Free Tools");
            return doc.save();
          });
        });
      });
    });
  }

  /* ================================================================
     Passport Photo Studio
     ================================================================ */
  function initPassportStudio() {
    var fileInput = $("pp-file"); if (!fileInput) return;
    warmupAi();
    var state = {
      img: null, cutout: null, maskAlpha: null, workW: 0, workH: 0,
      bgMode: "original", bgColor: "#ffffff", bgImg: null, bgBlur: false
    };
    var preview = $("pp-preview");

    function sizePreset() { return PASSPORT_SIZES[$("pp-size").value] || PASSPORT_SIZES.india; }

    function renderTo(canvas, dpi) {
      var preset = sizePreset();
      var W = mmToPx(preset.wMm, dpi || 300), H = mmToPx(preset.hMm, dpi || 300);
      canvas.width = W; canvas.height = H;
      var ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, W, H);
      var aspect = W / H;
      /* Background layer */
      if (state.bgMode === "color") {
        ctx.fillStyle = state.bgColor; ctx.fillRect(0, 0, W, H);
      } else if (state.bgMode === "image" && state.bgImg) {
        var br = coverRect(state.bgImg.naturalWidth, state.bgImg.naturalHeight, aspect, 1, 0, 0);
        ctx.save();
        if (state.bgBlur) { try { ctx.filter = "blur(6px)"; } catch (e) {} }
        ctx.drawImage(state.bgImg, br.x, br.y, br.w, br.h, -8, -8, W + 16, H + 16);
        ctx.restore();
      } else if (state.bgMode === "transparent") {
        /* leave transparent */
      } else {
        ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
      }
      /* Person layer */
      var layer = (state.bgMode !== "original" && state.cutout) ? state.cutout : state.img;
      if (!layer) return canvas;
      var lw = layer.naturalWidth || layer.width, lh = layer.naturalHeight || layer.height;
      var zoom = parseInt($("pp-zoom").value, 10) / 100;
      var moveX = parseInt($("pp-x").value, 10) / 100;
      var moveY = parseInt($("pp-y").value, 10) / 100;
      var r = coverRect(lw, lh, aspect, zoom, moveX, moveY);
      ctx.drawImage(layer, r.x, r.y, r.w, r.h, 0, 0, W, H);
      return canvas;
    }
    function draw() { if (state.img) renderTo(preview, 300); }

    function onPhoto(file) {
      if (!file) return;
      setError("pp-error", "");
      loadImageFile(file).then(function (loaded) {
        state.img = loaded.img; state.cutout = null; state.maskAlpha = null;
        $("pp-editor").style.display = "block";
        $("pp-note").textContent = "Photo ready. Frame your face, then tap Remove background for a clean studio look.";
        draw();
      }).catch(function () { setError("pp-error", "Could not read that photo."); });
    }
    fileInput.addEventListener("change", function () { onPhoto(fileInput.files[0]); fileInput.value = ""; });
    var camera = $("pp-camera");
    if (camera) camera.addEventListener("change", function () { onPhoto(camera.files[0]); camera.value = ""; });

    ["pp-zoom", "pp-x", "pp-y"].forEach(function (id) { $(id).addEventListener("input", draw); });
    $("pp-size").addEventListener("change", draw);

    /* Background colour swatches + custom colour */
    document.querySelectorAll("#pp-swatches button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.bgColor = btn.getAttribute("data-color");
        $("pp-bg-custom").value = state.bgColor;
        setBgMode(state.cutout ? "color" : state.bgMode);
        if (!state.cutout) {
          $("pp-note").textContent = "Colour selected. Tap Remove background first so the new colour shows behind you.";
        }
        draw();
      });
    });
    $("pp-bg-custom").addEventListener("input", function () {
      state.bgColor = this.value;
      if (state.cutout) setBgMode("color");
      draw();
    });
    var bgFile = $("pp-bg-file");
    bgFile.addEventListener("change", function () {
      var file = bgFile.files[0]; bgFile.value = "";
      if (!file) return;
      loadImageFile(file).then(function (loaded) {
        state.bgImg = loaded.img;
        if (state.cutout) setBgMode("image");
        else $("pp-note").textContent = "Background photo selected. Tap Remove background first so it shows behind you.";
        draw();
      }).catch(function () { setError("pp-error", "Could not read that background photo."); });
    });
    $("pp-bg-blur").addEventListener("change", function () { state.bgBlur = this.checked; draw(); });

    function setBgMode(mode) {
      state.bgMode = mode;
      document.querySelectorAll("#pp-bg-modes button").forEach(function (b) {
        b.classList.toggle("active", b.getAttribute("data-bg") === mode);
      });
    }
    document.querySelectorAll("#pp-bg-modes button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var mode = btn.getAttribute("data-bg");
        if (mode !== "original" && !state.cutout) {
          $("pp-note").textContent = "Tap Remove background first, then choose the new background.";
          return;
        }
        if (mode === "image" && !state.bgImg) {
          $("pp-note").textContent = "Choose a background photo from your gallery below.";
          return;
        }
        setBgMode(mode); draw();
      });
    });

    /* Edge refine slider re-applies the stored mask */
    $("pp-refine").addEventListener("input", function () {
      if (state.maskAlpha) { buildCutout(); draw(); }
    });
    function buildCutout() {
      var canvas = document.createElement("canvas");
      canvas.width = state.workW; canvas.height = state.workH;
      var ctx = canvas.getContext("2d");
      ctx.drawImage(state.img, 0, 0, state.workW, state.workH);
      var data = ctx.getImageData(0, 0, state.workW, state.workH);
      var threshold = parseInt($("pp-refine").value, 10) / 100;
      decontaminate(data.data, state.maskAlpha, state.workW, state.workH);
      applyAlphaMask(data.data, state.maskAlpha, threshold);
      ctx.putImageData(data, 0, 0);
      state.cutout = canvas;
    }

    $("pp-remove-bg").addEventListener("click", function () {
      if (!state.img) { setError("pp-error", "Choose a photo first."); return; }
      setError("pp-error", "");
      var btn = this;
      var done = busy(btn, "Removing background…");
      $("pp-note").textContent = "AI is working on your phone. Your photo is not uploaded anywhere.";
      var load = aiLoading($("pp-note"), function () {
        done();
        $("pp-note").textContent = "Cancelled. Tap Remove background to try again.";
      });
      runSegmentation(state.img, function (pct, text) { load.set(pct, text); },
        load.token).then(function (seg) {
        load.finish();
        state.workW = seg.w; state.workH = seg.h;
        state.maskAlpha = seg.alpha;
        buildCutout();
        if (state.bgMode === "original") setBgMode(state.bgImg ? "image" : "color");
        $("pp-note").textContent = "Background removed. Pick a colour or gallery background, adjust framing, then download or print.";
        draw(); done();
      }).catch(function (err) {
        load.hide();
        done();
        if (err && err.message === "cancelled") return;
        setError("pp-error", err && err.message === "no person found"
          ? "No person was found in this photo. Use a clear front-facing photo of one person."
          : "Background removal could not run on this device. You can still frame and print the photo as it is.");
      });
    });

    function singleCanvas() {
      var canvas = document.createElement("canvas");
      return renderTo(canvas, 300);
    }
    function sheetCanvas() {
      var preset = sizePreset();
      var sheet = SHEET_SIZES[$("pp-sheet-size").value] || SHEET_SIZES["4x6"];
      var copies = parseInt($("pp-copies").value, 10) || 6;
      var layout = sheetLayout(sheet.wMm, sheet.hMm, preset.wMm, preset.hMm, copies);
      var dpi = 300;
      var canvas = document.createElement("canvas");
      canvas.width = mmToPx(sheet.wMm, dpi); canvas.height = mmToPx(sheet.hMm, dpi);
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      var single = singleCanvas();
      var itemW = mmToPx(preset.wMm, dpi), itemH = mmToPx(preset.hMm, dpi);
      layout.positions.forEach(function (pos) {
        var x = mmToPx(pos.xMm, dpi), y = mmToPx(pos.yMm, dpi);
        ctx.drawImage(single, x, y, itemW, itemH);
        /* Cut guide */
        ctx.strokeStyle = "#bbbbbb"; ctx.lineWidth = 1;
        ctx.setLineDash([6, 5]);
        ctx.strokeRect(x, y, itemW, itemH);
        ctx.setLineDash([]);
      });
      return { canvas: canvas, sheet: sheet, count: layout.count };
    }
    function needPhoto() {
      if (!state.img) { setError("pp-error", "Choose a photo first."); return true; }
      return false;
    }
    $("pp-download").addEventListener("click", function () {
      if (needPhoto()) return;
      var transparent = state.bgMode === "transparent" && state.cutout;
      var type = transparent ? "image/png" : "image/jpeg";
      canvasBlob(singleCanvas(), type, 0.95).then(function (blob) {
        if (blob) downloadBlob(blob, "passport-photo." + (transparent ? "png" : "jpg"));
      });
    });
    $("pp-download-png").addEventListener("click", function () {
      if (needPhoto()) return;
      canvasBlob(singleCanvas(), "image/png").then(function (blob) {
        if (blob) downloadBlob(blob, "passport-photo.png");
      });
    });
    $("pp-sheet-jpg").addEventListener("click", function () {
      if (needPhoto()) return;
      var s = sheetCanvas();
      canvasBlob(s.canvas, "image/jpeg", 0.95).then(function (blob) {
        if (blob) downloadBlob(blob, "passport-print-sheet.jpg");
      });
    });
    function sheetPdf() {
      var s = sheetCanvas();
      return sheetCanvasToPdf(s.canvas, s.sheet.wMm, s.sheet.hMm).then(function (bytes) {
        return new Blob([bytes], { type: "application/pdf" });
      });
    }
    $("pp-sheet-pdf").addEventListener("click", function () {
      if (needPhoto()) return;
      var done = busy(this, "Making PDF…");
      sheetPdf().then(function (blob) { downloadBlob(blob, "passport-print-sheet.pdf"); done(); })
        .catch(function () { setError("pp-error", "Could not make the print PDF."); done(); });
    });
    $("pp-print").addEventListener("click", function () {
      if (needPhoto()) return;
      var done = busy(this, "Preparing print…");
      sheetPdf().then(function (blob) {
        var how = printPdfBlob(blob, "passport-print-sheet.pdf");
        $("pp-note").textContent = how === "app"
          ? "Choose your printer in the print screen. Use photo paper and Actual size / 100% scale."
          : "Print screen opened. Choose your printer, photo paper and Actual size / 100% scale.";
        done();
      }).catch(function () { setError("pp-error", "Could not prepare printing."); done(); });
    });
    $("pp-share").addEventListener("click", function () {
      if (needPhoto()) return;
      var done = busy(this, "Preparing…");
      sheetPdf().then(function (blob) { return shareBlob(blob, "passport-print-sheet.pdf"); })
        .then(function () { done(); })
        .catch(function () { setError("pp-error", "Could not share the sheet."); done(); });
    });
  }

  /* ================================================================
     Passport Size Photo (v1.8, separate easy tool)
     Sizes: India 35×45mm, 2×2 inch, stamp, custom mm. Face guide,
     auto face-centre after BG removal, colour/gallery background,
     print sheets 4/6/8/12 on 4×6/A4 with cut guides.
     ================================================================ */
  function initPassportSize() {
    var fileInput = $("ps-file"); if (!fileInput) return;
    warmupAi();
    var state = {
      img: null, cutout: null, maskAlpha: null, workW: 0, workH: 0,
      bgMode: "original", bgColor: "#ffffff", bgImg: null, bgBlur: false
    };
    var preview = $("ps-preview");

    function sizePreset() {
      var key = $("ps-size").value;
      if (key === "custom") {
        var w = Math.min(120, Math.max(10, parseFloat($("ps-custom-w").value) || 35));
        var h = Math.min(160, Math.max(10, parseFloat($("ps-custom-h").value) || 45));
        return { label: "Custom " + w + " × " + h + " mm", wMm: w, hMm: h };
      }
      return PASSPORT_SIZES[key] || PASSPORT_SIZES.india;
    }
    function syncCustom() {
      $("ps-custom-row").style.display =
        $("ps-size").value === "custom" ? "" : "none";
    }
    function renderTo(canvas, dpi) {
      var preset = sizePreset();
      var W = mmToPx(preset.wMm, dpi || 300), H = mmToPx(preset.hMm, dpi || 300);
      canvas.width = W; canvas.height = H;
      var ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, W, H);
      var aspect = W / H;
      if (state.bgMode === "color") {
        ctx.fillStyle = state.bgColor; ctx.fillRect(0, 0, W, H);
      } else if (state.bgMode === "image" && state.bgImg) {
        var br = coverRect(state.bgImg.naturalWidth, state.bgImg.naturalHeight, aspect, 1, 0, 0);
        ctx.save();
        if (state.bgBlur) { try { ctx.filter = "blur(6px)"; } catch (e) {} }
        ctx.drawImage(state.bgImg, br.x, br.y, br.w, br.h, -8, -8, W + 16, H + 16);
        ctx.restore();
      } else if (state.bgMode !== "transparent") {
        ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
      }
      var layer = (state.bgMode !== "original" && state.cutout) ? state.cutout : state.img;
      if (!layer) return canvas;
      var lw = layer.naturalWidth || layer.width, lh = layer.naturalHeight || layer.height;
      var zoom = parseInt($("ps-zoom").value, 10) / 100;
      var moveX = parseInt($("ps-x").value, 10) / 100;
      var moveY = parseInt($("ps-y").value, 10) / 100;
      var r = coverRect(lw, lh, aspect, zoom, moveX, moveY);
      ctx.drawImage(layer, r.x, r.y, r.w, r.h, 0, 0, W, H);
      return canvas;
    }
    function draw() { if (state.img) renderTo(preview, 300); updateSheetNote(); }
    function updateSheetNote() {
      var el = $("ps-sheet-note"); if (!el) return;
      var preset = sizePreset();
      var sheet = SHEET_SIZES[$("ps-sheet-size").value] || SHEET_SIZES["4x6"];
      var copies = parseInt($("ps-copies").value, 10) || 6;
      var layout = sheetLayout(sheet.wMm, sheet.hMm, preset.wMm, preset.hMm, copies);
      el.textContent = layout.count < copies
        ? "Note: only " + layout.count + " copies of this size fit on " +
          sheet.label + ". Choose A4 for more copies."
        : copies + " copies on " + sheet.label + " — cut on the dashed lines.";
    }
    function onPhoto(file) {
      if (!file) return;
      setError("ps-error", "");
      loadImageFile(file).then(function (loaded) {
        state.img = loaded.img; state.cutout = null; state.maskAlpha = null;
        $("ps-editor").style.display = "block";
        $("ps-note").textContent =
          "Photo ready. Keep your face inside the oval guide, then tap Remove background.";
        draw();
      }).catch(function () { setError("ps-error", "Could not read that photo."); });
    }
    fileInput.addEventListener("change", function () { onPhoto(fileInput.files[0]); fileInput.value = ""; });
    var camera = $("ps-camera");
    if (camera) camera.addEventListener("change", function () { onPhoto(camera.files[0]); camera.value = ""; });
    ["ps-zoom", "ps-x", "ps-y"].forEach(function (id) { $(id).addEventListener("input", draw); });
    $("ps-size").addEventListener("change", function () { syncCustom(); draw(); });
    ["ps-custom-w", "ps-custom-h"].forEach(function (id) {
      $(id).addEventListener("input", draw);
    });
    $("ps-sheet-size").addEventListener("change", updateSheetNote);
    $("ps-copies").addEventListener("change", updateSheetNote);
    syncCustom();

    document.querySelectorAll("#ps-swatches button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.bgColor = btn.getAttribute("data-color");
        $("ps-bg-custom").value = state.bgColor;
        if (state.cutout) setBgMode("color");
        else $("ps-note").textContent =
          "Colour selected. Tap Remove background first so the new colour shows behind you.";
        draw();
      });
    });
    $("ps-bg-custom").addEventListener("input", function () {
      state.bgColor = this.value;
      if (state.cutout) setBgMode("color");
      draw();
    });
    var bgFile = $("ps-bg-file");
    bgFile.addEventListener("change", function () {
      var file = bgFile.files[0]; bgFile.value = "";
      if (!file) return;
      loadImageFile(file).then(function (loaded) {
        state.bgImg = loaded.img;
        if (state.cutout) setBgMode("image");
        else $("ps-note").textContent =
          "Background photo selected. Tap Remove background first so it shows behind you.";
        draw();
      }).catch(function () { setError("ps-error", "Could not read that background photo."); });
    });
    $("ps-bg-blur").addEventListener("change", function () { state.bgBlur = this.checked; draw(); });
    function setBgMode(mode) {
      state.bgMode = mode;
      document.querySelectorAll("#ps-bg-modes button").forEach(function (b) {
        b.classList.toggle("active", b.getAttribute("data-bg") === mode);
      });
    }
    document.querySelectorAll("#ps-bg-modes button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var mode = btn.getAttribute("data-bg");
        if (mode !== "original" && !state.cutout) {
          $("ps-note").textContent = "Tap Remove background first, then choose the new background.";
          return;
        }
        if (mode === "image" && !state.bgImg) {
          $("ps-note").textContent = "Choose a background photo from your gallery below.";
          return;
        }
        setBgMode(mode); draw();
      });
    });
    $("ps-refine").addEventListener("input", function () {
      if (state.maskAlpha) { buildCutout(); draw(); }
    });
    function buildCutout() {
      var canvas = document.createElement("canvas");
      canvas.width = state.workW; canvas.height = state.workH;
      var ctx = canvas.getContext("2d");
      ctx.drawImage(state.img, 0, 0, state.workW, state.workH);
      var data = ctx.getImageData(0, 0, state.workW, state.workH);
      var threshold = parseInt($("ps-refine").value, 10) / 100;
      decontaminate(data.data, state.maskAlpha, state.workW, state.workH);
      applyAlphaMask(data.data, state.maskAlpha, threshold);
      ctx.putImageData(data, 0, 0);
      state.cutout = canvas;
    }
    /* Auto face-centre: head centre -> move sliders, head height ->
       gentle zoom so face fills the frame like a studio photo. */
    function autoFrame(seg) {
      var f = personFrame(seg.alpha, seg.w, seg.h);
      if (!f) return;
      var moveX = Math.round(Math.max(-40, Math.min(40, (f.headCx - 0.5) * 100)));
      var personH = f.y1 - f.y0;
      var moveY = Math.round(Math.max(-40, Math.min(40, (f.y0 + personH * 0.32 - 0.5) * 100)));
      $("ps-x").value = moveX;
      $("ps-y").value = moveY;
      if (personH > 0.85) $("ps-zoom").value = 100;
      else if (personH < 0.55) $("ps-zoom").value = 150;
      else $("ps-zoom").value = 118;
    }
    $("ps-remove-bg").addEventListener("click", function () {
      if (!state.img) { setError("ps-error", "Choose a photo first."); return; }
      setError("ps-error", "");
      var done = busy(this, "Removing background…");
      $("ps-note").textContent = "AI is working on your phone. Your photo is not uploaded anywhere.";
      var load = aiLoading($("ps-note"), function () {
        done();
        $("ps-note").textContent = "Cancelled. Tap Remove background to try again.";
      });
      runSegmentation(state.img, function (pct, text) { load.set(pct, text); },
        load.token).then(function (seg) {
        load.finish();
        state.workW = seg.w; state.workH = seg.h;
        state.maskAlpha = seg.alpha;
        buildCutout();
        autoFrame(seg);
        if (state.bgMode === "original") setBgMode(state.bgImg ? "image" : "color");
        $("ps-note").textContent =
          "Done — face centred automatically. Pick white/blue/red or gallery background, " +
          "adjust with sliders if needed, then download or print the sheet.";
        draw(); done();
      }).catch(function (err) {
        load.hide();
        done();
        if (err && err.message === "cancelled") return;
        setError("ps-error", err && err.message === "no person found"
          ? "No person was found in this photo. Use a clear front-facing photo of one person."
          : "Background removal could not run on this device. You can still frame and print the photo as it is.");
      });
    });
    function singleCanvas() {
      var canvas = document.createElement("canvas");
      return renderTo(canvas, 300);
    }
    function sheetCanvas() {
      var preset = sizePreset();
      var sheet = SHEET_SIZES[$("ps-sheet-size").value] || SHEET_SIZES["4x6"];
      var copies = parseInt($("ps-copies").value, 10) || 6;
      var layout = sheetLayout(sheet.wMm, sheet.hMm, preset.wMm, preset.hMm, copies);
      var dpi = 300;
      var canvas = document.createElement("canvas");
      canvas.width = mmToPx(sheet.wMm, dpi); canvas.height = mmToPx(sheet.hMm, dpi);
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      var single = singleCanvas();
      var itemW = mmToPx(preset.wMm, dpi), itemH = mmToPx(preset.hMm, dpi);
      layout.positions.forEach(function (pos) {
        var x = mmToPx(pos.xMm, dpi), y = mmToPx(pos.yMm, dpi);
        ctx.drawImage(single, x, y, itemW, itemH);
        ctx.strokeStyle = "#bbbbbb"; ctx.lineWidth = 1;
        ctx.setLineDash([6, 5]);
        ctx.strokeRect(x, y, itemW, itemH);
        ctx.setLineDash([]);
      });
      return { canvas: canvas, sheet: sheet, count: layout.count };
    }
    function needPhoto() {
      if (!state.img) { setError("ps-error", "Choose a photo first."); return true; }
      return false;
    }
    $("ps-download").addEventListener("click", function () {
      if (needPhoto()) return;
      var transparent = state.bgMode === "transparent" && state.cutout;
      canvasBlob(singleCanvas(), transparent ? "image/png" : "image/jpeg", 0.95)
        .then(function (blob) {
          if (blob) downloadBlob(blob, "passport-size-photo." + (transparent ? "png" : "jpg"));
        });
    });
    $("ps-download-png").addEventListener("click", function () {
      if (needPhoto()) return;
      canvasBlob(singleCanvas(), "image/png").then(function (blob) {
        if (blob) downloadBlob(blob, "passport-size-photo.png");
      });
    });
    $("ps-sheet-jpg").addEventListener("click", function () {
      if (needPhoto()) return;
      var s = sheetCanvas();
      canvasBlob(s.canvas, "image/jpeg", 0.95).then(function (blob) {
        if (blob) downloadBlob(blob, "passport-size-sheet.jpg");
      });
    });
    function sheetPdf() {
      var s = sheetCanvas();
      return sheetCanvasToPdf(s.canvas, s.sheet.wMm, s.sheet.hMm).then(function (bytes) {
        return new Blob([bytes], { type: "application/pdf" });
      });
    }
    $("ps-sheet-pdf").addEventListener("click", function () {
      if (needPhoto()) return;
      var done = busy(this, "Making PDF…");
      sheetPdf().then(function (blob) { downloadBlob(blob, "passport-size-sheet.pdf"); done(); })
        .catch(function () { setError("ps-error", "Could not make the print PDF."); done(); });
    });
    $("ps-print").addEventListener("click", function () {
      if (needPhoto()) return;
      var done = busy(this, "Preparing print…");
      sheetPdf().then(function (blob) {
        var how = printPdfBlob(blob, "passport-size-sheet.pdf");
        $("ps-note").textContent = how === "app"
          ? "Choose your printer in the print screen. Use photo paper and Actual size / 100% scale."
          : "Print screen opened. Choose your printer, photo paper and Actual size / 100% scale.";
        done();
      }).catch(function () { setError("ps-error", "Could not prepare printing."); done(); });
    });
    $("ps-share").addEventListener("click", function () {
      if (needPhoto()) return;
      var done = busy(this, "Preparing…");
      sheetPdf().then(function (blob) { return shareBlob(blob, "passport-size-sheet.pdf"); })
        .then(function () { done(); })
        .catch(function () { setError("ps-error", "Could not share the sheet."); done(); });
    });
    updateSheetNote();
  }

  /* ================================================================
     Aadhaar Card Print
     Privacy: this tool never asks for an Aadhaar number, OTP or UIDAI
     login, and never downloads anything. It only arranges a file the
     user already has, on-device. Nothing is stored or uploaded.
     ================================================================ */
  function initAadhaar() {
    var pdfInput = $("aad-pdf"); if (!pdfInput) return;
    var sides = {
      front: { img: null, canvas: null, crop: { l: 4, r: 52, t: 72, b: 5 } },
      back: { img: null, canvas: null, crop: { l: 52, r: 4, t: 72, b: 5 } }
    };
    var pdfBytes = null;

    function sideCanvas(side) {
      var s = sides[side];
      if (!s.canvas) return null;
      var c = s.crop;
      var sx = Math.round(s.canvas.width * c.l / 100);
      var sy = Math.round(s.canvas.height * c.t / 100);
      var sw = Math.max(1, Math.round(s.canvas.width * (1 - (c.l + c.r) / 100)));
      var sh = Math.max(1, Math.round(s.canvas.height * (1 - (c.t + c.b) / 100)));
      var out = document.createElement("canvas");
      out.width = sw; out.height = sh;
      out.getContext("2d").drawImage(s.canvas, sx, sy, sw, sh, 0, 0, sw, sh);
      return out;
    }
    function syncSliders(side) {
      ["l", "r", "t", "b"].forEach(function (edge) {
        $("aad-" + side + "-" + edge).value = Math.round(sides[side].crop[edge]);
      });
    }
    /* Source page/photo with 4 draggable dots on the crop corners. */
    function drawSource(side) {
      var src = sides[side].canvas;
      var canvas = $("aad-" + side + "-source");
      if (!src || !canvas) return;
      var W = 900;
      var H = Math.round(W * src.height / src.width);
      canvas.width = W; canvas.height = H;
      var ctx = canvas.getContext("2d");
      ctx.drawImage(src, 0, 0, W, H);
      var c = sides[side].crop;
      var x0 = c.l / 100 * W, x1 = (1 - c.r / 100) * W;
      var y0 = c.t / 100 * H, y1 = (1 - c.b / 100) * H;
      ctx.fillStyle = "rgba(5,7,15,0.45)";
      ctx.fillRect(0, 0, W, y0); ctx.fillRect(0, y1, W, H - y1);
      ctx.fillRect(0, y0, x0, y1 - y0); ctx.fillRect(x1, y0, W - x1, y1 - y0);
      ctx.strokeStyle = "#ff2e88"; ctx.lineWidth = 4;
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].forEach(function (pt) {
        ctx.beginPath(); ctx.arc(pt[0], pt[1], 24, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255,46,136,0.92)"; ctx.fill();
        ctx.lineWidth = 5; ctx.strokeStyle = "#ffffff"; ctx.stroke();
        ctx.beginPath(); ctx.arc(pt[0], pt[1], 6, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff"; ctx.fill();
      });
    }
    function drawPreview(side) {
      var preview = $("aad-" + side + "-preview");
      var cropped = sideCanvas(side);
      if (!cropped) { preview.style.display = "none"; return; }
      preview.width = cropped.width; preview.height = cropped.height;
      preview.getContext("2d").drawImage(cropped, 0, 0);
      preview.style.display = "block";
      $("aad-" + side + "-editor").style.display = "block";
      drawSource(side);
    }
    function setSideImage(side, canvas) {
      sides[side].canvas = canvas;
      drawPreview(side);
    }
    ["front", "back"].forEach(function (side) {
      ["l", "r", "t", "b"].forEach(function (edge) {
        var slider = $("aad-" + side + "-" + edge);
        slider.value = sides[side].crop[edge];
        slider.addEventListener("input", function () {
          sides[side].crop[edge] = parseInt(slider.value, 10);
          drawPreview(side);
        });
      });
      /* 4-dot drag on the source canvas. */
      var srcCanvas = $("aad-" + side + "-source");
      var dragCorner = -1;
      function srcPos(ev) {
        var rect = srcCanvas.getBoundingClientRect();
        return { x: (ev.clientX - rect.left) / rect.width,
                 y: (ev.clientY - rect.top) / rect.height };
      }
      if (srcCanvas) {
        srcCanvas.addEventListener("pointerdown", function (ev) {
          if (!sides[side].canvas) return;
          var pos = srcPos(ev), c = sides[side].crop;
          var corners = [
            { x: c.l / 100, y: c.t / 100 }, { x: 1 - c.r / 100, y: c.t / 100 },
            { x: 1 - c.r / 100, y: 1 - c.b / 100 }, { x: c.l / 100, y: 1 - c.b / 100 }
          ];
          var best = -1, bestDist = 0.16;
          corners.forEach(function (pt, i) {
            var d = Math.hypot(pt.x - pos.x, pt.y - pos.y);
            if (d < bestDist) { bestDist = d; best = i; }
          });
          if (best >= 0) {
            dragCorner = best;
            srcCanvas.setPointerCapture(ev.pointerId);
            ev.preventDefault();
          }
        });
        srcCanvas.addEventListener("pointermove", function (ev) {
          if (dragCorner < 0) return;
          var pos = srcPos(ev), c = sides[side].crop;
          var x = Math.min(0.98, Math.max(0.02, pos.x));
          var y = Math.min(0.98, Math.max(0.02, pos.y));
          if (dragCorner === 0 || dragCorner === 3) c.l = Math.min(x * 100, 100 - c.r - 5);
          if (dragCorner === 1 || dragCorner === 2) c.r = Math.min((1 - x) * 100, 100 - c.l - 5);
          if (dragCorner === 0 || dragCorner === 1) c.t = Math.min(y * 100, 100 - c.b - 5);
          if (dragCorner === 2 || dragCorner === 3) c.b = Math.min((1 - y) * 100, 100 - c.t - 5);
          syncSliders(side);
          drawPreview(side);
          ev.preventDefault();
        });
        function endDotDrag() { dragCorner = -1; }
        srcCanvas.addEventListener("pointerup", endDotDrag);
        srcCanvas.addEventListener("pointercancel", endDotDrag);
      }
      var photoBtn = $("aad-" + side + "-photo-btn");
      var input = $("aad-" + side + "-file");
      if (photoBtn) photoBtn.addEventListener("click", function () { input.click(); });
      input.addEventListener("change", function () {
        var file = input.files[0]; input.value = "";
        if (!file) return;
        loadImageFile(file).then(function (loaded) {
          var canvas = document.createElement("canvas");
          var maxDim = 2200;
          var scale = Math.min(1, maxDim / Math.max(loaded.img.naturalWidth, loaded.img.naturalHeight));
          canvas.width = Math.round(loaded.img.naturalWidth * scale);
          canvas.height = Math.round(loaded.img.naturalHeight * scale);
          canvas.getContext("2d").drawImage(loaded.img, 0, 0, canvas.width, canvas.height);
          sides[side].crop = { l: 2, r: 2, t: 2, b: 2 };
          syncSliders(side);
          setSideImage(side, canvas);
          $("aad-note").textContent = side === "front"
            ? "Front photo added. Drag the 4 dots to the card edges."
            : "Back photo added. Drag the 4 dots to the card edges.";
        }).catch(function () { setError("aad-error", "Could not read that image."); });
      });
    });

    function renderPdfPage(pdfjs, doc, pageNo) {
      return doc.getPage(pageNo).then(function (page) {
        var viewport = page.getViewport({ scale: 2.5 });
        var canvas = document.createElement("canvas");
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        var ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
        return page.render({ canvasContext: ctx, viewport: viewport }).promise.then(function () {
          return canvas;
        });
      });
    }
    function boxToCrop(box) {
      var pad = 0.004;
      return {
        l: Math.max(0, (box.x0 - pad) * 100),
        r: Math.max(0, (1 - box.x1 - pad) * 100),
        t: Math.max(0, (box.y0 - pad) * 100),
        b: Math.max(0, (1 - box.y1 - pad) * 100)
      };
    }
    function autoCropFromPage(canvas) {
      /* Downscale + grayscale, then detect front/back card boxes. */
      var w = 420;
      var h = Math.max(80, Math.round(w * canvas.height / canvas.width));
      var small = document.createElement("canvas");
      small.width = w; small.height = h;
      var ctx = small.getContext("2d");
      ctx.drawImage(canvas, 0, 0, w, h);
      var data;
      try { data = ctx.getImageData(0, 0, w, h).data; }
      catch (e) { return false; }
      var gray = new Float32Array(w * h);
      for (var i = 0, j = 0; i < gray.length; i++, j += 4) {
        gray[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
      }
      var boxes = detectCardBoxes(gray, w, h);
      if (!boxes) return false;
      sides.front.crop = boxToCrop(boxes.front);
      sides.back.crop = boxToCrop(boxes.back);
      return true;
    }
    function showPasswordBox(wrong) {
      $("aad-password-wrap").style.display = "block";
      $("aad-password-error").textContent = wrong
        ? "Wrong password. Check capital letters and birth year, then try again."
        : "";
      $("aad-note").textContent = wrong
        ? "That password did not open the PDF."
        : "This PDF is password-protected. Type its password below.";
      var pw = $("aad-password");
      pw.value = "";
      setTimeout(function () { pw.focus(); }, 60);
      $("aad-password-wrap").scrollIntoView({ behavior: "smooth", block: "center" });
    }
    function openPdf(password) {
      setError("aad-error", "");
      var goBtn = $("aad-password-go");
      var done = busy(goBtn, "Opening…");
      return loadPdfJs().then(function (pdfjs) {
        var opts = { data: pdfBytes.slice(0), standardFontDataUrl: "assets/vendor/standard_fonts/" };
        if (password) opts.password = password;
        return pdfjs.getDocument(opts).promise.then(function (doc) {
          /* Password worked: clear it everywhere, keep nothing. */
          $("aad-password-wrap").style.display = "none";
          $("aad-password").value = "";
          $("aad-password-error").textContent = "";
          var jobs = [renderPdfPage(pdfjs, doc, 1)];
          if (doc.numPages >= 2) jobs.push(renderPdfPage(pdfjs, doc, 2));
          return Promise.all(jobs).then(function (canvases) {
            pdfBytes = null;
            if (canvases.length === 2) {
              sides.front.crop = { l: 2, r: 2, t: 2, b: 2 };
              sides.back.crop = { l: 2, r: 2, t: 2, b: 2 };
              setSideImage("front", canvases[0]);
              setSideImage("back", canvases[1]);
              $("aad-note").textContent = "PDF opened. Both pages loaded — drag the 4 dots on each side to the card edges, then save or print below.";
            } else {
              var detected = autoCropFromPage(canvases[0]);
              if (!detected) {
                /* Standard e-Aadhaar layout preset: cards bottom-left/right. */
                sides.front.crop = { l: 4, r: 52, t: 72, b: 5 };
                sides.back.crop = { l: 52, r: 4, t: 72, b: 5 };
              }
              setSideImage("front", canvases[0]);
              setSideImage("back", canvases[0]);
              $("aad-note").textContent = detected
                ? "PDF opened. Front and back auto-cropped — check both previews, drag the 4 dots if needed, then save or print below."
                : "PDF opened. Front and back crops are pre-set to the card at the bottom — drag the 4 dots so each preview shows only one card side.";
            }
            ["front", "back"].forEach(function (side) {
              syncSliders(side);
              drawPreview(side);
            });
            $("aad-front-editor").scrollIntoView({ behavior: "smooth", block: "start" });
          });
        });
      }).catch(function (err) {
        /* Clear the typed password after every use, right or wrong. */
        $("aad-password").value = "";
        var isPassword = err && (err.name === "PasswordException" ||
          /password/i.test(String(err.message || "")));
        if (isPassword) {
          /* pdf.js code 2 = incorrect password; a password was tried. */
          showPasswordBox(!!password || (err && err.code === 2));
        } else {
          setError("aad-error", "Could not open that PDF. Check the file, or add front and back photos below instead.");
        }
      }).then(done, done);
    }
    $("aad-select-btn").addEventListener("click", function () { pdfInput.click(); });
    pdfInput.addEventListener("change", function () {
      var file = pdfInput.files[0]; pdfInput.value = "";
      if (!file) return;
      $("aad-file-name").textContent = "Selected: " + file.name;
      $("aad-password-wrap").style.display = "none";
      $("aad-password").value = "";
      file.arrayBuffer().then(function (buf) {
        pdfBytes = new Uint8Array(buf);
        $("aad-note").textContent = "Opening your file on this phone…";
        return openPdf(null);
      }).catch(function () {
        setError("aad-error", "Could not read that file. Select the e-Aadhaar PDF again.");
      });
    });
    $("aad-password-eye").addEventListener("click", function () {
      var pw = $("aad-password");
      var show = pw.type === "password";
      pw.type = show ? "text" : "password";
      this.textContent = show ? "Hide" : "Show";
      this.setAttribute("aria-label", show ? "Hide password" : "Show password");
      pw.focus();
    });
    function submitPassword() {
      var pw = $("aad-password").value;
      if (!pdfBytes) { setError("aad-error", "Select the Aadhaar PDF first."); return; }
      if (!pw) {
        $("aad-password-error").textContent = "Type the PDF password first.";
        $("aad-password").focus();
        return;
      }
      openPdf(pw);
    }
    $("aad-password-go").addEventListener("click", submitPassword);
    $("aad-password").addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") { ev.preventDefault(); submitPassword(); }
    });

    function needSides() {
      if (!sides.front.canvas || !sides.back.canvas) {
        setError("aad-error", "Add the e-Aadhaar PDF, or both front and back photos, first.");
        return true;
      }
      return false;
    }
    /* A4 sheet canvas at 300 dpi with both sides at true card size. */
    function sheetCanvas() {
      var layout = aadhaarLayout();
      var dpi = 300;
      var canvas = document.createElement("canvas");
      canvas.width = mmToPx(layout.pageWMm, dpi);
      canvas.height = mmToPx(layout.pageHMm, dpi);
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#333333";
      ctx.font = "600 34px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("Aadhaar card — print at Actual size (100%), then cut on the dashed lines",
        canvas.width / 2, mmToPx(28, dpi));
      [["front", layout.front], ["back", layout.back]].forEach(function (pair) {
        var img = sideCanvas(pair[0]), pos = pair[1];
        var x = mmToPx(pos.xMm, dpi), y = mmToPx(pos.yMm, dpi);
        var w = mmToPx(layout.cardWMm, dpi), h = mmToPx(layout.cardHMm, dpi);
        ctx.drawImage(img, x, y, w, h);
        ctx.strokeStyle = "#999999"; ctx.lineWidth = 2;
        ctx.setLineDash([10, 8]);
        ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]);
      });
      return canvas;
    }
    function sheetPdf() {
      var mode = $("aad-mode").value;
      if (mode === "full") {
        /* Two A4 pages, one side per page, large. */
        return loadPdfLib().then(function (PDFLib) {
          return PDFLib.PDFDocument.create().then(function (doc) {
            var chain = Promise.resolve();
            ["front", "back"].forEach(function (side) {
              chain = chain.then(function () {
                return canvasBlob(sideCanvas(side), "image/jpeg", 0.95)
                  .then(function (blob) { return blob.arrayBuffer(); })
                  .then(function (buf) { return doc.embedJpg(new Uint8Array(buf)); })
                  .then(function (jpg) {
                    var pw = mmToPt(210), ph = mmToPt(297), margin = mmToPt(12);
                    var scale = Math.min((pw - margin * 2) / jpg.width, (ph - margin * 2) / jpg.height);
                    var w = jpg.width * scale, h = jpg.height * scale;
                    var page = doc.addPage([pw, ph]);
                    page.drawImage(jpg, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
                  });
              });
            });
            return chain.then(function () { return doc.save(); });
          });
        }).then(function (bytes) { return new Blob([bytes], { type: "application/pdf" }); });
      }
      var layout = aadhaarLayout();
      return sheetCanvasToPdf(sheetCanvas(), layout.pageWMm, layout.pageHMm)
        .then(function (bytes) { return new Blob([bytes], { type: "application/pdf" }); });
    }
    $("aad-sheet-pdf").addEventListener("click", function () {
      if (needSides()) return;
      var done = busy(this, "Making PDF…");
      sheetPdf().then(function (blob) {
        downloadBlob(blob, "aadhaar-print-sheet.pdf");
        $("aad-note").textContent = "Saved print PDF to Downloads: aadhaar-print-sheet.pdf — print at Actual size / 100%.";
        done();
      })
        .catch(function () { setError("aad-error", "Could not make the print PDF."); done(); });
    });
    $("aad-sheet-jpg").addEventListener("click", function () {
      if (needSides()) return;
      canvasBlob(sheetCanvas(), "image/jpeg", 0.95).then(function (blob) {
        if (blob) {
          downloadBlob(blob, "aadhaar-print-sheet.jpg");
          $("aad-note").textContent = "Saved sheet JPG to Downloads: aadhaar-print-sheet.jpg — print at Actual size / 100%.";
        }
      });
    });
    $("aad-print").addEventListener("click", function () {
      if (needSides()) return;
      var done = busy(this, "Preparing print…");
      sheetPdf().then(function (blob) {
        var how = printPdfBlob(blob, "aadhaar-print-sheet.pdf");
        $("aad-note").textContent = how === "app"
          ? "Choose your printer in the print screen. Select Actual size / 100% so the card prints at true PVC size."
          : "Print screen opened. Select Actual size / 100% so the card prints at true PVC size.";
        done();
      }).catch(function () { setError("aad-error", "Could not prepare printing."); done(); });
    });
    $("aad-share").addEventListener("click", function () {
      if (needSides()) return;
      var done = busy(this, "Preparing…");
      sheetPdf().then(function (blob) { return shareBlob(blob, "aadhaar-print-sheet.pdf"); })
        .then(function () { done(); })
        .catch(function () { setError("aad-error", "Could not share the sheet."); done(); });
    });
  }

  /* ================================================================
     AI Background Remover (standalone tool, same on-device model)
     ================================================================ */
  function initBgRemover() {
    var fileInput = $("bg-file"); if (!fileInput) return;
    warmupAi();
    var state = { img: null, seg: null, cutout: null, brushMode: "off",
                  undoStack: [],
                  bgMode: "transparent", bgColor: "#ffffff", bgImg: null, bgBlur: false };
    var before = $("bg-before"), after = $("bg-after");

    function renderAfter() {
      if (!state.cutout) return;
      var W = state.cutout.width, H = state.cutout.height;
      after.width = W; after.height = H;
      var ctx = after.getContext("2d");
      ctx.clearRect(0, 0, W, H);
      if (state.bgMode === "color") {
        ctx.fillStyle = state.bgColor; ctx.fillRect(0, 0, W, H);
      } else if (state.bgMode === "image" && state.bgImg) {
        var r = coverRect(state.bgImg.naturalWidth, state.bgImg.naturalHeight, W / H, 1, 0, 0);
        ctx.save();
        if (state.bgBlur) { try { ctx.filter = "blur(8px)"; } catch (e) {} }
        ctx.drawImage(state.bgImg, r.x, r.y, r.w, r.h, -10, -10, W + 20, H + 20);
        ctx.restore();
      }
      ctx.drawImage(state.cutout, 0, 0);
      after.style.display = "block";
    }
    function rebuildCutout() {
      if (!state.seg) return;
      state.cutout = cutoutFromMask(state.img, state.seg,
        parseInt($("bg-refine").value, 10) / 100);
      renderAfter();
    }
    function onPhoto(file) {
      if (!file) return;
      setError("bg-error", "");
      loadImageFile(file).then(function (loaded) {
        state.img = loaded.img; state.seg = null; state.cutout = null;
        state.undoStack = [];
        before.src = loaded.url;
        before.style.display = "block";
        after.style.display = "none";
        $("bg-editor").style.display = "block";
        $("bg-note").textContent = "Photo ready. Tap AI Remove Background.";
      }).catch(function () { setError("bg-error", "Could not read that photo."); });
    }
    fileInput.addEventListener("change", function () { onPhoto(fileInput.files[0]); fileInput.value = ""; });
    var camera = $("bg-camera");
    if (camera) camera.addEventListener("change", function () { onPhoto(camera.files[0]); camera.value = ""; });

    $("bg-remove").addEventListener("click", function () {
      if (!state.img) { setError("bg-error", "Choose a photo first."); return; }
      setError("bg-error", "");
      var done = busy(this, "AI removing background…");
      $("bg-note").textContent = "AI is working on your phone. Your photo is not uploaded anywhere.";
      var load = aiLoading($("bg-note"), function () {
        done();
        $("bg-note").textContent = "Cancelled. Tap AI Remove Background to try again.";
      });
      runSegmentation(state.img, function (pct, text) { load.set(pct, text); },
        load.token).then(function (seg) {
        load.finish();
        state.seg = seg;
        rebuildCutout();
        state.undoStack = [];
        $("bg-note").textContent = "Done. Download the transparent PNG, or pick a colour / gallery background below. Edge ma kai rahi gayu hoy to Erase brush thi saaf karo.";
        done();
      }).catch(function (err) {
        load.hide();
        done();
        if (err && err.message === "cancelled") return;
        setError("bg-error", err && err.message === "no person found"
          ? "No person was found in this photo. Use a clear photo."
          : "AI background removal could not run on this device.");
      });
    });
    $("bg-refine").addEventListener("input", rebuildCutout);

    /* Manual fix brush: Erase = background tukdo kadho,
       Restore = kapayelo bhag pachho lavo. Undo pan chhe. */
    function setBrushMode(mode) {
      state.brushMode = mode;
      document.querySelectorAll("#bg-brush-modes button").forEach(function (b) {
        b.classList.toggle("active", b.getAttribute("data-brush") === mode);
      });
      after.style.touchAction = mode === "off" ? "" : "none";
      after.style.cursor = mode === "off" ? "" : "crosshair";
    }
    document.querySelectorAll("#bg-brush-modes button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        setBrushMode(btn.getAttribute("data-brush"));
      });
    });
    var undoBtn = $("bg-brush-undo");
    if (undoBtn) undoBtn.addEventListener("click", function () {
      var prev = state.undoStack.pop();
      if (!prev || !state.seg) return;
      state.seg.alpha.set(prev);
      rebuildCutout();
    });
    var painting = false, lastPt = null;
    function brushPoint(ev) {
      var rect = after.getBoundingClientRect();
      return {
        x: (ev.clientX - rect.left) * after.width / rect.width,
        y: (ev.clientY - rect.top) * after.height / rect.height,
        scale: after.width / rect.width
      };
    }
    function paintAt(pt) {
      if (!state.seg) return;
      var sizeEl = $("bg-brush-size");
      var radius = (sizeEl ? parseInt(sizeEl.value, 10) : 24) * pt.scale / 2;
      var value = state.brushMode === "erase" ? 0 : 255;
      var alpha = state.seg.alpha, w = state.seg.w, h = state.seg.h;
      var x0 = Math.max(0, Math.floor(pt.x - radius));
      var x1 = Math.min(w - 1, Math.ceil(pt.x + radius));
      var y0 = Math.max(0, Math.floor(pt.y - radius));
      var y1 = Math.min(h - 1, Math.ceil(pt.y + radius));
      for (var y = y0; y <= y1; y++) {
        for (var x = x0; x <= x1; x++) {
          var dx = x - pt.x, dy = y - pt.y;
          var d = Math.sqrt(dx * dx + dy * dy);
          if (d > radius) continue;
          var soft = Math.min(1, (radius - d) / Math.max(2, radius * 0.35));
          var i = y * w + x;
          alpha[i] = alpha[i] + (value - alpha[i]) * soft;
        }
      }
    }
    after.addEventListener("pointerdown", function (ev) {
      if (state.brushMode === "off" || !state.seg) return;
      ev.preventDefault();
      state.undoStack.push(Float32Array.from(state.seg.alpha));
      if (state.undoStack.length > 12) state.undoStack.shift();
      painting = true;
      lastPt = brushPoint(ev);
      paintAt(lastPt);
      rebuildCutout();
      try { after.setPointerCapture(ev.pointerId); } catch (e) {}
    });
    after.addEventListener("pointermove", function (ev) {
      if (!painting || state.brushMode === "off") return;
      ev.preventDefault();
      var pt = brushPoint(ev);
      var steps = Math.max(1, Math.round(
        Math.hypot(pt.x - lastPt.x, pt.y - lastPt.y) / 6));
      for (var i = 1; i <= steps; i++) {
        paintAt({ x: lastPt.x + (pt.x - lastPt.x) * i / steps,
                  y: lastPt.y + (pt.y - lastPt.y) * i / steps,
                  scale: pt.scale });
      }
      lastPt = pt;
      rebuildCutout();
    });
    ["pointerup", "pointercancel"].forEach(function (name) {
      after.addEventListener(name, function () { painting = false; });
    });



    function setBgMode(mode) {
      state.bgMode = mode;
      document.querySelectorAll("#bg-modes button").forEach(function (b) {
        b.classList.toggle("active", b.getAttribute("data-bg") === mode);
      });
      renderAfter();
    }
    document.querySelectorAll("#bg-modes button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var mode = btn.getAttribute("data-bg");
        if (mode === "image" && !state.bgImg) {
          $("bg-note").textContent = "Choose a background photo from your gallery below.";
          return;
        }
        setBgMode(mode);
      });
    });
    document.querySelectorAll("#bg-swatches button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.bgColor = btn.getAttribute("data-color");
        $("bg-custom").value = state.bgColor;
        setBgMode("color");
      });
    });
    $("bg-custom").addEventListener("input", function () {
      state.bgColor = this.value; setBgMode("color");
    });
    var bgFile = $("bg-bg-file");
    bgFile.addEventListener("change", function () {
      var file = bgFile.files[0]; bgFile.value = "";
      if (!file) return;
      loadImageFile(file).then(function (loaded) {
        state.bgImg = loaded.img; setBgMode("image");
      }).catch(function () { setError("bg-error", "Could not read that background photo."); });
    });
    $("bg-blur").addEventListener("change", function () {
      state.bgBlur = this.checked; renderAfter();
    });

    function needCutout() {
      if (!state.cutout) { setError("bg-error", "Remove the background first."); return true; }
      return false;
    }
    $("bg-download-png").addEventListener("click", function () {
      if (needCutout()) return;
      canvasBlob(after, "image/png").then(function (blob) {
        if (blob) downloadBlob(blob, state.bgMode === "transparent"
          ? "background-removed.png" : "photo-new-background.png");
      });
    });
    $("bg-download-jpg").addEventListener("click", function () {
      if (needCutout()) return;
      var flat = document.createElement("canvas");
      flat.width = after.width; flat.height = after.height;
      var ctx = flat.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, flat.width, flat.height);
      ctx.drawImage(after, 0, 0);
      canvasBlob(flat, "image/jpeg", 0.95).then(function (blob) {
        if (blob) downloadBlob(blob, "photo-new-background.jpg");
      });
    });
    function resultPdf() {
      var landscape = after.width > after.height;
      return sheetCanvasToPdf(after, landscape ? 297 : 210, landscape ? 210 : 297)
        .then(function (bytes) { return new Blob([bytes], { type: "application/pdf" }); });
    }
    $("bg-print").addEventListener("click", function () {
      if (needCutout()) return;
      var done = busy(this, "Preparing print…");
      resultPdf().then(function (blob) {
        printPdfBlob(blob, "background-removed.pdf"); done();
      }).catch(function () { setError("bg-error", "Could not prepare printing."); done(); });
    });
    $("bg-share").addEventListener("click", function () {
      if (needCutout()) return;
      var done = busy(this, "Preparing…");
      canvasBlob(after, "image/png").then(function (blob) {
        return shareBlob(blob, "background-removed.png");
      }).then(function () { done(); })
        .catch(function () { setError("bg-error", "Could not share the photo."); done(); });
    });
  }

  function init() { initPassportStudio(); initPassportSize(); initAadhaar(); initBgRemover(); }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }

  var api = {
    mmToPt: mmToPt, mmToPx: mmToPx, sheetLayout: sheetLayout,
    aadhaarLayout: aadhaarLayout, detectCardBoxes: detectCardBoxes, coverRect: coverRect,
    blurMask: blurMask, applyAlphaMask: applyAlphaMask,
    runSegmentation: runSegmentation, cleanupAlpha: cleanupAlpha,
    personFrame: personFrame, guidedFilterAlpha: guidedFilterAlpha,
    erodeMask: erodeMask, decontaminate: decontaminate,
    PASSPORT_SIZES: PASSPORT_SIZES, SHEET_SIZES: SHEET_SIZES,
    AADHAAR_CARD: AADHAAR_CARD
  };
  global.TPPrint = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
