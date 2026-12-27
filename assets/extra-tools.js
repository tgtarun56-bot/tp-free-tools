/*
 * TP Free Tools — image converters/editors + extra daily tools (v1.1).
 * Everything runs locally in the browser / app WebView. Nothing uploaded.
 */
(function (global) {
  "use strict";
  function $(id) { return document.getElementById(id); }
  function show(id) { var el = $(id); if (el) el.classList.add("show"); }
  function hide(id) { var el = $(id); if (el) el.classList.remove("show"); }
  function setError(id, msg) { var el = $(id); if (el) el.textContent = msg || ""; }
  function fmtBytes(b) {
    if (b < 1024) return b + " B";
    if (b < 1048576) return (b / 1024).toFixed(1) + " KB";
    return (b / 1048576).toFixed(2) + " MB";
  }
  function downloadBlob(blob, filename) {
    if (global.AndroidBridge && global.AndroidBridge.saveBase64) {
      var reader = new FileReader();
      reader.onload = function () {
        global.AndroidBridge.saveBase64(filename, blob.type || "application/octet-stream",
          String(reader.result).split(",")[1]);
      };
      reader.readAsDataURL(blob);
      return;
    }
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function loadImage(file) {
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

  /* ---------- Pure helpers (unit-tested) ---------- */
  var UNITS = {
    length: { base: "m", units: { mm: 0.001, cm: 0.01, m: 1, km: 1000, inch: 0.0254, foot: 0.3048, yard: 0.9144, mile: 1609.344 } },
    weight: { base: "kg", units: { g: 0.001, kg: 1, tonne: 1000, pound: 0.45359237, ounce: 0.028349523125 } },
    area: { base: "sq m", units: { "sq cm": 0.0001, "sq m": 1, "sq km": 1e6, acre: 4046.8564224, hectare: 10000, "sq foot": 0.09290304 } },
    volume: { base: "litre", units: { ml: 0.001, litre: 1, "cubic m": 1000, gallon: 3.785411784 } },
    speed: { base: "km/h", units: { "km/h": 1, "m/s": 3.6, mph: 1.609344 } },
    data: { base: "MB", units: { KB: 1 / 1024, MB: 1, GB: 1024, TB: 1048576 } }
  };
  function convertUnit(category, value, from, to) {
    if (category === "temperature") {
      var c = from === "°C" ? value : from === "°F" ? (value - 32) * 5 / 9 : value - 273.15;
      return to === "°C" ? c : to === "°F" ? c * 9 / 5 + 32 : c + 273.15;
    }
    var table = UNITS[category].units;
    return value * table[from] / table[to];
  }
  function bmi(weightKg, heightCm) {
    var m = heightCm / 100;
    var value = weightKg / (m * m);
    var label = value < 18.5 ? "Underweight" : value < 25 ? "Healthy weight"
      : value < 30 ? "Overweight" : "Obese";
    return { value: value, label: label,
             healthyMin: 18.5 * m * m, healthyMax: 24.9 * m * m };
  }
  function discount(price, percent, extraPercent) {
    var afterFirst = price * (1 - percent / 100);
    var finalPrice = afterFirst * (1 - (extraPercent || 0) / 100);
    return { finalPrice: finalPrice, saved: price - finalPrice,
             totalPercent: price ? (price - finalPrice) / price * 100 : 0 };
  }
  function cleanText(text, opts) {
    var out = String(text);
    if (opts.trimLines) out = out.split("\n").map(function (l) { return l.trim(); }).join("\n");
    if (opts.extraSpaces) out = out.replace(/[ \t]+/g, " ");
    if (opts.blankLines) out = out.replace(/\n{3,}/g, "\n\n");
    if (opts.duplicateLines) {
      var seen = {}, kept = [];
      out.split("\n").forEach(function (line) {
        var key = line.trim().toLowerCase();
        if (key && seen[key]) return;
        seen[key] = true; kept.push(line);
      });
      out = kept.join("\n");
    }
    if (opts.emptyLines) out = out.split("\n").filter(function (l) { return l.trim() !== ""; }).join("\n");
    return out.trim();
  }
  function base64Encode(text) {
    var bytes = new TextEncoder().encode(text);
    var bin = "";
    bytes.forEach(function (b) { bin += String.fromCharCode(b); });
    return btoa(bin);
  }
  function base64Decode(b64) {
    var bin = atob(String(b64).replace(/\s+/g, ""));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function rgbToHex(r, g, b) {
    return "#" + [r, g, b].map(function (v) {
      return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
    }).join("").toUpperCase();
  }

  /* ---------- Home search filter ----------
     v1.4 glitch fixes: synonyms (bg -> background, aadhar -> aadhaar),
     multi-word matching, clear button, results scroll into view,
     state restored on back (pageshow), hero extras hidden while
     searching so results are not buried under the keyboard. */
  function initSearch() {
    var input = $("tool-search"); if (!input) return;
    var clearBtn = $("search-clear");
    var synonyms = {
      bg: "background", aadhar: "aadhaar", adhar: "aadhaar",
      scan: "scanner scan", id: "id card aadhaar passport",
      photo: "photo image passport", pic: "photo image",
      doc: "document pdf scanner", compress: "compress smaller size",
      convert: "converter convert jpg png webp pdf",
      calc: "calculator emi age percentage bmi discount",
      text: "text word case base64 cleaner"
    };
    function apply() {
      var q = input.value.trim().toLowerCase();
      var tokens = q.split(/\s+/).filter(Boolean).map(function (t) {
        return synonyms[t] || t;
      });
      document.body.classList.toggle("searching", !!q);
      var bar = input.closest(".searchbar");
      if (bar) bar.classList.toggle("has-query", !!q);
      var anyVisible = false;
      document.querySelectorAll(".tool-section").forEach(function (section) {
        var sectionVisible = false;
        section.querySelectorAll("a.card").forEach(function (card) {
          if (card.hasAttribute("data-remote-hidden")) {
            card.style.display = "none";
            return;
          }
          var text = card.textContent.toLowerCase();
          var match = tokens.every(function (t) {
            return t.split(" ").some(function (alt) {
              return text.indexOf(alt) !== -1;
            });
          });
          card.style.display = match ? "" : "none";
          if (match) sectionVisible = true;
        });
        section.style.display = sectionVisible ? "" : "none";
        if (sectionVisible) anyVisible = true;
      });
      var none = $("no-results");
      if (none) none.style.display = anyVisible ? "none" : "block";
    }
    var scrolled = false;
    input.addEventListener("input", function () {
      apply();
      if (input.value.trim() && !scrolled) {
        scrolled = true;
        var first = document.querySelector(".tool-section:not([style*='none'])");
        if (first) first.scrollIntoView({ block: "start", behavior: "smooth" });
      }
      if (!input.value.trim()) scrolled = false;
    });
    if (clearBtn) clearBtn.addEventListener("click", function () {
      input.value = "";
      apply();
      input.focus();
    });
    window.addEventListener("pageshow", apply);
    apply();
  }

  /* ---------- Daily reminder toggle (app only, off by default) ---------- */
  function initReminder() {
    var box = $("daily-reminder");
    if (!box) return;
    try {
      if (global.AndroidBridge && global.AndroidBridge.isDailyReminderOn) {
        box.checked = !!global.AndroidBridge.isDailyReminderOn();
      }
    } catch (e) {}
    box.addEventListener("change", function () {
      try {
        if (global.AndroidBridge && global.AndroidBridge.setDailyReminder) {
          global.AndroidBridge.setDailyReminder(box.checked);
        }
      } catch (e) {}
    });
  }

  /* ---------- Image format converter (all conversions, multi-file) ---------- */
  function initImageConverter() {
    var input = $("conv-files"); if (!input) return;
    var files = [];
    input.addEventListener("change", function () {
      files = Array.prototype.slice.call(input.files);
      $("conv-info").textContent = files.length
        ? files.length + " image(s) selected • " + fmtBytes(files.reduce(function (s, f) { return s + f.size; }, 0))
        : "";
      hide("conv-result");
    });
    $("conv-go").addEventListener("click", function () {
      setError("conv-error", "");
      if (!files.length) { setError("conv-error", "Please choose at least one image."); return; }
      var format = $("conv-format").value;
      var ext = format === "image/png" ? "png" : format === "image/webp" ? "webp" : "jpg";
      var quality = parseInt($("conv-quality").value, 10) / 100;
      var out = $("conv-pages");
      out.innerHTML = "";
      var chain = Promise.resolve(), doneCount = 0;
      files.forEach(function (file) {
        chain = chain.then(function () {
          return loadImage(file).then(function (loaded) {
            var canvas = document.createElement("canvas");
            canvas.width = loaded.img.naturalWidth;
            canvas.height = loaded.img.naturalHeight;
            var ctx = canvas.getContext("2d");
            if (format === "image/jpeg") { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height); }
            ctx.drawImage(loaded.img, 0, 0);
            return canvasBlob(canvas, format, quality).then(function (blob) {
              URL.revokeObjectURL(loaded.url);
              if (!blob) throw new Error("unsupported");
              doneCount++;
              var name = file.name.replace(/\.[^.]+$/, "") + "-converted." + ext;
              var div = document.createElement("div");
              div.className = "thumb";
              var img = document.createElement("img");
              img.alt = name; img.src = URL.createObjectURL(blob);
              var label = document.createElement("div");
              label.className = "pageno";
              label.textContent = ext.toUpperCase() + " • " + fmtBytes(blob.size);
              var btn = document.createElement("button");
              btn.type = "button"; btn.className = "btn small"; btn.textContent = "Download";
              btn.addEventListener("click", function () { downloadBlob(blob, name); });
              div.appendChild(img); div.appendChild(label); div.appendChild(btn);
              out.appendChild(div);
            });
          }).catch(function () {
            var div = document.createElement("div");
            div.className = "thumb";
            div.innerHTML = '<div class="pageno">Could not convert<br></div>';
            div.querySelector(".pageno").appendChild(document.createTextNode(file.name));
            out.appendChild(div);
          });
        });
      });
      chain.then(function () {
        $("conv-result-text").innerHTML =
          "<span class='big'>" + doneCount + " image(s) converted to " + ext.toUpperCase() +
          "</span><br>Tap Download under each image to save it.";
        show("conv-result");
      });
    });
  }

  /* ---------- Shared single-image editor base (crop / rotate / filter / passport) ---------- */
  function singleImageTool(prefix, render, onReady) {
    var input = $(prefix + "-file"); if (!input) return null;
    var state = { img: null, url: null, file: null };
    function draw() {
      if (!state.img) return;
      var canvas = render(state);
      var target = $(prefix + "-preview");
      target.width = canvas.width; target.height = canvas.height;
      target.getContext("2d").drawImage(canvas, 0, 0);
      state.canvas = canvas;
    }
    input.addEventListener("change", function () {
      var file = input.files[0]; if (!file) return;
      setError(prefix + "-error", "");
      loadImage(file).then(function (loaded) {
        state.img = loaded.img; state.url = loaded.url; state.file = file;
        $(prefix + "-editor").style.display = "block";
        if (onReady) onReady(state);
        draw();
      }).catch(function () { setError(prefix + "-error", "Could not read that image."); });
    });
    var dl = $(prefix + "-download");
    if (dl) dl.addEventListener("click", function () {
      if (!state.canvas) { setError(prefix + "-error", "Choose an image first."); return; }
      var format = ($(prefix + "-format") || {}).value || "image/jpeg";
      var ext = format === "image/png" ? "png" : format === "image/webp" ? "webp" : "jpg";
      canvasBlob(state.canvas, format, 0.92).then(function (blob) {
        if (blob) downloadBlob(blob, prefix + "-result." + ext);
      });
    });
    return { state: state, draw: draw };
  }

  function initCrop() {
    var tool = singleImageTool("crop", function (state) {
      var img = state.img;
      var l = parseInt($("crop-l").value, 10) / 100, r = parseInt($("crop-r").value, 10) / 100;
      var t = parseInt($("crop-t").value, 10) / 100, b = parseInt($("crop-b").value, 10) / 100;
      var sx = Math.round(img.naturalWidth * l), sy = Math.round(img.naturalHeight * t);
      var sw = Math.max(1, Math.round(img.naturalWidth * (1 - l - r)));
      var sh = Math.max(1, Math.round(img.naturalHeight * (1 - t - b)));
      var canvas = document.createElement("canvas");
      canvas.width = sw; canvas.height = sh;
      canvas.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      $("crop-size").textContent = "Cropped size: " + sw + " × " + sh + " px";
      return canvas;
    });
    if (!tool) return;
    ["l", "r", "t", "b"].forEach(function (side) {
      $("crop-" + side).addEventListener("input", tool.draw);
    });
    document.querySelectorAll("[data-ratio]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var ratio = btn.getAttribute("data-ratio");
        var img = tool.state.img; if (!img) return;
        var target = ratio === "1:1" ? 1 : ratio === "4:3" ? 4 / 3 : ratio === "16:9" ? 16 / 9 : 3 / 4;
        var current = img.naturalWidth / img.naturalHeight;
        var l = 0, r = 0, t = 0, b = 0;
        if (current > target) { var cut = (1 - target / current) / 2; l = r = cut * 100; }
        else { var cut2 = (1 - current / target) / 2; t = b = cut2 * 100; }
        $("crop-l").value = Math.round(l); $("crop-r").value = Math.round(r);
        $("crop-t").value = Math.round(t); $("crop-b").value = Math.round(b);
        tool.draw();
      });
    });
  }

  function initRotateFlip() {
    var angle = 0, flipH = false, flipV = false;
    var tool = singleImageTool("rot", function (state) {
      var img = state.img;
      var swap = angle === 90 || angle === 270;
      var canvas = document.createElement("canvas");
      canvas.width = swap ? img.naturalHeight : img.naturalWidth;
      canvas.height = swap ? img.naturalWidth : img.naturalHeight;
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(angle * Math.PI / 180);
      ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
      return canvas;
    });
    if (!tool) return;
    $("rot-left").addEventListener("click", function () { angle = (angle + 270) % 360; tool.draw(); });
    $("rot-right").addEventListener("click", function () { angle = (angle + 90) % 360; tool.draw(); });
    $("rot-fliph").addEventListener("click", function () { flipH = !flipH; tool.draw(); });
    $("rot-flipv").addEventListener("click", function () { flipV = !flipV; tool.draw(); });
  }

  function initFilter() {
    var mode = "gray";
    var tool = singleImageTool("filter", function (state) {
      var img = state.img;
      var maxDim = 2000;
      var scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      var canvas = document.createElement("canvas");
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      var ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      var brightness = parseInt($("filter-brightness").value, 10) || 0;
      var contrast = parseInt($("filter-contrast").value, 10) || 0;
      if (global.TPPdf && global.TPPdf.enhanceCanvas) {
        global.TPPdf.enhanceCanvas(canvas, mode, brightness, contrast);
      }
      return canvas;
    });
    if (!tool) return;
    document.querySelectorAll("#filter-modes button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        mode = btn.getAttribute("data-mode");
        document.querySelectorAll("#filter-modes button").forEach(function (b) {
          b.classList.toggle("active", b === btn);
        });
        tool.draw();
      });
    });
    $("filter-brightness").addEventListener("input", tool.draw);
    $("filter-contrast").addEventListener("input", tool.draw);
  }

  function initPassport() {
    /* 35x45 mm at 300 dpi = 413x531 px; sheet = 4x6 inch with copies. */
    var tool = singleImageTool("pass", function (state) {
      var img = state.img;
      var zoom = parseInt($("pass-zoom").value, 10) / 100;
      var moveX = parseInt($("pass-x").value, 10) / 100;
      var moveY = parseInt($("pass-y").value, 10) / 100;
      var W = 413, H = 531;
      var canvas = document.createElement("canvas");
      canvas.width = W; canvas.height = H;
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = $("pass-bg").value || "#ffffff";
      ctx.fillRect(0, 0, W, H);
      var scale = Math.max(W / img.naturalWidth, H / img.naturalHeight) * zoom;
      var dw = img.naturalWidth * scale, dh = img.naturalHeight * scale;
      var dx = (W - dw) / 2 + moveX * W;
      var dy = (H - dh) / 2 + moveY * H;
      ctx.drawImage(img, dx, dy, dw, dh);
      return canvas;
    });
    if (!tool) return;
    ["pass-zoom", "pass-x", "pass-y"].forEach(function (id) {
      $(id).addEventListener("input", tool.draw);
    });
    $("pass-bg").addEventListener("change", tool.draw);
    $("pass-sheet").addEventListener("click", function () {
      if (!tool.state.canvas) { setError("pass-error", "Choose a photo first."); return; }
      var sheet = document.createElement("canvas");
      sheet.width = 1200; sheet.height = 1800; // 4x6 inch at 300 dpi
      var ctx = sheet.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, sheet.width, sheet.height);
      var cols = 2, rows = 3, gapX = (1200 - cols * 413) / (cols + 1);
      var gapY = (1800 - rows * 531) / (rows + 1);
      for (var r = 0; r < rows; r++) for (var c = 0; c < cols; c++) {
        ctx.drawImage(tool.state.canvas, gapX + c * (413 + gapX), gapY + r * (531 + gapY));
      }
      canvasBlob(sheet, "image/jpeg", 0.95).then(function (blob) {
        if (blob) downloadBlob(blob, "passport-photo-sheet-4x6.jpg");
      });
    });
  }

  function initColorPicker() {
    var input = $("color-file"); if (!input) return;
    var canvas = $("color-canvas");
    input.addEventListener("change", function () {
      var file = input.files[0]; if (!file) return;
      setError("color-error", "");
      loadImage(file).then(function (loaded) {
        var maxDim = 1200;
        var scale = Math.min(1, maxDim / Math.max(loaded.img.naturalWidth, loaded.img.naturalHeight));
        canvas.width = Math.round(loaded.img.naturalWidth * scale);
        canvas.height = Math.round(loaded.img.naturalHeight * scale);
        canvas.getContext("2d").drawImage(loaded.img, 0, 0, canvas.width, canvas.height);
        canvas.style.display = "block";
        $("color-note").textContent = "Tap anywhere on the image to pick that colour.";
      }).catch(function () { setError("color-error", "Could not read that image."); });
    });
    canvas.addEventListener("click", function (ev) {
      var rect = canvas.getBoundingClientRect();
      var x = Math.floor((ev.clientX - rect.left) * canvas.width / rect.width);
      var y = Math.floor((ev.clientY - rect.top) * canvas.height / rect.height);
      var px = canvas.getContext("2d").getImageData(x, y, 1, 1).data;
      var hex = rgbToHex(px[0], px[1], px[2]);
      $("color-swatch").style.background = hex;
      $("color-values").innerHTML =
        "<strong>" + hex + "</strong><br>RGB(" + px[0] + ", " + px[1] + ", " + px[2] + ")";
      show("color-result");
      $("color-copy").onclick = function () {
        if (navigator.clipboard) navigator.clipboard.writeText(hex);
        this.textContent = "Copied " + hex;
      };
    });
  }

  /* ---------- Calculators & daily tools ---------- */
  function initUnit() {
    var category = $("unit-category"); if (!category) return;
    function fillUnits() {
      var names = category.value === "temperature"
        ? ["°C", "°F", "K"] : Object.keys(UNITS[category.value].units);
      ["unit-from", "unit-to"].forEach(function (id, i) {
        var sel = $(id);
        sel.innerHTML = "";
        names.forEach(function (name) {
          var opt = document.createElement("option");
          opt.value = name; opt.textContent = name;
          sel.appendChild(opt);
        });
        sel.selectedIndex = Math.min(i, names.length - 1);
      });
      update();
    }
    function update() {
      var value = parseFloat($("unit-value").value);
      if (!isFinite(value)) { $("unit-result").textContent = ""; return; }
      var result = convertUnit(category.value, value, $("unit-from").value, $("unit-to").value);
      var shown = Math.abs(result) >= 1000 || (Math.abs(result) < 0.01 && result !== 0)
        ? result.toPrecision(6) : Math.round(result * 10000) / 10000;
      $("unit-result").innerHTML = "<span class='big'>" + shown + " " + $("unit-to").value + "</span><br>" +
        value + " " + $("unit-from").value + " = " + shown + " " + $("unit-to").value;
      show("unit-result-box");
    }
    category.addEventListener("change", fillUnits);
    ["unit-value", "unit-from", "unit-to"].forEach(function (id) {
      $(id).addEventListener("input", update);
      $(id).addEventListener("change", update);
    });
    $("unit-swap").addEventListener("click", function () {
      var from = $("unit-from").value;
      $("unit-from").value = $("unit-to").value;
      $("unit-to").value = from;
      update();
    });
    fillUnits();
  }

  function initBmi() {
    var btn = $("bmi-go"); if (!btn) return;
    function update() {
      var weight = parseFloat($("bmi-weight").value);
      var height = parseFloat($("bmi-height").value);
      if (!(weight > 0) || !(height > 0)) { hide("bmi-result"); return; }
      var r = bmi(weight, height);
      $("bmi-result-text").innerHTML =
        "<span class='big'>" + r.value.toFixed(1) + "</span><br><strong>" + r.label + "</strong>" +
        "<br>Healthy weight range for your height: " +
        r.healthyMin.toFixed(1) + " – " + r.healthyMax.toFixed(1) + " kg";
      show("bmi-result");
    }
    btn.addEventListener("click", update);
    ["bmi-weight", "bmi-height"].forEach(function (id) { $(id).addEventListener("input", update); });
    update();
  }

  function initDiscount() {
    var price = $("disc-price"); if (!price) return;
    function update() {
      var p = parseFloat(price.value);
      var d1 = parseFloat($("disc-percent").value) || 0;
      var d2 = parseFloat($("disc-extra").value) || 0;
      if (!(p >= 0)) { hide("disc-result"); return; }
      var r = discount(p, d1, d2);
      var inr = function (n) { return "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 2 }); };
      $("disc-result-text").innerHTML =
        "<span class='big'>" + inr(r.finalPrice) + "</span><br>You save " + inr(r.saved) +
        " (" + r.totalPercent.toFixed(1) + "% total off)";
      show("disc-result");
    }
    ["disc-price", "disc-percent", "disc-extra"].forEach(function (id) {
      $(id).addEventListener("input", update);
    });
    update();
  }

  function initStopwatch() {
    var display = $("sw-display"); if (!display) return;
    var running = false, startAt = 0, elapsed = 0, timer = null, laps = [];
    function fmt(ms) {
      var m = Math.floor(ms / 60000), s = Math.floor(ms % 60000 / 1000),
          cs = Math.floor(ms % 1000 / 10);
      return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0") +
             "." + String(cs).padStart(2, "0");
    }
    function tick() { display.textContent = fmt(elapsed + (Date.now() - startAt)); }
    $("sw-start").addEventListener("click", function () {
      if (running) {
        elapsed += Date.now() - startAt; running = false;
        clearInterval(timer); this.textContent = "Resume";
      } else {
        startAt = Date.now(); running = true;
        timer = setInterval(tick, 31); this.textContent = "Pause";
      }
    });
    $("sw-lap").addEventListener("click", function () {
      var now = elapsed + (running ? Date.now() - startAt : 0);
      laps.push(now);
      var li = document.createElement("div");
      li.className = "fileitem";
      li.innerHTML = '<span class="fname">Lap ' + laps.length + "</span><strong>" + fmt(now) + "</strong>";
      $("sw-laps").prepend(li);
    });
    $("sw-reset").addEventListener("click", function () {
      running = false; elapsed = 0; laps = [];
      clearInterval(timer);
      display.textContent = "00:00.00";
      $("sw-laps").innerHTML = "";
      $("sw-start").textContent = "Start";
    });
    /* Countdown timer */
    var cdTimer = null, cdEnd = 0;
    $("cd-start").addEventListener("click", function () {
      var mins = parseFloat($("cd-minutes").value) || 0;
      var secs = parseFloat($("cd-seconds").value) || 0;
      var total = (mins * 60 + secs) * 1000;
      if (total <= 0) { setError("cd-error", "Enter minutes or seconds first."); return; }
      setError("cd-error", "");
      cdEnd = Date.now() + total;
      clearInterval(cdTimer);
      $("cd-display").textContent = fmt(total);
      cdTimer = setInterval(function () {
        var left = cdEnd - Date.now();
        if (left <= 0) {
          clearInterval(cdTimer);
          $("cd-display").textContent = "00:00.00";
          $("cd-done").textContent = "Time up!";
          if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
          try {
            var ctx = new (window.AudioContext || window.webkitAudioContext)();
            var osc = ctx.createOscillator(), gain = ctx.createGain();
            osc.connect(gain); gain.connect(ctx.destination);
            osc.frequency.value = 880; gain.gain.value = 0.15;
            osc.start(); osc.stop(ctx.currentTime + 0.7);
          } catch (e) { /* sound is best-effort */ }
        } else {
          $("cd-display").textContent = fmt(left);
        }
      }, 100);
    });
    $("cd-stop").addEventListener("click", function () {
      clearInterval(cdTimer);
      $("cd-display").textContent = "00:00.00";
      $("cd-done").textContent = "";
    });
  }

  function initBase64() {
    var input = $("b64-input"); if (!input) return;
    $("b64-encode").addEventListener("click", function () {
      setError("b64-error", "");
      try { $("b64-output").value = base64Encode(input.value); }
      catch (e) { setError("b64-error", "Could not encode that text."); }
    });
    $("b64-decode").addEventListener("click", function () {
      setError("b64-error", "");
      try { $("b64-output").value = base64Decode(input.value); }
      catch (e) { setError("b64-error", "That does not look like valid Base64."); }
    });
    $("b64-copy").addEventListener("click", function () {
      if (navigator.clipboard) navigator.clipboard.writeText($("b64-output").value);
      this.textContent = "Copied!";
      var btn = this;
      setTimeout(function () { btn.textContent = "Copy result"; }, 1500);
    });
    $("b64-swap").addEventListener("click", function () {
      input.value = $("b64-output").value;
      $("b64-output").value = "";
    });
  }

  function initCleaner() {
    var input = $("clean-input"); if (!input) return;
    function update() {
      var out = cleanText(input.value, {
        extraSpaces: $("clean-spaces").checked,
        trimLines: $("clean-trim").checked,
        blankLines: $("clean-blank").checked,
        duplicateLines: $("clean-dup").checked,
        emptyLines: $("clean-empty").checked
      });
      $("clean-output").value = out;
      $("clean-count").textContent =
        input.value.length + " characters → " + out.length + " characters";
    }
    input.addEventListener("input", update);
    ["clean-spaces", "clean-trim", "clean-blank", "clean-dup", "clean-empty"].forEach(function (id) {
      $(id).addEventListener("change", update);
    });
    $("clean-copy").addEventListener("click", function () {
      if (navigator.clipboard) navigator.clipboard.writeText($("clean-output").value);
      this.textContent = "Copied!";
      var btn = this;
      setTimeout(function () { btn.textContent = "Copy cleaned text"; }, 1500);
    });
  }

  if (typeof document !== "undefined") document.addEventListener("DOMContentLoaded", function () {
    initSearch();
    initReminder();
    initImageConverter();
    initCrop();
    initRotateFlip();
    initFilter();
    initPassport();
    initColorPicker();
    initUnit();
    initBmi();
    initDiscount();
    initStopwatch();
    initBase64();
    initCleaner();
  });

  var api = {
    convertUnit: convertUnit, bmi: bmi, discount: discount,
    cleanText: cleanText, base64Encode: base64Encode,
    base64Decode: base64Decode, rgbToHex: rgbToHex
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.TPExtra = api;
})(typeof window !== "undefined" ? window : globalThis);
