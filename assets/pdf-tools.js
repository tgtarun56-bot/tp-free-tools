/*
 * TP Free Tools — PDF tools + Document Scanner.
 * Uses bundled open-source libraries (offline, no CDN):
 *   pdf-lib (MIT) for creating/merging/splitting/rotating PDFs,
 *   PDF.js by Mozilla (Apache-2.0) for rendering PDF pages to images.
 * Licenses are in assets/vendor/. All files are processed on-device;
 * nothing is uploaded.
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

  /* Same download path as tools.js (Android bridge -> Downloads). */
  function downloadBlob(blob, filename) {
    if (global.AndroidBridge && global.AndroidBridge.saveBase64) {
      var reader = new FileReader();
      reader.onload = function () {
        var base64 = String(reader.result).split(",")[1];
        global.AndroidBridge.saveBase64(filename, blob.type || "application/octet-stream", base64);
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

  function loadImageFromFile(file) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () { resolve({ img: img, url: url }); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("bad image")); };
      img.src = url;
    });
  }

  /* ---------- Colour grading (pure pixel math, unit-tested) ----------
     Modes: original, color (enhance), lighten, dark, gray, bw.
     Sliders: brightness/contrast -60..60, saturation -80..80. */
  function gradePixels(px, opts) {
    opts = opts || {};
    var mode = opts.mode || "color";
    var brightness = opts.brightness || 0;
    var contrast = opts.contrast || 0;
    var saturation = opts.saturation || 0;
    if (mode === "lighten") { brightness += 38; contrast += 12; }
    if (mode === "dark") { brightness -= 30; contrast += 22; }
    if (mode === "color") { contrast += 10; saturation += 18; }
    if (mode === "vivid") { brightness += 10; contrast += 18; saturation += 38; }
    if (mode === "original" && !brightness && !contrast && !saturation) return px;
    var b = brightness * 1.2;
    var c = Math.max(-0.9, Math.min(0.9, contrast / 100));
    var factor = (1 + c) / (1 - c);
    var satF = 1 + saturation / 100;
    var i, r, g, bl, lum;
    if (mode === "bw") {
      var sum = 0, count = 0;
      for (i = 0; i < px.length; i += 16) {
        sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]; count++;
      }
      var threshold = count ? (sum / count) * 0.92 : 160;
      for (i = 0; i < px.length; i += 4) {
        lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        lum = factor * (lum - 128) + 128 + b;
        var v = lum >= threshold ? 255 : 0;
        px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255;
      }
      return px;
    }
    for (i = 0; i < px.length; i += 4) {
      r = factor * (px[i] - 128) + 128 + b;
      g = factor * (px[i + 1] - 128) + 128 + b;
      bl = factor * (px[i + 2] - 128) + 128 + b;
      lum = 0.299 * r + 0.587 * g + 0.114 * bl;
      if (mode === "gray") { r = g = bl = lum; }
      else if (satF !== 1) {
        r = lum + (r - lum) * satF;
        g = lum + (g - lum) * satF;
        bl = lum + (bl - lum) * satF;
      }
      px[i] = r; px[i + 1] = g; px[i + 2] = bl; px[i + 3] = 255;
    }
    return px;
  }

  /* Sharpness > 0: unsharp mask. Sharpness < 0: gentle blur (noise
     reduce). amount -50..100. Pure, works on RGBA arrays. */
  function sharpenPixels(px, w, h, amount) {
    if (!amount || w < 3 || h < 3) return px;
    var src = new Uint8ClampedArray(px);
    var k = amount > 0 ? amount / 100 : -amount / 100;
    var x, y, i, ch;
    for (y = 1; y < h - 1; y++) {
      for (x = 1; x < w - 1; x++) {
        i = (y * w + x) * 4;
        for (ch = 0; ch < 3; ch++) {
          var blur = (src[i - 4 + ch] + src[i + 4 + ch] +
                      src[i - w * 4 + ch] + src[i + w * 4 + ch]) / 4;
          px[i + ch] = amount > 0
            ? src[i + ch] + (src[i + ch] - blur) * k * 1.6
            : src[i + ch] * (1 - k * 0.7) + blur * k * 0.7;
        }
      }
    }
    return px;
  }

  function enhanceCanvas(canvas, mode, brightness, contrast, saturation, sharpness) {
    var opts = (mode && typeof mode === "object") ? mode
      : { mode: mode, brightness: brightness, contrast: contrast,
          saturation: saturation, sharpness: sharpness };
    var ctx = canvas.getContext("2d");
    var data;
    try { data = ctx.getImageData(0, 0, canvas.width, canvas.height); }
    catch (e) { return canvas; }
    gradePixels(data.data, opts);
    if (opts.sharpness) sharpenPixels(data.data, canvas.width, canvas.height, opts.sharpness);
    ctx.putImageData(data, 0, 0);
    return canvas;
  }

  /* ---------- Perspective warp (pure, unit-tested) ----------
     corners: [TL, TR, BR, BL] as {x,y} in source pixels.
     Returns new RGBA array of outW x outH, bilinear sampled. */
  function solveLinear(A, b) {
    var n = b.length, i, j, k;
    var M = A.map(function (row, idx) { return row.concat([b[idx]]); });
    for (i = 0; i < n; i++) {
      var pivot = i;
      for (j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[pivot][i])) pivot = j;
      var tmp = M[i]; M[i] = M[pivot]; M[pivot] = tmp;
      var div = M[i][i] || 1e-9;
      for (j = i; j <= n; j++) M[i][j] /= div;
      for (k = 0; k < n; k++) {
        if (k === i) continue;
        var f = M[k][i];
        for (j = i; j <= n; j++) M[k][j] -= f * M[i][j];
      }
    }
    return M.map(function (row) { return row[n]; });
  }
  function homography(srcPts, dstPts) {
    var A = [], b = [];
    for (var i = 0; i < 4; i++) {
      var x = srcPts[i].x, y = srcPts[i].y, u = dstPts[i].x, v = dstPts[i].y;
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    var h = solveLinear(A, b);
    return function (x, y) {
      var d = h[6] * x + h[7] * y + 1;
      return { x: (h[0] * x + h[1] * y + h[2]) / d,
               y: (h[3] * x + h[4] * y + h[5]) / d };
    };
  }
  function warpPerspectiveData(src, sw, sh, corners, outW, outH) {
    var dst = [{ x: 0, y: 0 }, { x: outW - 1, y: 0 },
               { x: outW - 1, y: outH - 1 }, { x: 0, y: outH - 1 }];
    var map = homography(dst, corners); // output px -> source px
    var out = new Uint8ClampedArray(outW * outH * 4);
    for (var y = 0; y < outH; y++) {
      for (var x = 0; x < outW; x++) {
        var p = map(x, y);
        var sx = Math.min(Math.max(p.x, 0), sw - 1.001);
        var sy = Math.min(Math.max(p.y, 0), sh - 1.001);
        var x0 = Math.floor(sx), y0 = Math.floor(sy);
        var fx = sx - x0, fy = sy - y0;
        var o = (y * outW + x) * 4;
        for (var ch = 0; ch < 4; ch++) {
          var a = src[(y0 * sw + x0) * 4 + ch];
          var b2 = src[(y0 * sw + x0 + 1) * 4 + ch];
          var c2 = src[((y0 + 1) * sw + x0) * 4 + ch];
          var d2 = src[((y0 + 1) * sw + x0 + 1) * 4 + ch];
          out[o + ch] = a * (1 - fx) * (1 - fy) + b2 * fx * (1 - fy) +
                        c2 * (1 - fx) * fy + d2 * fx * fy;
        }
        out[o + 3] = 255;
      }
    }
    return out;
  }
  function quadOutputSize(corners, maxDim) {
    function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
    var w = Math.max(dist(corners[0], corners[1]), dist(corners[3], corners[2]));
    var h = Math.max(dist(corners[0], corners[3]), dist(corners[1], corners[2]));
    var scale = Math.min(1, (maxDim || 2200) / Math.max(w, h));
    return { w: Math.max(50, Math.round(w * scale)), h: Math.max(50, Math.round(h * scale)) };
  }

  /* ---------- AI Select: document corner detection (pure) ----------
     Input: grayscale array (0..255), w, h (small, e.g. <=360 wide).
     v1.4 method: blur, Sobel + non-max suppression, candidate quads
     from threshold-mask and edge connected components (convex hull,
     max-area quad), each side snapped to the gradient ridge with a
     robust line fit, scored by edge support, inside/outside contrast,
     mode aspect ratio, angles and opposite-side similarity. Returns
     {corners:[TL,TR,BR,BL] normalized 0..1, confidence 0..1} or null. */
  function otsuThreshold(gray) {
    var hist = new Array(256).fill(0), i;
    for (i = 0; i < gray.length; i++) hist[gray[i] | 0]++;
    var total = gray.length, sum = 0;
    for (i = 0; i < 256; i++) sum += i * hist[i];
    var sumB = 0, wB = 0, best = 0, threshold = 127;
    for (i = 0; i < 256; i++) {
      wB += hist[i]; if (!wB) continue;
      var wF = total - wB; if (!wF) break;
      sumB += i * hist[i];
      var mB = sumB / wB, mF = (sum - sumB) / wF;
      var between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; threshold = i; }
    }
    return threshold;
  }
  function extremeCorners(points) {
    var tl = null, tr = null, br = null, bl = null;
    points.forEach(function (p) {
      if (!tl || p.x + p.y < tl.x + tl.y) tl = p;
      if (!br || p.x + p.y > br.x + br.y) br = p;
      if (!tr || p.x - p.y > tr.x - tr.y) tr = p;
      if (!bl || p.x - p.y < bl.x - bl.y) bl = p;
    });
    return [tl, tr, br, bl];
  }
  function quadArea(c) {
    var a = 0;
    for (var i = 0; i < 4; i++) {
      var p = c[i], q = c[(i + 1) % 4];
      a += p.x * q.y - q.x * p.y;
    }
    return Math.abs(a) / 2;
  }
  function detectDocumentCorners(grayIn, w, h, mode) {
    if (w < 40 || h < 40 || mode === "photo") return null;
    var N = w * h, i, x, y;
    function boxBlur(src, r) {
      var tmp = new Float32Array(N), out = new Float32Array(N);
      for (y = 0; y < h; y++) {
        var row = y * w, acc = 0;
        for (x = -r; x <= r; x++) acc += src[row + Math.min(w - 1, Math.max(0, x))];
        for (x = 0; x < w; x++) {
          tmp[row + x] = acc / (2 * r + 1);
          acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
        }
      }
      for (x = 0; x < w; x++) {
        var acc2 = 0;
        for (y = -r; y <= r; y++) acc2 += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
        for (y = 0; y < h; y++) {
          out[y * w + x] = acc2 / (2 * r + 1);
          acc2 += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
        }
      }
      return out;
    }
    var gray = boxBlur(boxBlur(grayIn, 2), 2);
    /* Local contrast boost: faint borders (white paper on light
       surface, shadowed page) become clear edges; slow background
       gradients are suppressed. Contrast scoring still uses gray. */
    var bgBlur = boxBlur(gray, 12), enh = new Float32Array(N);
    for (i = 0; i < N; i++) {
      enh[i] = Math.min(255, Math.max(0, gray[i] + 0.7 * (gray[i] - bgBlur[i])));
    }
    var gx = new Float32Array(N), gy = new Float32Array(N), mag = new Float32Array(N);
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
      i = y * w + x;
      gx[i] = -enh[i - w - 1] - 2 * enh[i - 1] - enh[i + w - 1]
              + enh[i - w + 1] + 2 * enh[i + 1] + enh[i + w + 1];
      gy[i] = -enh[i - w - 1] - 2 * enh[i - w] - enh[i - w + 1]
              + enh[i + w - 1] + 2 * enh[i + w] + enh[i + w + 1];
      mag[i] = Math.hypot(gx[i], gy[i]);
    }
    var edge = new Float32Array(N);
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
      i = y * w + x;
      if (mag[i] < 14) continue;
      var ax = Math.abs(gx[i]), ay = Math.abs(gy[i]), n1, n2;
      if (ax > ay * 2.414) { n1 = mag[i - 1]; n2 = mag[i + 1]; }
      else if (ay > ax * 2.414) { n1 = mag[i - w]; n2 = mag[i + w]; }
      else if (gx[i] * gy[i] > 0) { n1 = mag[i - w - 1]; n2 = mag[i + w + 1]; }
      else { n1 = mag[i - w + 1]; n2 = mag[i + w - 1]; }
      if (mag[i] >= n1 && mag[i] >= n2) edge[i] = mag[i];
    }
    function bilinear(arr, px, py) {
      px = Math.min(w - 1.001, Math.max(0, px));
      py = Math.min(h - 1.001, Math.max(0, py));
      var x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
      var i0 = y0 * w + x0;
      return arr[i0] * (1 - fx) * (1 - fy) + arr[i0 + 1] * fx * (1 - fy)
           + arr[i0 + w] * (1 - fx) * fy + arr[i0 + w + 1] * fx * fy;
    }
    function components(mask, minArea) {
      var label = new Int32Array(N).fill(-1), comps = [], stack = [];
      for (var s = 0; s < N; s++) {
        if (!mask[s] || label[s] >= 0) continue;
        var id = comps.length, pts = [], minX = w, maxX = 0, minY = h, maxY = 0;
        stack.length = 0; stack.push(s); label[s] = id;
        while (stack.length) {
          var p = stack.pop(), px = p % w, py = (p / w) | 0;
          pts.push(p);
          if (px < minX) minX = px; if (px > maxX) maxX = px;
          if (py < minY) minY = py; if (py > maxY) maxY = py;
          if (px > 0 && mask[p - 1] && label[p - 1] < 0) { label[p - 1] = id; stack.push(p - 1); }
          if (px < w - 1 && mask[p + 1] && label[p + 1] < 0) { label[p + 1] = id; stack.push(p + 1); }
          if (py > 0 && mask[p - w] && label[p - w] < 0) { label[p - w] = id; stack.push(p - w); }
          if (py < h - 1 && mask[p + w] && label[p + w] < 0) { label[p + w] = id; stack.push(p + w); }
        }
        if (pts.length >= minArea) {
          comps.push({ pts: pts, area: pts.length,
            bboxArea: (maxX - minX + 1) * (maxY - minY + 1) });
        }
      }
      return comps;
    }
    function hullOf(comp) {
      var step = Math.max(1, Math.floor(comp.pts.length / 6000)), pts = [];
      for (var k = 0; k < comp.pts.length; k += step) {
        pts.push({ x: comp.pts[k] % w, y: (comp.pts[k] / w) | 0 });
      }
      pts.sort(function (a, b) { return a.x - b.x || a.y - b.y; });
      var uniq = [];
      pts.forEach(function (p) {
        var l = uniq[uniq.length - 1];
        if (!l || l.x !== p.x || l.y !== p.y) uniq.push(p);
      });
      if (uniq.length < 4) return null;
      function cross(o, a, b) { return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x); }
      var lower = [], upper = [], j;
      for (j = 0; j < uniq.length; j++) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], uniq[j]) <= 0) lower.pop();
        lower.push(uniq[j]);
      }
      for (j = uniq.length - 1; j >= 0; j--) {
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], uniq[j]) <= 0) upper.pop();
        upper.push(uniq[j]);
      }
      lower.pop(); upper.pop();
      var hull = lower.concat(upper);
      return hull.length >= 4 ? hull : null;
    }
    function orderQuad(pts) {
      var cx = 0, cy = 0;
      pts.forEach(function (p) { cx += p.x; cy += p.y; });
      cx /= 4; cy /= 4;
      var sorted = pts.slice().sort(function (a, b) {
        return Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx);
      });
      var start = 0, best = 1e18;
      sorted.forEach(function (p, idx) {
        var v = p.x + p.y; if (v < best) { best = v; start = idx; }
      });
      var out = [];
      for (var k = 0; k < 4; k++) out.push(sorted[(start + k) % 4]);
      var signed = 0;
      for (k = 0; k < 4; k++) {
        var p = out[k], q = out[(k + 1) % 4];
        signed += p.x * q.y - q.x * p.y;
      }
      if (signed < 0) out = [out[0], out[3], out[2], out[1]];
      return out;
    }
    function quadsFromHull(hull) {
      var out = [], pts = hull;
      if (pts.length > 42) {
        var sampled = [], st = pts.length / 42;
        for (var k = 0; k < 42; k++) sampled.push(pts[Math.floor(k * st)]);
        pts = sampled;
      }
      var bestQ = null, bestA = 0, n = pts.length;
      for (var a = 0; a < n; a++) for (var b = a + 1; b < n; b++)
        for (var c = b + 1; c < n; c++) for (var d = c + 1; d < n; d++) {
          var q = orderQuad([pts[a], pts[b], pts[c], pts[d]]);
          var area = quadArea(q);
          if (area > bestA) { bestA = area; bestQ = q; }
        }
      if (bestQ) out.push(bestQ);
      var ext = extremeCorners(hull);
      if (ext.every(function (p) { return p; })) out.push(orderQuad(ext));
      return out;
    }
    var candidates = [];
    function addFromMask(mask, minFrac, topK, rankBy) {
      var comps = components(mask, Math.floor(N * minFrac));
      comps.sort(function (a, b) { return rankBy(b) - rankBy(a); });
      comps.slice(0, topK).forEach(function (comp) {
        if (comp.area > N * 0.985) return;
        var hull = hullOf(comp);
        if (hull) quadsFromHull(hull).forEach(function (q) { candidates.push(q); });
      });
    }
    var tOtsu = otsuThreshold(gray);
    var hist = new Array(256).fill(0);
    for (i = 0; i < N; i++) hist[Math.max(0, Math.min(255, gray[i] | 0))]++;
    var cumN = [], cumS = [], runN = 0, runS = 0;
    for (i = 0; i < 256; i++) { runN += hist[i]; runS += i * hist[i]; cumN.push(runN); cumS.push(runS); }
    var bestVar = -1, t1 = 80, t2 = 170;
    for (var a1 = 10; a1 < 245; a1 += 4) for (var a2 = a1 + 10; a2 < 250; a2 += 4) {
      var w0 = cumN[a1], w1 = cumN[a2] - cumN[a1], w2 = N - cumN[a2];
      if (!w0 || !w1 || !w2) continue;
      var m0 = cumS[a1] / w0, m1 = (cumS[a2] - cumS[a1]) / w1, m2 = (cumS[255] - cumS[a2]) / w2;
      var mt = cumS[255] / N;
      var v = w0 * (m0 - mt) * (m0 - mt) + w1 * (m1 - mt) * (m1 - mt) + w2 * (m2 - mt) * (m2 - mt);
      if (v > bestVar) { bestVar = v; t1 = a1; t2 = a2; }
    }
    [function (v) { return v > tOtsu; },
     function (v) { return v <= tOtsu; },
     function (v) { return v > t2; },
     function (v) { return v <= t1; },
     function (v) { return v > t1 && v <= t2; }].forEach(function (test) {
      var mask = new Uint8Array(N);
      for (i = 0; i < N; i++) mask[i] = test(gray[i]) ? 1 : 0;
      addFromMask(mask, 0.03, 3, function (c) { return c.area; });
    });
    [16, 45].forEach(function (thresh) {
      var mask = new Uint8Array(N);
      for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
        i = y * w + x;
        if (edge[i] > thresh) {
          mask[i] = 1; mask[i - 1] = 1; mask[i + 1] = 1; mask[i - w] = 1; mask[i + w] = 1;
        }
      }
      addFromMask(mask, 0.004, 5, function (c) { return c.bboxArea * Math.sqrt(c.area); });
    });

    /* Hough lines: the 4 document sides are long straight edges even
       when a bright object touches the card and merges every mask.
       Intersecting two pairs of near-parallel lines gives candidates
       the component method cannot. */
    (function houghCandidates() {
      var pts = [];
      for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
        i = y * w + x;
        if (edge[i] > 30) pts.push(i);
      }
      if (pts.length < 200) return;
      var step = Math.max(1, Math.floor(pts.length / 9000));
      var diag = Math.ceil(Math.hypot(w, h)), rhoBins = Math.ceil(2 * diag / 2);
      var acc = new Float32Array(180 * rhoBins);
      var cosT = [], sinT = [];
      for (var th = 0; th < 180; th++) {
        cosT.push(Math.cos(th * Math.PI / 180));
        sinT.push(Math.sin(th * Math.PI / 180));
      }
      for (var pi = 0; pi < pts.length; pi += step) {
        var px = pts[pi] % w, py = (pts[pi] / w) | 0;
        var weight = 1;
        for (th = 0; th < 180; th++) {
          var rho = Math.round((px * cosT[th] + py * sinT[th] + diag) / 2);
          acc[th * rhoBins + rho] += weight;
        }
      }
      var bins = [];
      for (th = 0; th < 180; th++) for (var rb = 0; rb < rhoBins; rb++) {
        var v = acc[th * rhoBins + rb];
        if (v > 0.24 * Math.min(w, h)) bins.push({ th: th, rho: rb * 2 - diag, v: v });
      }
      bins.sort(function (a, b) { return b.v - a.v; });
      var lines = [];
      bins.forEach(function (bin) {
        if (lines.length >= 40) return;
        var suppressed = lines.some(function (l) {
          var dth = Math.abs(l.th - bin.th);
          dth = Math.min(dth, 180 - dth);
          return dth < 5 && Math.abs(l.rho - bin.rho) < 8;
        });
        if (!suppressed) lines.push(bin);
      });
      function intersect(l1, l2) {
        var a1 = cosT[l1.th], b1 = sinT[l1.th], a2 = cosT[l2.th], b2 = sinT[l2.th];
        var den = a1 * b2 - a2 * b1;
        if (Math.abs(den) < 0.25) return null;
        return { x: (l1.rho * b2 - l2.rho * b1) / den,
                 y: (a1 * l2.rho - a2 * l1.rho) / den };
      }
      function parallel(l1, l2) {
        var dth = Math.abs(l1.th - l2.th);
        return Math.min(dth, 180 - dth) < 16;
      }
      var found = [];
      for (var a = 0; a < lines.length; a++)
      for (var b = a + 1; b < lines.length; b++) {
        if (!parallel(lines[a], lines[b])) continue;
        if (Math.abs(lines[a].rho - lines[b].rho) < 0.16 * Math.min(w, h)) continue;
        for (var c = 0; c < lines.length; c++) {
          if (c === a || c === b || parallel(lines[a], lines[c])) continue;
          for (var d = c + 1; d < lines.length; d++) {
            if (d === a || d === b || !parallel(lines[c], lines[d])) continue;
            if (Math.abs(lines[c].rho - lines[d].rho) < 0.16 * Math.min(w, h)) continue;
            var corners = [intersect(lines[a], lines[c]), intersect(lines[a], lines[d]),
                           intersect(lines[b], lines[c]), intersect(lines[b], lines[d])];
            if (corners.some(function (p) { return !p; })) continue;
            if (corners.some(function (p) {
              return p.x < -0.06 * w || p.x > 1.06 * w || p.y < -0.06 * h || p.y > 1.06 * h;
            })) continue;
            if (Math.min(lines[a].v, lines[b].v, lines[c].v, lines[d].v) <
                0.36 * Math.min(w, h)) continue;
            var q = orderQuad(corners);
            var frac = quadArea(q) / N;
            if (frac < 0.05 || frac > 0.99) continue;
            found.push({ q: q, v: lines[a].v + lines[b].v + lines[c].v + lines[d].v });
          }
        }
      }
      found.sort(function (p, q2) { return q2.v - p.v; });
      found.slice(0, 30).forEach(function (f) { candidates.push(f.q); });
    })();
    function fitLine(pts) {
      var cx = 0, cy = 0;
      pts.forEach(function (p) { cx += p.x; cy += p.y; });
      cx /= pts.length; cy /= pts.length;
      var sxx = 0, syy = 0, sxy = 0;
      pts.forEach(function (p) {
        var dx = p.x - cx, dy = p.y - cy;
        sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
      });
      var theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      var dir = { x: Math.cos(theta), y: Math.sin(theta) };
      return { cx: cx, cy: cy, dx: dir.x, dy: dir.y };
    }
    function refineQuad(q) {
      var lines = [];
      for (var s = 0; s < 4; s++) {
        var A = q[s], B = q[(s + 1) % 4];
        var len = Math.hypot(B.x - A.x, B.y - A.y);
        if (len < 20) return q;
        var nx = -(B.y - A.y) / len, ny = (B.x - A.x) / len;
        var pts = [], steps = 44;
        for (var tIdx = 0; tIdx <= steps; tIdx++) {
          var t = 0.07 + 0.86 * tIdx / steps;
          var px = A.x + (B.x - A.x) * t, py = A.y + (B.y - A.y) * t;
          var bestD = null, bestScore = 14;
          for (var d = -8; d <= 8; d++) {
            var qx = px + nx * d, qy = py + ny * d;
            var m = bilinear(mag, qx, qy);
            if (m < bestScore) continue;
            var align = Math.abs(bilinear(gx, qx, qy) * nx + bilinear(gy, qx, qy) * ny) / (m + 1e-6);
            var score = m * align * align;
            if (score > bestScore) { bestScore = score; bestD = d; }
          }
          if (bestD !== null) pts.push({ x: px + nx * bestD, y: py + ny * bestD });
        }
        if (pts.length < steps * 0.35) { lines.push(null); continue; }
        var line = fitLine(pts);
        var kept = pts.filter(function (p) {
          return Math.abs(-(p.x - line.cx) * line.dy + (p.y - line.cy) * line.dx) < 2.5;
        });
        if (kept.length >= 8) line = fitLine(kept);
        lines.push(line);
      }
      var out = q.map(function (corner, idx) {
        var l1 = lines[(idx + 3) % 4], l2 = lines[idx];
        if (!l1 || !l2) return corner;
        var den = l1.dx * l2.dy - l1.dy * l2.dx;
        if (Math.abs(den) < 0.12) return corner;
        var t = ((l2.cx - l1.cx) * l2.dy - (l2.cy - l1.cy) * l2.dx) / den;
        var p = { x: l1.cx + l1.dx * t, y: l1.cy + l1.dy * t };
        if (Math.hypot(p.x - corner.x, p.y - corner.y) > 0.14 * Math.hypot(w, h)) return corner;
        p.x = Math.min(w - 1, Math.max(0, p.x));
        p.y = Math.min(h - 1, Math.max(0, p.y));
        return p;
      });
      return orderQuad(out);
    }
    var aspectTarget = { document: 1.414, idcard: 1.586, book: 1.35, signature: 2.1 }[mode] || 1.414;
    function scoreQuad(q) {
      var areaFrac = quadArea(q) / N;
      if (areaFrac < 0.05 || areaFrac > 0.99) return null;
      var sides = [], s;
      for (s = 0; s < 4; s++) {
        sides.push(Math.hypot(q[(s + 1) % 4].x - q[s].x, q[(s + 1) % 4].y - q[s].y));
      }
      if (Math.min.apply(null, sides) < 0.08 * Math.min(w, h)) return null;
      var angleScore = 0, sign = 0;
      for (s = 0; s < 4; s++) {
        var prev = q[(s + 3) % 4], cur = q[s], next = q[(s + 1) % 4];
        var v1 = { x: prev.x - cur.x, y: prev.y - cur.y };
        var v2 = { x: next.x - cur.x, y: next.y - cur.y };
        var cr = v1.x * v2.y - v1.y * v2.x;
        if (sign && Math.sign(cr) !== sign) return null;
        sign = Math.sign(cr);
        var cos = (v1.x * v2.x + v1.y * v2.y) /
          (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y) + 1e-6);
        var ang = Math.acos(Math.min(1, Math.max(-1, cos))) * 180 / Math.PI;
        angleScore += Math.max(0, 1 - Math.abs(ang - 90) / 55);
      }
      angleScore /= 4;
      var support = 0, samples = 0, diffs = [], sideSupport = [], marginMag = 0;
      var cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
      var cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
      for (s = 0; s < 4; s++) {
        var A = q[s], B = q[(s + 1) % 4], len = sides[s];
        var nx = -(B.y - A.y) / len, ny = (B.x - A.x) / len;
        var midX = (A.x + B.x) / 2, midY = (A.y + B.y) / 2;
        if ((cx - midX) * nx + (cy - midY) * ny < 0) { nx = -nx; ny = -ny; }
        var sideSum = 0;
        for (var tIdx = 0; tIdx <= 36; tIdx++) {
          var t = 0.06 + 0.88 * tIdx / 36;
          var px = A.x + (B.x - A.x) * t, py = A.y + (B.y - A.y) * t;
          var best = 0;
          for (var d = -3; d <= 3; d++) {
            var m = bilinear(mag, px - nx * d, py - ny * d);
            var align = Math.abs(bilinear(gx, px - nx * d, py - ny * d) * nx +
                                 bilinear(gy, px - nx * d, py - ny * d) * ny) / (m + 1e-6);
            best = Math.max(best, m * align);
          }
          sideSum += Math.min(1, best / 130);
          var inBand = 0, outBand = 0;
          [4, 8, 12, 16].forEach(function (off) {
            inBand += bilinear(gray, px + nx * off, py + ny * off);
            outBand += bilinear(gray, px - nx * off, py - ny * off);
          });
          diffs.push((inBand - outBand) / 4);
          marginMag += bilinear(mag, px + nx * 10, py + ny * 10);
          samples++;
        }
        sideSupport.push(sideSum / 37);
        support += sideSum;
      }
      support /= samples;
      var weakest = Math.min.apply(null, sideSupport);
      support = 0.65 * support + 0.35 * weakest;
      var meanDiff = diffs.reduce(function (a2, b2) { return a2 + b2; }, 0) / samples;
      var signHits = 0;
      diffs.forEach(function (d2) {
        if (Math.sign(d2) === Math.sign(meanDiff) && Math.abs(d2) > 6) signHits++;
      });
      var marginScore = 1 - Math.min(1, (marginMag / samples) / 110);
      var contrast = Math.min(1, Math.abs(meanDiff) / 55) * Math.pow(signHits / samples, 1.6);
      var ratio = Math.max((sides[0] + sides[2]) / 2, (sides[1] + sides[3]) / 2) /
                  Math.min((sides[0] + sides[2]) / 2, (sides[1] + sides[3]) / 2);
      var aspectScore = Math.exp(-Math.pow(Math.log(ratio / aspectTarget), 2) / (2 * 0.22 * 0.22));
      var oppScore = 1 - Math.min(1,
        (Math.abs(sides[0] - sides[2]) / Math.max(sides[0], sides[2]) +
         Math.abs(sides[1] - sides[3]) / Math.max(sides[1], sides[3])) / 2);
      var areaScore = areaFrac > 0.96
        ? Math.max(0, 1 - (areaFrac - 0.96) / 0.04)
        : Math.sqrt(Math.min(1, areaFrac / 0.55));
      var borderTouch = q.filter(function (p) {
        return p.x < 3 || p.y < 3 || p.x > w - 4 || p.y > h - 4;
      }).length;
      var total = 0.25 * support + 0.22 * contrast + 0.15 * aspectScore + 0.13 * marginScore +
                  0.10 * angleScore + 0.08 * areaScore + 0.09 * oppScore -
                  0.07 * borderTouch;
      return { total: total, support: support, contrast: contrast, areaFrac: areaFrac, aspect: aspectScore };
    }
    var seen = [], uniq = [];
    candidates.forEach(function (q) {
      var key = q.map(function (p) {
        return Math.round(p.x / 9) + "," + Math.round(p.y / 9);
      }).join("|");
      if (seen.indexOf(key) < 0) { seen.push(key); uniq.push(q); }
    });
    var best = null, scored = [];
    uniq.slice(0, 90).forEach(function (q) {
      [q, refineQuad(q)].forEach(function (cand) {
        var sc = scoreQuad(cand);
        if (sc) {
          scored.push({ corners: cand, score: sc });
          if (!best || sc.total > best.score.total) {
            best = { corners: cand, score: sc };
          }
        }
      });
    });
    /* Nested suppression: a text-block quad inside the real page can
       score slightly higher; if a much larger quad contains it with a
       near-equal score, the larger one is the document. */
    if (best) {
      var containing = scored.filter(function (entry) {
        if (entry === best) return false;
        if (entry.score.areaFrac < best.score.areaFrac * 1.3) return false;
        if (entry.score.total < best.score.total - 0.10) return false;
        if (entry.score.areaFrac > 0.92 || entry.score.aspect < 0.45) return false;
        if (entry.score.support < best.score.support - 0.10) return false;
        return best.corners.every(function (p) {
          var sign2 = 0;
          for (var e2 = 0; e2 < 4; e2++) {
            var A2 = entry.corners[e2], B2 = entry.corners[(e2 + 1) % 4];
            var cr2 = (B2.x - A2.x) * (p.y - A2.y) - (B2.y - A2.y) * (p.x - A2.x);
            if (Math.abs(cr2) < 1e-6) continue;
            if (sign2 && Math.sign(cr2) !== sign2) return false;
            sign2 = Math.sign(cr2);
          }
          return true;
        });
      }).sort(function (a, b) { return b.score.areaFrac - a.score.areaFrac; });
      if (containing.length) best = containing[0];
    }
    if (!best || best.score.support < 0.38 || best.score.total < 0.52) return null;
    return {
      corners: best.corners.map(function (c) { return { x: c.x / w, y: c.y / h }; }),
      confidence: Math.min(1, best.score.total)
    };
  }
  /* Draw an image to a canvas with optional rotation, crop fractions,
     4-corner perspective correction and colour grading. */
  function renderPageCanvas(img, opts) {
    opts = opts || {};
    var maxDim = opts.maxDim || 2200;
    var grade = { mode: opts.mode || "color", brightness: opts.brightness || 0,
                  contrast: opts.contrast || 0, saturation: opts.saturation || 0,
                  sharpness: opts.sharpness || 0 };
    var canvas;
    if (opts.corners && opts.useCorners) {
      var srcScale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      var sw = Math.round(img.naturalWidth * srcScale);
      var sh = Math.round(img.naturalHeight * srcScale);
      var src = document.createElement("canvas");
      src.width = sw; src.height = sh;
      var sctx = src.getContext("2d");
      sctx.fillStyle = "#ffffff"; sctx.fillRect(0, 0, sw, sh);
      sctx.drawImage(img, 0, 0, sw, sh);
      var cornersPx = opts.corners.map(function (c) {
        return { x: c.x * sw, y: c.y * sh };
      });
      var outSize = quadOutputSize(cornersPx, maxDim);
      var srcData = sctx.getImageData(0, 0, sw, sh);
      var warped = warpPerspectiveData(srcData.data, sw, sh, cornersPx, outSize.w, outSize.h);
      canvas = document.createElement("canvas");
      canvas.width = outSize.w; canvas.height = outSize.h;
      var wctx = canvas.getContext("2d");
      var outData = wctx.createImageData(outSize.w, outSize.h);
      outData.data.set(warped);
      wctx.putImageData(outData, 0, 0);
    } else {
      var crop = opts.crop || { l: 0, r: 0, t: 0, b: 0 };
      var sx = Math.round(img.naturalWidth * crop.l);
      var sy = Math.round(img.naturalHeight * crop.t);
      var cw = Math.max(1, Math.round(img.naturalWidth * (1 - crop.l - crop.r)));
      var ch = Math.max(1, Math.round(img.naturalHeight * (1 - crop.t - crop.b)));
      var scale = Math.min(1, maxDim / Math.max(cw, ch));
      canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(cw * scale));
      canvas.height = Math.max(1, Math.round(ch * scale));
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, sx, sy, cw, ch, 0, 0, canvas.width, canvas.height);
    }
    var rot = ((opts.rotate || 0) % 360 + 360) % 360;
    if (rot) {
      var rotated = document.createElement("canvas");
      if (rot === 90 || rot === 270) { rotated.width = canvas.height; rotated.height = canvas.width; }
      else { rotated.width = canvas.width; rotated.height = canvas.height; }
      var rctx = rotated.getContext("2d");
      rctx.fillStyle = "#ffffff"; rctx.fillRect(0, 0, rotated.width, rotated.height);
      rctx.translate(rotated.width / 2, rotated.height / 2);
      rctx.rotate(rot * Math.PI / 180);
      rctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
      canvas = rotated;
    }
    enhanceCanvas(canvas, grade);
    return canvas;
  }

  function canvasToJpegBytes(canvas, quality) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (!blob) { reject(new Error("encode failed")); return; }
        blob.arrayBuffer().then(function (buf) { resolve(new Uint8Array(buf)); }, reject);
      }, "image/jpeg", quality);
    });
  }

  /* Build a PDF from rendered page canvases. pageSize: "a4" | "fit" | "letter".
     Returns Uint8Array. */
  function canvasesToPdf(canvases, pageSize, quality, opts) {
    opts = opts || {};
    var PDFLib = global.PDFLib;
    return PDFLib.PDFDocument.create().then(function (doc) {
      var chain = Promise.resolve();
      canvases.forEach(function (canvas) {
        chain = chain.then(function () {
          return canvasToJpegBytes(canvas, quality).then(function (bytes) {
            return doc.embedJpg(bytes);
          }).then(function (jpg) {
            var pw, ph;
            if (pageSize === "fit") {
              var s = 612 / Math.max(canvas.width, canvas.height);
              pw = canvas.width * s; ph = canvas.height * s;
              var page = doc.addPage([pw, ph]);
              page.drawImage(jpg, { x: 0, y: 0, width: pw, height: ph });
            } else {
              pw = pageSize === "letter" ? 612 : pageSize === "a5" ? 420.94 : 595.28;
              ph = pageSize === "letter" ? 792 : pageSize === "a5" ? 595.28 : 841.89;
              // Landscape page if the photo is landscape.
              if (canvas.width > canvas.height) { var t = pw; pw = ph; ph = t; }
              var margin = opts.marginMm != null ? opts.marginMm * 72 / 25.4 : 24;
              var scale = opts.fitMode === "fill"
                ? Math.max((pw - margin * 2) / canvas.width, (ph - margin * 2) / canvas.height)
                : Math.min((pw - margin * 2) / canvas.width, (ph - margin * 2) / canvas.height);
              var w = canvas.width * scale, h = canvas.height * scale;
              var pg = doc.addPage([pw, ph]);
              pg.drawImage(jpg, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
            }
          });
        });
      });
      return chain.then(function () {
        doc.setTitle("TP Free Tools");
        doc.setProducer("TP Free Tools");
        return doc.save();
      });
    });
  }

  /* ---------- Shared multi-photo picker (Photo to PDF + Scanner) ---------- */
  function makePageList(listEl, onChange) {
    var pages = []; // {file, img, url, rotate, mode, brightness, contrast, crop}
    function render(selectedIdx) {
      listEl.innerHTML = "";
      pages.forEach(function (p, idx) {
        var div = document.createElement("div");
        div.className = "thumb" + (idx === selectedIdx ? " selected" : "");
        div.innerHTML =
          '<img alt="' + (p.label || ("Page " + (idx + 1))) + '">' +
          '<div class="pageno">' + (p.label || ("Page " + (idx + 1))) + "</div>" +
          '<div class="tbtns">' +
          '<button type="button" data-act="left" aria-label="Move left">&#8592;</button>' +
          '<button type="button" data-act="right" aria-label="Move right">&#8594;</button>' +
          '<button type="button" data-act="rotate" aria-label="Rotate">Rotate</button>' +
          '<button type="button" data-act="del" aria-label="Delete">Delete</button>' +
          "</div>";
        div.querySelector("img").src = p.url;
        div.addEventListener("click", function (ev) {
          var act = ev.target.getAttribute && ev.target.getAttribute("data-act");
          if (!act) { if (onChange) onChange(idx); return; }
          ev.stopPropagation();
          if (act === "del") { URL.revokeObjectURL(p.url); pages.splice(idx, 1); }
          if (act === "left" && idx > 0) { pages.splice(idx - 1, 0, pages.splice(idx, 1)[0]); idx--; }
          if (act === "right" && idx < pages.length - 1) { pages.splice(idx + 1, 0, pages.splice(idx, 1)[0]); idx++; }
          if (act === "rotate") { p.rotate = ((p.rotate || 0) + 90) % 360; }
          render(idx);
          if (onChange) onChange(Math.min(idx, pages.length - 1));
        });
        listEl.appendChild(div);
      });
    }
    return {
      pages: pages,
      render: render,
      addCanvas: function (canvas, preset) {
        return new Promise(function (resolve) {
          canvas.toBlob(function (blob) {
            var url = URL.createObjectURL(blob);
            var img = new Image();
            img.onload = function () {
              var page = {
                file: null, img: img, url: url, rotate: 0,
                mode: "vivid", brightness: 0, contrast: 0,
                saturation: 0, sharpness: 0,
                crop: { l: 0, r: 0, t: 0, b: 0 },
                corners: null, useCorners: false, aiTried: false
              };
              if (preset) Object.assign(page, preset);
              pages.push(page);
              render(pages.length - 1);
              if (onChange) onChange(pages.length - 1);
              resolve(page);
            };
            img.src = url;
          }, "image/jpeg", 0.92);
        });
      },
      replaceCanvas: function (idx, canvas, preset) {
        var self = this;
        return new Promise(function (resolve) {
          canvas.toBlob(function (blob) {
            var url = URL.createObjectURL(blob);
            var img = new Image();
            img.onload = function () {
              var old = pages[idx];
              var page = {
                file: null, img: img, url: url, rotate: 0,
                mode: "vivid", brightness: 0, contrast: 0,
                saturation: 0, sharpness: 0,
                crop: { l: 0, r: 0, t: 0, b: 0 },
                corners: null, useCorners: false, aiTried: false,
                label: old ? old.label : undefined
              };
              if (preset) Object.assign(page, preset);
              if (old) URL.revokeObjectURL(old.url);
              pages[idx] = page;
              render(idx);
              if (onChange) onChange(idx);
              resolve(page);
            };
            img.src = url;
          }, "image/jpeg", 0.92);
        });
      },
      replaceFile: function (idx, file, preset) {
        return loadImageFromFile(file).then(function (loaded) {
          var old = pages[idx];
          var page = {
            file: file, img: loaded.img, url: loaded.url, rotate: 0,
            mode: "vivid", brightness: 0, contrast: 0,
            saturation: 0, sharpness: 0,
            crop: { l: 0, r: 0, t: 0, b: 0 },
            corners: null, useCorners: false, aiTried: false,
            label: old ? old.label : undefined
          };
          if (preset) Object.assign(page, preset);
          if (old) URL.revokeObjectURL(old.url);
          pages[idx] = page;
          render(idx);
          if (onChange) onChange(idx);
          return page;
        });
      },
      clear: function () {
        pages.forEach(function (pg) { URL.revokeObjectURL(pg.url); });
        pages.length = 0;
        render(-1);
      },
      addFiles: function (files, preset) {
        var chain = Promise.resolve();
        Array.prototype.forEach.call(files, function (file) {
          if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|bmp|gif)$/i.test(file.name)) return;
          chain = chain.then(function () {
            return loadImageFromFile(file).then(function (loaded) {
              var page = {
                file: file, img: loaded.img, url: loaded.url, rotate: 0,
                mode: "vivid", brightness: 0, contrast: 0,
                saturation: 0, sharpness: 0,
                crop: { l: 0, r: 0, t: 0, b: 0 },
                corners: null, useCorners: false, aiTried: false
              };
              if (preset) Object.assign(page, preset);
              pages.push(page);
            }).catch(function () { /* skip unreadable image */ });
          });
        });
        return chain.then(function () { render(pages.length - 1); if (onChange) onChange(pages.length - 1); });
      }
    };
  }

  function busy(btn, label) {
    if (!btn) return function () {};
    var old = btn.textContent;
    btn.disabled = true; btn.textContent = label || "Working…";
    return function () { btn.disabled = false; btn.textContent = old; };
  }

  /* ---------- Photo to PDF (headline) ---------- */
  function initPhotoToPdf() {
    var input = $("p2p-files"); if (!input) return;
    var list = makePageList($("p2p-pages"), null);
    var camera = $("p2p-camera");
    input.addEventListener("change", function () {
      list.addFiles(input.files); input.value = "";
    });
    if (camera) camera.addEventListener("change", function () {
      list.addFiles(camera.files); camera.value = "";
    });
    function makePdf(action, btn) {
      setError("p2p-error", "");
      if (!list.pages.length) { setError("p2p-error", "Please add at least one photo first."); return; }
      var done = busy(btn, "Making PDF…");
      var quality = parseInt($("p2p-quality").value, 10) / 100;
      var canvases = list.pages.map(function (p) {
        return renderPageCanvas(p.img, { rotate: p.rotate });
      });
      canvasesToPdf(canvases, $("p2p-pagesize").value, quality).then(function (bytes) {
        var blob = new Blob([bytes], { type: "application/pdf" });
        if (action === "print" && global.AndroidBridge && global.AndroidBridge.printPdfBase64) {
          var reader = new FileReader();
          reader.onload = function () {
            global.AndroidBridge.printPdfBase64("photo-to-pdf.pdf",
              String(reader.result).split(",")[1]);
          };
          reader.readAsDataURL(blob);
        } else if (action === "print") {
          var url = URL.createObjectURL(blob);
          if (!global.open(url, "_blank")) downloadBlob(blob, "photo-to-pdf.pdf");
          setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
        } else if (action === "share" && global.AndroidBridge && global.AndroidBridge.shareBase64) {
          var reader2 = new FileReader();
          reader2.onload = function () {
            global.AndroidBridge.shareBase64("photo-to-pdf.pdf", "application/pdf",
              String(reader2.result).split(",")[1]);
          };
          reader2.readAsDataURL(blob);
        } else {
          downloadBlob(blob, "photo-to-pdf.pdf");
        }
        $("p2p-result-text").innerHTML =
          "<span class='big'>PDF ready</span><br>" + list.pages.length +
          " page(s) • " + fmtBytes(bytes.length) + " • photo-to-pdf.pdf";
        show("p2p-result"); done();
      }).catch(function () {
        setError("p2p-error", "Something went wrong while making the PDF. Try fewer or smaller photos.");
        done();
      });
    }
    $("p2p-convert").addEventListener("click", function () { makePdf("download", this); });
    var p2pPrint = $("p2p-print");
    if (p2pPrint) p2pPrint.addEventListener("click", function () { makePdf("print", this); });
    var p2pShare = $("p2p-share");
    if (p2pShare) p2pShare.addEventListener("click", function () { makePdf("share", this); });
  }

  /* ---------- Document Scanner (headline) ----------
     AI Select: on-device edge detection places 4 corners automatically.
     Manual Select: user drags the 4 large corner handles (with a
     magnifier zoom view). Both feed perspective correction. */
  function initScanner() {
    var input = $("scan-files"); if (!input) return;
    var selected = -1;
    var selectMode = "ai"; // "ai" | "manual" (AUTO on by default)
    var captureMode = "document";
    var screen = "camera"; // camera | crop | viewer
    var retakeIdx = -1; // page being retaken (replaced, never added)
    function idPages() {
      return list.pages.filter(function (pg) { return pg.scanMode === "idcard"; });
    }
    function isIdSession() {
      return captureMode === "idcard" || idPages().length > 0;
    }
    function clearPages() {
      list.clear();
      selected = -1;
      retakeIdx = -1;
      updatePageCount();
    }
    function syncIdUi() {
      var id = isIdSession();
      var addBtn = $("scan-add-page");
      if (addBtn) addBtn.style.display = id ? "none" : "";
      var newBtn = $("scan-new-id");
      if (newBtn) newBtn.style.display = id && idPages().length >= 2 ? "" : "none";
      document.querySelectorAll('[data-viewer="addpage"]').forEach(function (b) {
        b.style.display = id ? "none" : "";
      });
    }
    function idSideName(idx) { return idx === 0 ? "Front side" : "Back side"; }
    function cameraPrompt() {
      if (retakeIdx >= 0) {
        return isIdSession()
          ? "Retake " + idSideName(retakeIdx) + " of the ID card."
          : "Retake page " + (retakeIdx + 1) + ".";
      }
      if (captureMode === "idcard") {
        return idPages().length === 0
          ? "Front side: fit the ID card in the frame, then tap the circle."
          : "Back side: fit the ID card in the frame, then tap the circle.";
      }
      return null;
    }
    var list = makePageList($("scan-pages"), function (idx) {
      select(idx);
      if (screen === "viewer") showScreen("viewer");
    });
    var camera = $("scan-camera");
    var fileManager = $("scan-file-manager");

    function setNativeScannerMode(on) {
      /* Hide the app top/bottom ad strips while the scanner is open:
         no ad banner on the camera screen. */
      try {
        if (global.AndroidBridge && global.AndroidBridge.setScannerMode) {
          global.AndroidBridge.setScannerMode(!!on);
        }
      } catch (e) {}
    }
    function updatePageCount() {
      var el = $("scan-pagecount");
      if (el) el.textContent = list.pages.length
        ? list.pages.length + (list.pages.length === 1 ? " page" : " pages") : "";
      syncIdUi();
      var launch = $("scan-launch-note");
      if (launch) launch.textContent = list.pages.length
        ? list.pages.length + " page(s) scanned. Tap Scan now to continue."
        : "";
    }
    function showScreen(name) {
      screen = name;
      ["camera", "crop", "viewer"].forEach(function (n) {
        var el = $("scan-screen-" + n);
        if (el) el.hidden = n !== name;
      });
      if (name !== "camera") stopCameraStream();
      if (name === "crop") { drawCorners(); preview(); }
      if (name === "viewer") { preview(); updateViewerTitle(); }
      updatePageCount();
    }
    function openScanner(toViewer) {
      var app = $("scan-app");
      if (app) app.hidden = false;
      document.body.classList.add("scan-open");
      document.documentElement.style.overflow = "hidden";
      setNativeScannerMode(true);
      if (toViewer && list.pages.length) { showScreen("viewer"); return; }
      showScreen("camera");
      startCamera();
    }
    function closeScanner() {
      stopCameraStream();
      var app = $("scan-app");
      if (app) app.hidden = true;
      document.body.classList.remove("scan-open");
      document.documentElement.style.overflow = "";
      setNativeScannerMode(false);
      updatePageCount();
    }
    function updateViewerTitle() {
      var t = $("scan-viewer-title");
      if (!t) return;
      if (idPages().length >= 2 && idPages().length === list.pages.length) {
        t.textContent = "ID Card — Front + Back (1 page)";
      } else {
        t.textContent = docName() +
          (list.pages.length ? " (" + list.pages.length + ")" : "");
      }
      syncIdUi();
    }
    /* Photo picked/captured -> straight to the crop screen with the
       4 dots placed (AUTO) or ready to drag (Manual). */
    function afterPagesAdded(firstNewIdx, count) {
      var endIdx = count ? Math.min(list.pages.length, firstNewIdx + count) : list.pages.length;
      for (var i = firstNewIdx; i < endIdx; i++) {
        list.pages[i].needsCrop = true;
        if (list.pages[i].scanMode === "idcard") {
          list.pages[i].label = idSideName(i);
        }
      }
      list.render(firstNewIdx);
      updatePageCount();
      select(Math.min(firstNewIdx, list.pages.length - 1));
      showScreen("crop");
    }
    function addPickedFiles(files) {
      if (!files || !files.length) return;
      files = Array.prototype.slice.call(files);
      if (retakeIdx >= 0 && list.pages[retakeIdx]) {
        var idx = retakeIdx;
        retakeIdx = -1;
        list.replaceFile(idx, files[0], presetForMode()).then(function () {
          afterPagesAdded(idx, 1);
        });
        return;
      }
      if (captureMode === "idcard") {
        /* Exactly 2 sides: take only the sides still missing. */
        var need = 2 - idPages().length;
        if (need <= 0) {
          showScreen("viewer");
          viewerNote("ID Card front + back are ready. Retake a side or start a New ID Card.");
          return;
        }
        files = files.slice(0, need);
      }
      var firstNew = list.pages.length;
      list.addFiles(files, presetForMode()).then(function () {
        if (list.pages.length > firstNew) afterPagesAdded(firstNew);
      });
    }
    input.addEventListener("change", function () { addPickedFiles(input.files); input.value = ""; });
    if (fileManager) fileManager.addEventListener("change", function () {
      addPickedFiles(fileManager.files); fileManager.value = "";
    });
    if (camera) camera.addEventListener("change", function () { addPickedFiles(camera.files); camera.value = ""; });
    $("scan-gallery-btn").addEventListener("click", function () { input.click(); });
    $("scan-files-btn").addEventListener("click", function () {
      if (fileManager) fileManager.click();
    });
    $("scan-fallback-gallery").addEventListener("click", function () { input.click(); });
    $("scan-fallback-files").addEventListener("click", function () {
      if (fileManager) fileManager.click();
    });
    $("scan-fallback-camera-app").addEventListener("click", function () {
      if (!openNativeCamera() && camera) camera.click();
    });
    $("scan-fallback-retry").addEventListener("click", function () { startCamera(); });
    var reopen = $("scan-reopen");
    if (reopen) reopen.addEventListener("click", function () {
      openScanner(list.pages.length > 0);
    });
    $("scan-cam-back").addEventListener("click", function () {
      if (list.pages.length) showScreen("viewer");
      else closeScanner();
    });
    $("scan-crop-back").addEventListener("click", function () {
      if (list.pages.length > 1) showScreen("viewer");
      else { showScreen("camera"); startCamera(); }
    });
    $("scan-viewer-back").addEventListener("click", closeScanner);
    $("scan-add-page").addEventListener("click", function () {
      if (isIdSession()) {
        viewerNote("ID Card has exactly 2 sides: Front + Back. Retake a side or start a New ID Card.");
        return;
      }
      showScreen("camera"); startCamera();
    });
    var newIdBtn = $("scan-new-id");
    if (newIdBtn) newIdBtn.addEventListener("click", function () {
      clearPages();
      setCaptureMode("idcard");
      showScreen("camera");
      startCamera();
    });
    $("scan-docname-btn").addEventListener("click", function () {
      var row = $("scan-docname-row");
      row.style.display = row.style.display === "none" ? "block" : "none";
      if (row.style.display === "block") $("scan-doc-name").focus();
    });

    function current() { return selected >= 0 ? list.pages[selected] : null; }
    function insetCorners() {
      return [{ x: 0.06, y: 0.06 }, { x: 0.94, y: 0.06 },
              { x: 0.94, y: 0.94 }, { x: 0.06, y: 0.94 }];
    }

    /* --- AI Select --- */
    function runAiSelect(p, announce) {
      var img = p.img;
      /* v1.4: detect at up to 480px on the long side (was fixed 340
         wide) so corners are sharper on real phone photos. */
      var scale = Math.min(1, 480 / Math.max(img.naturalWidth, img.naturalHeight));
      var w = Math.max(40, Math.round(img.naturalWidth * scale));
      var h = Math.max(40, Math.round(img.naturalHeight * scale));
      var canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      var ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, w, h);
      var data;
      try { data = ctx.getImageData(0, 0, w, h).data; }
      catch (e) { return false; }
      var gray = new Float32Array(w * h);
      for (var i = 0, j = 0; i < gray.length; i++, j += 4) {
        gray[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
      }
      var found = detectDocumentCorners(gray, w, h, p.scanMode || captureMode);
      p.aiTried = true;
      if (found) {
        p.corners = found.corners;
        p.useCorners = true;
        if (announce) {
          $("scan-note").textContent = found.confidence < 0.68
            ? "Drag dots to document corners."
            : "AI Select found the document edges. Drag any corner to correct it, or switch to Manual Select.";
        }
        return true;
      }
      if (!p.corners) p.corners = insetCorners();
      if (announce) {
        $("scan-note").textContent = "Drag dots to document corners.";
      }
      return false;
    }

    function setSelectMode(mode, runAi) {
      selectMode = mode;
      var autoBox = $("scan-auto");
      if (autoBox) autoBox.checked = mode === "ai";
      $("scan-ai-select").classList.toggle("active", mode === "ai");
      $("scan-manual-select").classList.toggle("active", mode === "manual");
      var p = current();
      if (mode === "ai" && runAi && p) {
        runAiSelect(p, true);
        drawCorners(); preview();
      } else if (mode === "manual" && p) {
        if (!p.corners) p.corners = insetCorners();
        p.useCorners = true;
        $("scan-note").textContent = "Manual Select: drag the 4 corner handles to the exact page corners.";
        drawCorners(); preview();
      }
    }
    $("scan-ai-select").addEventListener("click", function () { setSelectMode("ai", true); });
    $("scan-manual-select").addEventListener("click", function () { setSelectMode("manual", false); });
    $("scan-reset-corners").addEventListener("click", function () {
      var p = current(); if (!p) return;
      p.corners = insetCorners(); p.useCorners = selectMode === "manual";
      drawCorners(); preview();
    });

    /* --- Corner editor canvas with draggable handles + magnifier --- */
    var cornerCanvas = $("scan-corner-canvas");
    var dragIdx = -1; // 0-3 corners, 4-7 edge midpoints
    var dragLast = null;
    function drawCorners(magnifyAt) {
      var p = current(); if (!p || !cornerCanvas) return;
      var img = p.img;
      var W = 900;
      var H = Math.round(W * img.naturalHeight / img.naturalWidth);
      cornerCanvas.width = W; cornerCanvas.height = H;
      var ctx = cornerCanvas.getContext("2d");
      ctx.drawImage(img, 0, 0, W, H);
      if (!p.corners) p.corners = insetCorners();
      var pts = p.corners.map(function (c) { return { x: c.x * W, y: c.y * H }; });
      ctx.beginPath();
      pts.forEach(function (pt, i) { i ? ctx.lineTo(pt.x, pt.y) : ctx.moveTo(pt.x, pt.y); });
      ctx.closePath();
      ctx.fillStyle = "rgba(255,46,136,0.14)"; ctx.fill();
      ctx.strokeStyle = "#ff2e88"; ctx.lineWidth = 4; ctx.stroke();
      /* Edge midpoint handles */
      pts.forEach(function (pt, i) {
        var q = pts[(i + 1) % 4];
        ctx.beginPath();
        ctx.arc((pt.x + q.x) / 2, (pt.y + q.y) / 2, 17, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(46,155,255,0.95)"; ctx.fill();
        ctx.lineWidth = 4; ctx.strokeStyle = "#ffffff"; ctx.stroke();
      });
      pts.forEach(function (pt) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 26, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255,46,136,0.9)"; ctx.fill();
        ctx.lineWidth = 5; ctx.strokeStyle = "#ffffff"; ctx.stroke();
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff"; ctx.fill();
      });
      if (magnifyAt) {
        /* Magnifier: zoomed view around the dragged corner, top-left. */
        var size = 230, zoom = 3;
        var sx = magnifyAt.x * img.naturalWidth - size / zoom / 2 * (img.naturalWidth / W);
        var sy = magnifyAt.y * img.naturalHeight - size / zoom / 2 * (img.naturalHeight / H);
        ctx.save();
        ctx.beginPath(); ctx.arc(size / 2 + 12, size / 2 + 12, size / 2, 0, Math.PI * 2); ctx.clip();
        ctx.fillStyle = "#000"; ctx.fillRect(0, 0, size + 24, size + 24);
        ctx.drawImage(img, sx, sy,
          size / zoom * (img.naturalWidth / W), size / zoom * (img.naturalHeight / H),
          12, 12, size, size);
        ctx.strokeStyle = "#ff2e88"; ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(size / 2 + 12 - 18, size / 2 + 12); ctx.lineTo(size / 2 + 12 + 18, size / 2 + 12);
        ctx.moveTo(size / 2 + 12, size / 2 + 12 - 18); ctx.lineTo(size / 2 + 12, size / 2 + 12 + 18);
        ctx.stroke();
        ctx.restore();
        ctx.beginPath(); ctx.arc(size / 2 + 12, size / 2 + 12, size / 2, 0, Math.PI * 2);
        ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 4; ctx.stroke();
      }
    }
    function cornerPointer(ev) {
      var rect = cornerCanvas.getBoundingClientRect();
      return {
        x: (ev.clientX - rect.left) / rect.width,
        y: (ev.clientY - rect.top) / rect.height
      };
    }
    if (cornerCanvas) {
      cornerCanvas.addEventListener("pointerdown", function (ev) {
        var p = current(); if (!p) return;
        if (!p.corners) p.corners = insetCorners();
        var pos = cornerPointer(ev);
        var best = -1, bestDist = 0.14;
        p.corners.forEach(function (c, i) {
          var d = Math.hypot(c.x - pos.x, c.y - pos.y);
          if (d < bestDist) { bestDist = d; best = i; }
        });
        p.corners.forEach(function (c, i) {
          var q = p.corners[(i + 1) % 4];
          var mid = { x: (c.x + q.x) / 2, y: (c.y + q.y) / 2 };
          var d = Math.hypot(mid.x - pos.x, mid.y - pos.y);
          if (d < bestDist) { bestDist = d; best = 4 + i; }
        });
        if (best >= 0) {
          dragIdx = best; dragLast = pos;
          cornerCanvas.setPointerCapture(ev.pointerId);
          ev.preventDefault();
        }
      });
      cornerCanvas.addEventListener("pointermove", function (ev) {
        var p = current(); if (!p || dragIdx < 0) return;
        var pos = cornerPointer(ev);
        if (dragIdx < 4) {
          p.corners[dragIdx] = {
            x: Math.min(1, Math.max(0, pos.x)),
            y: Math.min(1, Math.max(0, pos.y))
          };
        } else {
          var edge = dragIdx - 4;
          var dx = pos.x - dragLast.x, dy = pos.y - dragLast.y;
          [edge, (edge + 1) % 4].forEach(function (ci) {
            p.corners[ci] = {
              x: Math.min(1, Math.max(0, p.corners[ci].x + dx)),
              y: Math.min(1, Math.max(0, p.corners[ci].y + dy))
            };
          });
        }
        dragLast = pos;
        p.useCorners = true;
        drawCorners(dragIdx < 4 ? p.corners[dragIdx] : pos);
        ev.preventDefault();
      });
      function endDrag() {
        if (dragIdx >= 0) { dragIdx = -1; drawCorners(); preview(); }
      }
      cornerCanvas.addEventListener("pointerup", endDrag);
      cornerCanvas.addEventListener("pointercancel", endDrag);
    }

    function select(idx) {
      selected = idx;
      var p = current();
      if (!p) return;
      $("scan-page-label").textContent = p.scanMode === "idcard"
        ? idSideName(idx) + " — crop"
        : "Page " + (idx + 1) + "/" + list.pages.length;
      var sigBtn = $("scan-signature-png");
      if (sigBtn) sigBtn.style.display = p.scanMode === "signature" ? "" : "none";
      ["l", "r", "t", "b"].forEach(function (side) {
        $("scan-crop-" + side).value = Math.round(p.crop[side] * 100);
      });
      $("scan-brightness").value = p.brightness;
      $("scan-contrast").value = p.contrast;
      $("scan-saturation").value = p.saturation || 0;
      $("scan-sharpness").value = p.sharpness || 0;
      document.querySelectorAll("#scan-modes button").forEach(function (btn) {
        btn.classList.toggle("active", btn.getAttribute("data-mode") === p.mode);
      });
      syncFilterSelect();
      /* AUTO is on by default: AI Select places the 4 dots itself.
         Manual (AUTO off) leaves the dots for the user to drag. */
      if (!p.aiTried && selectMode === "ai" && $("scan-auto").checked) {
        runAiSelect(p, true);
      } else if (!p.aiTried) {
        p.aiTried = true;
        if (!p.corners) p.corners = insetCorners();
        p.useCorners = p.scanMode !== "photo";
      }
      if (!p.corners) p.corners = insetCorners();
      drawCorners();
      preview();
    }
    function pageOpts(p, maxDim) {
      return {
        rotate: p.rotate, crop: p.crop, mode: p.mode,
        brightness: p.brightness, contrast: p.contrast,
        saturation: p.saturation || 0, sharpness: p.sharpness || 0,
        corners: p.corners, useCorners: p.useCorners, maxDim: maxDim
      };
    }
    function idSheetCanvas() {
      var pair = idPages().slice(0, 2);
      var sheet = document.createElement("canvas");
      sheet.width = 794; sheet.height = 1123; // A4 ratio
      var ctx = sheet.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, sheet.width, sheet.height);
      pair.forEach(function (pg, idx) {
        var c = renderPageCanvas(pg.img, pageOpts(pg, 1400));
        var w = 856 / 2100 * sheet.width * 2.48; // 85.6mm on A4 width
        w = sheet.width * 85.6 / 210;
        var h = sheet.height * 54 / 297;
        var x = (sheet.width - w) / 2;
        var y = sheet.height * (idx === 0 ? 45 : 117) / 297;
        ctx.drawImage(c, x, y, w, h);
        ctx.strokeStyle = "#999999"; ctx.setLineDash([6, 5]);
        ctx.strokeRect(x, y, w, h); ctx.setLineDash([]);
        ctx.fillStyle = "#333333"; ctx.font = "600 22px sans-serif";
        ctx.fillText(idx === 0 ? "Front" : "Back", x, y - 10);
      });
      return sheet;
    }
    function preview() {
      var p = current(); if (!p) return;
      var canvas = renderPageCanvas(p.img, pageOpts(p, 1100));
      var cropTarget = $("scan-preview");
      if (cropTarget) {
        cropTarget.width = canvas.width; cropTarget.height = canvas.height;
        cropTarget.getContext("2d").drawImage(canvas, 0, 0);
      }
      var viewerTarget = $("scan-viewer-preview");
      if (viewerTarget) {
        var show = (idPages().length >= 2 && idPages().length === list.pages.length)
          ? idSheetCanvas() : canvas;
        viewerTarget.width = show.width; viewerTarget.height = show.height;
        viewerTarget.getContext("2d").drawImage(show, 0, 0);
      }
    }
    ["l", "r", "t", "b"].forEach(function (side) {
      $("scan-crop-" + side).addEventListener("input", function () {
        var p = current(); if (!p) return;
        p.crop[side] = Math.min(45, parseInt(this.value, 10) || 0) / 100;
        if (p.crop[side] > 0) p.useCorners = false;
        preview();
      });
    });
    [["scan-brightness", "brightness"], ["scan-contrast", "contrast"],
     ["scan-saturation", "saturation"], ["scan-sharpness", "sharpness"]]
      .forEach(function (pair) {
        $(pair[0]).addEventListener("input", function () {
          var p = current(); if (p) { p[pair[1]] = parseInt(this.value, 10) || 0; preview(); }
        });
      });
    document.querySelectorAll("#scan-modes button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var p = current(); if (!p) return;
        p.mode = btn.getAttribute("data-mode");
        document.querySelectorAll("#scan-modes button").forEach(function (b) {
          b.classList.toggle("active", b === btn);
        });
        preview();
      });
    });
    $("scan-apply-all").addEventListener("click", function () {
      var p = current(); if (!p) return;
      list.pages.forEach(function (page) {
        page.mode = p.mode; page.brightness = p.brightness;
        page.contrast = p.contrast; page.saturation = p.saturation;
        page.sharpness = p.sharpness;
      });
      setError("scan-error", "");
      $("scan-note").textContent = "Colour grading applied to all " + list.pages.length + " page(s).";
    });
    /* --- Camera screen: opens directly, full-screen. Mode tabs
           Photo/ID Card/Document/Book/Signature above the big capture
           circle; Gallery on one side, Files on the other. --- */
    var camStream = null, facing = "environment", torchOn = false;
    var camGeneration = 0, nativeTriedForEntry = false;
    function setCaptureMode(mode) {
      var prev = captureMode;
      captureMode = mode;
      document.querySelectorAll("#scan-capture-modes button").forEach(function (b) {
        b.classList.toggle("active", b.getAttribute("data-capture-mode") === mode);
      });
      $("scan-frame").style.display = mode === "idcard" ? "block" : "none";
      /* v1.4 ID fix: starting a mode never mixes with pages from a
         previous scan. ID Card always starts empty: Front, then Back,
         exactly 2 sides. Re-tapping ID Card after both sides are done
         starts a fresh ID card. Mid-flow taps do not wipe progress. */
      var idDone = idPages().length >= 2;
      if (mode === "idcard" && (prev !== "idcard" || idDone) &&
          !(prev === "idcard" && !idDone)) {
        if (list.pages.length) clearPages();
      } else if (mode !== "idcard" && prev !== mode && list.pages.length &&
                 list.pages.some(function (pg) { return pg.scanMode !== mode; })) {
        clearPages();
      }
      var hints = {
        photo: "Photo mode: plain photo, no document crop.",
        document: "Point the camera at the document, then tap the circle.",
        book: "Book: capture an open spread — it splits into 2 pages.",
        signature: "Signature: capture close on white paper."
      };
      $("scan-camera-note").textContent = cameraPrompt() || hints[mode] || hints.document;
      syncIdUi();
    }
    document.querySelectorAll("#scan-capture-modes button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        setCaptureMode(btn.getAttribute("data-capture-mode"));
      });
    });
    $("scan-auto").addEventListener("change", function () {
      selectMode = this.checked ? "ai" : "manual";
      $("scan-ai-select").classList.toggle("active", this.checked);
      $("scan-manual-select").classList.toggle("active", !this.checked);
    });
    function stopCameraStream() {
      camGeneration++;
      if (camStream) { camStream.getTracks().forEach(function (t) { t.stop(); }); camStream = null; }
      torchOn = false;
    }
    function showCamFallback(msg) {
      var fb = $("scan-cam-fallback");
      if (fb) fb.style.display = "block";
      if (msg) $("scan-cam-fallback-text").textContent = msg;
      $("scan-camera-note").textContent = "Tap Camera app, or pick from Gallery / Files.";
    }
    /* Native camera fallback (Android app): the phone camera app takes
       the photo and it comes back into this same crop flow. This is
       the guarantee that Scan always opens a working camera even if
       WebView getUserMedia fails on a particular phone. */
    function openNativeCamera() {
      try {
        if (global.AndroidBridge && global.AndroidBridge.openNativeCamera) {
          global.AndroidBridge.openNativeCamera();
          return true;
        }
      } catch (e) {}
      return false;
    }
    global.__tpNativeCameraResult = function (url) {
      if (!url) {
        showCamFallback("Camera was closed. Tap Try camera again, Camera app, or pick from Gallery / Files.");
        return;
      }
      fetch(url).then(function (r) { return r.blob(); }).then(function (blob) {
        var file = new File([blob], "camera-photo.jpg", { type: "image/jpeg" });
        addPickedFiles([file]);
      }).catch(function () {
        showCamFallback("The camera photo could not be loaded. Pick it from Gallery instead.");
      });
    };
    function cameraFail(err, generation) {
      if (generation !== camGeneration || screen !== "camera") return false;
      var name = err && err.name ? err.name : "";
      var msg = name === "NotAllowedError" || name === "SecurityError"
        ? "Camera permission is off. Allow Camera permission for this app, or use Camera app / Gallery below."
        : name === "NotFoundError" || name === "OverconstrainedError"
        ? "This camera could not start here. Use Camera app / Gallery below."
        : "Camera could not open. Use Camera app / Gallery below.";
      /* In the Android app, fall back to the native camera once per
         camera-screen entry so scanning always works; if the user
         cancels that, the panel below stays (no loop). */
      if (!nativeTriedForEntry && openNativeCamera()) {
        nativeTriedForEntry = true;
        $("scan-camera-note").textContent = "Opening camera app…";
        return false;
      }
      showCamFallback(msg);
      return false;
    }
    function startCamera() {
      /* v1.8 website: upload only, no camera on computer.
         App (in-app class / bridge) keeps camera-first scanner. */
      if (!document.documentElement.classList.contains("in-app") &&
          !global.AndroidBridge) {
        var fbw = $("scan-cam-fallback");
        if (fbw) fbw.style.display = "block";
        var note = $("scan-camera-note");
        if (note) note.textContent = "Upload a document photo to start.";
        return Promise.resolve(false);
      }
      var fb = $("scan-cam-fallback");
      if (fb) fb.style.display = "none";
      nativeTriedForEntry = false;
      var prompt = cameraPrompt();
      if (prompt) $("scan-camera-note").textContent = prompt;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        return Promise.resolve(cameraFail({ name: "NotFoundError" }, camGeneration));
      }
      stopCameraStream();
      var generation = camGeneration;
      /* Never a black hang: if no stream in 8s, native fallback/panel. */
      setTimeout(function () {
        if (!camStream && screen === "camera" && generation === camGeneration) {
          cameraFail({ name: "TimeoutError" }, generation);
        }
      }, 8000);
      /* Constraint ladder: some Redmi WebViews reject strict facing/
         size constraints that worked from a button tap in v1.2. */
      var attempts = [
        { video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false },
        { video: { facingMode: { ideal: facing } }, audio: false },
        { video: true, audio: false }
      ];
      function tryAttempt(idx) {
        return navigator.mediaDevices.getUserMedia(attempts[idx]).then(function (stream) {
          if (generation !== camGeneration || screen !== "camera") {
            stream.getTracks().forEach(function (t) { t.stop(); });
            return false;
          }
          camStream = stream;
          var fb2 = $("scan-cam-fallback");
          if (fb2) fb2.style.display = "none";
          $("scan-camera-note").textContent = cameraPrompt() ||
            "Point the camera at the document, then tap the circle.";
          var video = $("scan-video");
          video.muted = true;
          video.setAttribute("playsinline", "");
          video.srcObject = stream;
          $("scan-frame").style.display = captureMode === "idcard" ? "block" : "none";
          var track = stream.getVideoTracks()[0];
          var caps = track && track.getCapabilities ? track.getCapabilities() : {};
          $("scan-flash").style.display = caps && caps.torch ? "" : "none";
          /* play() can reject without a user gesture (v1.3 regression:
             camera auto-starts on page load). The stream is live even
             if play() rejects; retry on metadata/tap, never fail. */
          var playTry = video.play();
          if (playTry && playTry.catch) {
            playTry.catch(function () {
              video.addEventListener("loadedmetadata", function once() {
                video.removeEventListener("loadedmetadata", once);
                var p2 = video.play(); if (p2 && p2.catch) p2.catch(function () {});
              });
            });
          }
          return true;
        }).catch(function (err) {
          var name = err && err.name;
          if (idx < attempts.length - 1 &&
              (name === "OverconstrainedError" || name === "NotFoundError" ||
               name === "NotReadableError" || name === "TypeError")) {
            return tryAttempt(idx + 1);
          }
          return cameraFail(err, generation);
        });
      }
      return tryAttempt(0);
    }
    $("scan-switch").addEventListener("click", function () {
      facing = facing === "environment" ? "user" : "environment";
      startCamera();
    });
    $("scan-grid-btn").addEventListener("click", function () {
      var grid = $("scan-grid");
      grid.style.display = grid.style.display === "none" ? "block" : "none";
    });
    $("scan-flash").addEventListener("click", function () {
      if (!camStream) return;
      var track = camStream.getVideoTracks()[0];
      torchOn = !torchOn;
      track.applyConstraints({ advanced: [{ torch: torchOn }] }).catch(function () {
        $("scan-flash").style.display = "none";
      });
    });
    function presetForMode() {
      var auto = $("scan-auto").checked;
      if (captureMode === "photo") return { mode: "original", scanMode: "photo", useCorners: false, aiTried: true };
      if (captureMode === "signature") return { mode: "bw", scanMode: "signature", aiTried: !auto };
      if (captureMode === "idcard") return { mode: "vivid", scanMode: "idcard", aiTried: !auto };
      if (captureMode === "book") return { mode: "vivid", scanMode: "book", aiTried: !auto };
      return { mode: "vivid", scanMode: "document", aiTried: !auto };
    }
    $("scan-capture").addEventListener("click", function () {
      var video = $("scan-video");
      if (!camStream || !video.videoWidth) {
        /* No live preview: native camera app instead of a dead end. */
        if (!openNativeCamera()) {
          showCamFallback("Camera is not ready. Tap Try camera again, or pick a photo instead.");
        }
        return;
      }
      if (captureMode === "idcard" && retakeIdx < 0 && idPages().length >= 2) {
        showScreen("viewer");
        viewerNote("ID Card front + back are ready. Retake a side or start a New ID Card.");
        return;
      }
      var canvas = document.createElement("canvas");
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      canvas.getContext("2d").drawImage(video, 0, 0);
      if (navigator.vibrate) navigator.vibrate(60);
      var firstNew = list.pages.length;
      if (captureMode === "book") {
        /* Split spread into left + right pages. */
        var halves = [0, 1].map(function (side) {
          var half = document.createElement("canvas");
          half.width = Math.floor(canvas.width / 2); half.height = canvas.height;
          half.getContext("2d").drawImage(canvas,
            side * half.width, 0, half.width, canvas.height,
            0, 0, half.width, canvas.height);
          return half;
        });
        list.addCanvas(halves[0], presetForMode()).then(function () {
          return list.addCanvas(halves[1], presetForMode());
        }).then(function () {
          afterPagesAdded(firstNew);
          $("scan-note").textContent = "Book spread split into 2 pages. Check the dots on each page.";
        });
      } else if (retakeIdx >= 0 && list.pages[retakeIdx]) {
        var rIdx = retakeIdx;
        retakeIdx = -1;
        list.replaceCanvas(rIdx, canvas, presetForMode()).then(function () {
          afterPagesAdded(rIdx, 1);
        });
      } else {
        list.addCanvas(canvas, presetForMode()).then(function () {
          afterPagesAdded(firstNew);
          if (captureMode === "idcard") {
            $("scan-note").textContent = idPages().length === 1
              ? "Front side done. Tap CONTINUE, then capture the Back side."
              : "Front + Back ready. Save prints both at card size on one A4 page.";
          }
        });
      }
    });

    /* --- Crop-screen actions: filter dropdown, rotate, crop free,
           doc name, retake, continue, signature PNG --- */
    function syncFilterSelect() {
      var p = current(); if (!p) return;
      $("scan-filter-select").value = p.mode;
    }
    $("scan-filter-select").addEventListener("change", function () {
      var p = current(); if (!p) return;
      p.mode = this.value;
      document.querySelectorAll("#scan-modes button").forEach(function (b) {
        b.classList.toggle("active", b.getAttribute("data-mode") === p.mode);
      });
      preview();
    });
    $("scan-rotate-page").addEventListener("click", function () {
      var p = current(); if (!p) return;
      p.rotate = ((p.rotate || 0) + 90) % 360;
      list.render(selected); preview();
    });
    $("scan-crop-free").addEventListener("click", function () {
      setSelectMode("manual", false);
      $("scan-note").textContent = "Crop free: drag corners and edge points anywhere.";
    });
    $("scan-retake").addEventListener("click", function () {
      var p = current(); if (!p) return;
      /* Retake replaces this side/page in place — it never adds one. */
      retakeIdx = selected;
      showScreen("camera");
      startCamera();
      $("scan-camera-note").textContent = cameraPrompt() || "Capture again.";
    });
    $("scan-continue").addEventListener("click", function () {
      var p = current(); if (!p) return;
      p.needsCrop = false;
      /* Next page still waiting for its crop (e.g. Front+Back picked
         together from Gallery): crop it next. */
      var nextIdx = list.pages.findIndex(function (pg) { return pg.needsCrop; });
      if (nextIdx >= 0) {
        select(nextIdx);
        showScreen("crop");
        return;
      }
      /* ID Card: Front done -> camera for Back; both done -> viewer
         with both sides on one sheet. Exactly 2 sides. */
      if (p.scanMode === "idcard" && idPages().length < 2) {
        showScreen("camera");
        startCamera();
        $("scan-camera-note").textContent =
          "Back side: fit the ID card in the frame, then tap the circle.";
        return;
      }
      showScreen("viewer");
      viewerNote(idPages().length >= 2
        ? "ID Card Front + Back ready on 1 page. Save / Share / Print below."
        : "Page ready. Add Page for more, or Save / Share / Print below.");
    });
    $("scan-signature-png").addEventListener("click", function () {
      var p = current();
      if (!p) { setError("scan-error", "Add a signature photo first."); return; }
      var canvas = renderPageCanvas(p.img, pageOpts(p));
      var ctx = canvas.getContext("2d");
      var data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      var px = data.data;
      for (var i = 0; i < px.length; i += 4) {
        var lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        px[i + 3] = lum > 200 ? 0 : lum < 120 ? 255 : Math.round((200 - lum) / 80 * 255);
        px[i] = px[i + 1] = px[i + 2] = 20;
      }
      ctx.putImageData(data, 0, 0);
      canvas.toBlob(function (blob) {
        if (blob) downloadBlob(blob, docName() + "-signature.png");
      }, "image/png");
    });
    function docName() {
      var name = ($("scan-doc-name").value || "scanned-document")
        .replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-");
      return name || "scanned-document";
    }

    /* --- Document viewer bottom edit toolbar --- */
    function viewerNote(msg) { $("scan-viewer-note").textContent = msg; }
    function loadScriptOnce(src) {
      return new Promise(function (resolve, reject) {
        var s = document.createElement("script");
        s.src = src; s.onload = resolve;
        s.onerror = function () { reject(new Error("load failed")); };
        document.body.appendChild(s);
      });
    }
    var ocrWorkerPromise = null;
    function runOcr() {
      var p = current();
      if (!p) { setError("scan-error", "Scan a page first, then use Image to Text."); return; }
      $("scan-ocr-wrap").style.display = "block";
      var lang = $("scan-ocr-lang").value;
      viewerNote("Reading text on your phone (" + lang + ")… first time loads the OCR engine, please wait.");
      var canvas = renderPageCanvas(p.img, pageOpts(p, 1800));
      var load = global.Tesseract ? Promise.resolve()
        : loadScriptOnce("assets/vendor/ocr/tesseract.min.js");
      load.then(function () {
        return global.Tesseract.createWorker(lang, 1, {
          workerPath: "assets/vendor/ocr/worker.min.js",
          corePath: "assets/vendor/ocr/tesseract-core-simd-lstm.wasm.js",
          langPath: "assets/vendor/ocr",
          cacheMethod: "none",
          gzip: true,
          logger: function (m) {
            if (m.status === "recognizing text") {
              viewerNote("Reading text… " + Math.round(m.progress * 100) + "%");
            }
          }
        });
      }).then(function (worker) {
        return worker.recognize(canvas).then(function (result) {
          return worker.terminate().then(function () { return result; });
        });
      }).then(function (result) {
        var text = (result.data.text || "").trim();
        $("scan-ocr-text").value = text;
        viewerNote(text
          ? "Text ready below. Tap Copy Text to copy it."
          : "No readable text found. Try a sharper, straighter scan or another language.");
      }).catch(function () {
        viewerNote("Image to Text could not run on this device. The scan itself is safe — try again or use a clearer photo.");
      });
    }
    document.querySelectorAll("[data-viewer]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var action = btn.getAttribute("data-viewer");
        var p = current();
        if (action === "back") { closeScanner(); }
        else if (action === "edit") {
          if (!p) { viewerNote("Scan a page first."); return; }
          showScreen("crop");
        }
        else if (action === "editall") {
          $("scan-apply-all").click();
          viewerNote("Colour grading applied to all " + list.pages.length + " page(s).");
          preview();
        }
        else if (action === "openpdf" || action === "openwith") {
          if (!list.pages.length) { viewerNote("Scan a page first."); return; }
          makeScanPdf(action === "openwith" ? "openwith" : "print", btn);
        }
        else if (action === "share") { makeScanPdf("share", btn); }
        else if (action === "save") { openSaveSheet(); }
        else if (action === "retake") { $("scan-retake").click(); }
        else if (action === "print") { makeScanPdf("print", btn); }
        else if (action === "ocr") { runOcr(); }
        else if (action === "copytext") {
          var text = $("scan-ocr-text").value;
          if (!text) { viewerNote("Run Image to Text first."); return; }
          if (navigator.clipboard) navigator.clipboard.writeText(text);
          viewerNote("Text copied.");
        }
        else if (action === "rename") {
          var rwrap = $("scan-rename-wrap");
          rwrap.style.display = rwrap.style.display === "none" ? "block" : "none";
          $("scan-rename-input").value = $("scan-doc-name").value;
          if (rwrap.style.display === "block") $("scan-rename-input").focus();
        }
        else if (action === "rotate") { $("scan-rotate-page").click(); preview(); }
        else if (action === "note") {
          var wrap = $("scan-note-wrap");
          wrap.style.display = wrap.style.display === "none" ? "block" : "none";
          try {
            $("scan-doc-note").value =
              localStorage.getItem("tp-note-" + docName()) || "";
          } catch (e) {}
        }
        else if (action === "favourite") {
          var key = "tp-favourite-" + docName();
          var on = false;
          try {
            on = localStorage.getItem(key) !== "1";
            if (on) localStorage.setItem(key, "1");
            else localStorage.removeItem(key);
          } catch (e) {}
          btn.classList.toggle("active", on);
          viewerNote(on ? "Marked as favourite on this phone." : "Favourite removed.");
        }
        else if (action === "more") {
          var menu = $("scan-more-menu");
          menu.style.display = menu.style.display === "none" ? "flex" : "none";
        }
        else if (action === "addpage") {
          if (isIdSession()) {
            viewerNote("ID Card has exactly 2 sides: Front + Back. Retake a side or start a New ID Card.");
            return;
          }
          showScreen("camera"); startCamera();
        }
        else if (action === "deletepage") {
          if (!p) return;
          list.pages.splice(selected, 1);
          selected = Math.min(selected, list.pages.length - 1);
          list.render(Math.max(0, selected));
          updatePageCount();
          if (selected >= 0) { select(selected); preview(); viewerNote("Page deleted."); }
          else { showScreen("camera"); startCamera(); }
        }
        else if (action === "moveleft" || action === "moveright") {
          if (!p) return;
          var to = action === "moveleft" ? selected - 1 : selected + 1;
          if (to < 0 || to >= list.pages.length) return;
          list.pages.splice(to, 0, list.pages.splice(selected, 1)[0]);
          list.render(to); select(to); preview();
        }
        else if (action === "pdftoolkit") {
          global.location.href = "index.html#pdf-tools";
        }
        else if (action === "watermark") { global.location.href = "watermark-pdf.html"; }
        else if (action === "compress") { global.location.href = "compress-pdf.html"; }
        else if (action === "pageadjust") {
          var panel = $("scan-page-adjust");
          panel.style.display = panel.style.display === "none" ? "block" : "none";
        }
      });
    });
    var noteSave = $("scan-note-save");
    if (noteSave) noteSave.addEventListener("click", function () {
      try { localStorage.setItem("tp-note-" + docName(), $("scan-doc-note").value); } catch (e) {}
      viewerNote("Note saved on this phone.");
    });
    var renameSave = $("scan-rename-save");
    if (renameSave) renameSave.addEventListener("click", function () {
      $("scan-doc-name").value = $("scan-rename-input").value || "scanned-document";
      $("scan-rename-wrap").style.display = "none";
      updateViewerTitle();
      viewerNote("Name saved: " + docName());
    });
    /* Save choice sheet: where should it go? */
    function openSaveSheet() {
      if (!list.pages.length) { viewerNote("Scan a page first."); return; }
      $("scan-save-status").textContent = "";
      $("scan-save-sheet").style.display = "flex";
    }
    function closeSaveSheet() { $("scan-save-sheet").style.display = "none"; }
    $("scan-save-open").addEventListener("click", openSaveSheet);
    $("scan-save-close").addEventListener("click", closeSaveSheet);
    $("scan-save-sheet").addEventListener("click", function (ev) {
      if (ev.target === this) closeSaveSheet();
    });

    function pageCanvases() {
      return list.pages.map(function (p) { return renderPageCanvas(p.img, pageOpts(p)); });
    }
    /* ID Card mode: front+back at true 85.6x54mm on one A4 sheet. */
    function idCardSheetPdf(idPages) {
      var PDFLib = global.PDFLib;
      var mm = 72 / 25.4;
      return PDFLib.PDFDocument.create().then(function (doc) {
        var chain = Promise.resolve();
        for (var start = 0; start < idPages.length; start += 2) {
          (function (pair) {
            chain = chain.then(function () {
              var page = doc.addPage([210 * mm, 297 * mm]);
              var inner = Promise.resolve();
              pair.forEach(function (p, idx) {
                inner = inner.then(function () {
                  var canvas = renderPageCanvas(p.img, pageOpts(p));
                  return canvasToJpegBytes(canvas, 0.92).then(function (bytes) {
                    return doc.embedJpg(bytes);
                  }).then(function (jpg) {
                    var w = 85.6 * mm, h = 54 * mm;
                    var x = (210 * mm - w) / 2;
                    var yTop = idx === 0 ? 45 : 45 + 54 + 18;
                    page.drawImage(jpg, { x: x, y: 297 * mm - (yTop + 54) * mm, width: w, height: h });
                    page.drawRectangle({ x: x, y: 297 * mm - (yTop + 54) * mm,
                      width: w, height: h, borderWidth: 0.7,
                      borderColor: PDFLib.rgb(0.6, 0.6, 0.6),
                      borderDashArray: [4, 3] });
                  });
                });
              });
              return inner;
            });
          })(idPages.slice(start, start + 2));
        }
        return chain.then(function () { return doc.save(); });
      });
    }
    function makeScanPdf(action, btn) {
      setError("scan-error", "");
      if (!list.pages.length) { setError("scan-error", "Add at least one page first — take a photo or pick from gallery."); return; }
      var done = busy(btn, "Making PDF…");
      var idList = idPages().slice(0, 2);
      var pdfPromise = (idList.length >= 2 && idList.length === list.pages.length)
        ? idCardSheetPdf(idList)
        : canvasesToPdf(pageCanvases(), $("scan-pagesize").value, 0.88, {
            marginMm: parseFloat(($("scan-margin") || {}).value || "8"),
            fitMode: ($("scan-fitmode") || {}).value || "fit"
          });
      pdfPromise.then(function (bytes) {
        var blob = new Blob([bytes], { type: "application/pdf" });
        if ((action === "print" || action === "share" || action === "openwith") && global.AndroidBridge) {
          var reader = new FileReader();
          reader.onload = function () {
            var b64 = String(reader.result).split(",")[1];
            if (action === "print" && global.AndroidBridge.printPdfBase64) {
              global.AndroidBridge.printPdfBase64(docName() + ".pdf", b64);
            } else if (action === "share" && global.AndroidBridge.shareBase64) {
              global.AndroidBridge.shareBase64(docName() + ".pdf", "application/pdf", b64);
            } else if (action === "openwith" && global.AndroidBridge.openWithBase64) {
              global.AndroidBridge.openWithBase64(docName() + ".pdf", "application/pdf", b64);
            } else downloadBlob(blob, docName() + ".pdf");
          };
          reader.readAsDataURL(blob);
        } else if (action === "print") {
          var url = URL.createObjectURL(blob);
          if (!global.open(url, "_blank")) downloadBlob(blob, docName() + ".pdf");
          setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
        } else {
          downloadBlob(blob, docName() + ".pdf");
        }
        var where = action === "print" ? "Sent to print: "
          : action === "share" ? "Ready to share: "
          : action === "openwith" ? "Opening: "
          : "Saved PDF to Downloads: ";
        var pdfPageCount = (idList.length >= 2 && idList.length === list.pages.length)
          ? 1 : list.pages.length;
        var msg = where + docName() + ".pdf (" + pdfPageCount +
          " page(s), " + fmtBytes(bytes.length) + ")";
        $("scan-result-text").innerHTML =
          "<span class='big'>Done</span><br>" + msg;
        show("scan-result");
        $("scan-save-status").textContent = msg;
        viewerNote(msg);
        done();
      }).catch(function () {
        setError("scan-error", "Could not make the PDF. Try fewer pages."); done();
      });
    }
    $("scan-save-pdf").addEventListener("click", function () { makeScanPdf("download", this); });
    var scanPrint = $("scan-print");
    if (scanPrint) scanPrint.addEventListener("click", function () { makeScanPdf("print", this); });
    var scanShare = $("scan-share");
    if (scanShare) scanShare.addEventListener("click", function () { makeScanPdf("share", this); });
    $("scan-save-jpg").addEventListener("click", function () {
      setError("scan-error", "");
      if (!list.pages.length) { setError("scan-error", "Add at least one page first."); return; }
      var jpgCanvases = (idPages().length >= 2 && idPages().length === list.pages.length)
        ? [idSheetCanvas()] : pageCanvases();
      jpgCanvases.forEach(function (canvas, i) {
        canvas.toBlob(function (blob) {
          if (blob) downloadBlob(blob, docName() + "-page-" + (i + 1) + ".jpg");
        }, "image/jpeg", 0.9);
      });
      var jpgMsg = "Saved " + jpgCanvases.length + " JPG page(s) to Downloads: " +
        docName() + "-page-1.jpg" + (jpgCanvases.length > 1 ? " …" : "");
      $("scan-result-text").innerHTML =
        "<span class='big'>Done</span><br>" + jpgMsg;
      show("scan-result");
      $("scan-save-status").textContent = jpgMsg;
      viewerNote(jpgMsg);
    });

    /* Tap Scan anywhere in the app -> this page -> camera directly.
       Website/computer: no auto camera screen, upload launch first. */
    if (document.documentElement.classList.contains("in-app") ||
        global.AndroidBridge) {
      openScanner(false);
    }
  }


  /* ---------- Merge PDF ---------- */
  function fileListUI(listEl, files, onChange) {
    listEl.innerHTML = "";
    files.forEach(function (file, idx) {
      var div = document.createElement("div");
      div.className = "fileitem";
      div.innerHTML = '<span class="fname"></span><span class="note"></span>' +
        '<button type="button" data-act="up">&#8593;</button>' +
        '<button type="button" data-act="down">&#8595;</button>' +
        '<button type="button" data-act="del">Remove</button>';
      div.querySelector(".fname").textContent = (idx + 1) + ". " + file.name;
      div.querySelector(".note").textContent = fmtBytes(file.size);
      div.addEventListener("click", function (ev) {
        var act = ev.target.getAttribute && ev.target.getAttribute("data-act");
        if (!act) return;
        if (act === "del") files.splice(idx, 1);
        if (act === "up" && idx > 0) files.splice(idx - 1, 0, files.splice(idx, 1)[0]);
        if (act === "down" && idx < files.length - 1) files.splice(idx + 1, 0, files.splice(idx, 1)[0]);
        fileListUI(listEl, files, onChange);
        if (onChange) onChange();
      });
      listEl.appendChild(div);
    });
  }

  function mergePdfBytes(buffers) {
    var PDFLib = global.PDFLib;
    return PDFLib.PDFDocument.create().then(function (out) {
      var chain = Promise.resolve();
      buffers.forEach(function (buf) {
        chain = chain.then(function () {
          return PDFLib.PDFDocument.load(buf, { ignoreEncryption: true }).then(function (src) {
            return out.copyPages(src, src.getPageIndices());
          }).then(function (pages) {
            pages.forEach(function (page) { out.addPage(page); });
          });
        });
      });
      return chain.then(function () { return out.save(); });
    });
  }

  function initMerge() {
    var input = $("merge-files"); if (!input) return;
    var files = [];
    input.addEventListener("change", function () {
      Array.prototype.forEach.call(input.files, function (f) { files.push(f); });
      input.value = "";
      fileListUI($("merge-list"), files, null);
    });
    $("merge-go").addEventListener("click", function () {
      setError("merge-error", "");
      if (files.length < 2) { setError("merge-error", "Please choose at least 2 PDF files to merge."); return; }
      var done = busy(this, "Merging…");
      Promise.all(files.map(function (f) { return f.arrayBuffer(); }))
        .then(mergePdfBytes)
        .then(function (bytes) {
          downloadBlob(new Blob([bytes], { type: "application/pdf" }), "merged.pdf");
          $("merge-result-text").innerHTML =
            "<span class='big'>Merged PDF ready</span><br>" + files.length +
            " files combined • " + fmtBytes(bytes.length) + " • merged.pdf";
          show("merge-result"); done();
        })
        .catch(function () {
          setError("merge-error", "One of the files could not be read. Password-protected or damaged PDFs cannot be merged.");
          done();
        });
    });
  }

  /* ---------- Split / extract pages ---------- */
  function parsePageRanges(text, total) {
    var pages = [];
    String(text || "").split(",").forEach(function (part) {
      part = part.trim(); if (!part) return;
      var m = part.match(/^(\d+)\s*-\s*(\d+)$/);
      if (m) {
        var a = parseInt(m[1], 10), b = parseInt(m[2], 10);
        if (a > b) { var t = a; a = b; b = t; }
        for (var i = a; i <= b; i++) if (i >= 1 && i <= total) pages.push(i - 1);
      } else if (/^\d+$/.test(part)) {
        var n = parseInt(part, 10);
        if (n >= 1 && n <= total) pages.push(n - 1);
      }
    });
    return pages;
  }

  function initSplit() {
    var input = $("split-file"); if (!input) return;
    var buffer = null, total = 0;
    input.addEventListener("change", function () {
      var file = input.files[0]; if (!file) return;
      setError("split-error", "");
      file.arrayBuffer().then(function (buf) {
        buffer = buf;
        return global.PDFLib.PDFDocument.load(buf.slice(0), { ignoreEncryption: true });
      }).then(function (doc) {
        total = doc.getPageCount();
        $("split-info").textContent = file.name + " • " + total + " page(s) • " + fmtBytes(file.size);
      }).catch(function () {
        buffer = null;
        setError("split-error", "Could not read that PDF. It may be password-protected or damaged.");
      });
    });
    $("split-go").addEventListener("click", function () {
      setError("split-error", "");
      if (!buffer) { setError("split-error", "Please choose a PDF file first."); return; }
      var indices = parsePageRanges($("split-pages").value, total);
      if (!indices.length) {
        setError("split-error", "Enter pages like 1-3, 5 — this PDF has " + total + " page(s).");
        return;
      }
      var done = busy(this, "Extracting…");
      global.PDFLib.PDFDocument.load(buffer.slice(0), { ignoreEncryption: true })
        .then(function (src) {
          return global.PDFLib.PDFDocument.create().then(function (out) {
            return out.copyPages(src, indices).then(function (pages) {
              pages.forEach(function (p) { out.addPage(p); });
              return out.save();
            });
          });
        })
        .then(function (bytes) {
          downloadBlob(new Blob([bytes], { type: "application/pdf" }), "extracted-pages.pdf");
          $("split-result-text").innerHTML =
            "<span class='big'>Done</span><br>" + indices.length +
            " page(s) extracted • " + fmtBytes(bytes.length);
          show("split-result"); done();
        })
        .catch(function () { setError("split-error", "Extraction failed. Try again."); done(); });
    });
  }

  /* ---------- Rotate PDF ---------- */
  function initRotatePdf() {
    var input = $("rotpdf-file"); if (!input) return;
    var buffer = null, total = 0, angle = 90;
    document.querySelectorAll("#rotpdf-angles button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        angle = parseInt(btn.getAttribute("data-angle"), 10);
        document.querySelectorAll("#rotpdf-angles button").forEach(function (b) {
          b.classList.toggle("active", b === btn);
        });
      });
    });
    input.addEventListener("change", function () {
      var file = input.files[0]; if (!file) return;
      setError("rotpdf-error", "");
      file.arrayBuffer().then(function (buf) {
        buffer = buf;
        return global.PDFLib.PDFDocument.load(buf.slice(0), { ignoreEncryption: true });
      }).then(function (doc) {
        total = doc.getPageCount();
        $("rotpdf-info").textContent = file.name + " • " + total + " page(s)";
      }).catch(function () {
        buffer = null;
        setError("rotpdf-error", "Could not read that PDF. It may be password-protected or damaged.");
      });
    });
    $("rotpdf-go").addEventListener("click", function () {
      setError("rotpdf-error", "");
      if (!buffer) { setError("rotpdf-error", "Please choose a PDF file first."); return; }
      var pagesText = $("rotpdf-pages").value.trim();
      var indices = pagesText ? parsePageRanges(pagesText, total)
                              : Array.from({ length: total }, function (_, i) { return i; });
      if (!indices.length) { setError("rotpdf-error", "Enter pages like 1-3, 5 or leave empty for all pages."); return; }
      var done = busy(this, "Rotating…");
      global.PDFLib.PDFDocument.load(buffer.slice(0), { ignoreEncryption: true })
        .then(function (doc) {
          indices.forEach(function (i) {
            var page = doc.getPage(i);
            var current = page.getRotation().angle || 0;
            page.setRotation(global.PDFLib.degrees(((current + angle) % 360 + 360) % 360));
          });
          return doc.save();
        })
        .then(function (bytes) {
          downloadBlob(new Blob([bytes], { type: "application/pdf" }), "rotated.pdf");
          $("rotpdf-result-text").innerHTML =
            "<span class='big'>Rotated</span><br>" + indices.length +
            " page(s) turned " + angle + "° • " + fmtBytes(bytes.length);
          show("rotpdf-result"); done();
        })
        .catch(function () { setError("rotpdf-error", "Rotation failed. Try again."); done(); });
    });
  }

  /* ---------- PDF to Image (PDF.js) ---------- */
  function initPdfToImage() {
    var input = $("p2i-file"); if (!input) return;
    var pdfDoc = null;
    if (global.pdfjsLib) {
      global.pdfjsLib.GlobalWorkerOptions.workerSrc = "assets/vendor/pdf.worker.min.js";
    }
    input.addEventListener("change", function () {
      var file = input.files[0]; if (!file) return;
      setError("p2i-error", ""); hide("p2i-result");
      if (!global.pdfjsLib) { setError("p2i-error", "PDF engine could not load. Please reopen the tool."); return; }
      file.arrayBuffer().then(function (buf) {
        return global.pdfjsLib.getDocument({ data: buf,
        standardFontDataUrl: "assets/vendor/standard_fonts/" }).promise;
      }).then(function (doc) {
        pdfDoc = doc;
        $("p2i-info").textContent = file.name + " • " + doc.numPages + " page(s) • " + fmtBytes(file.size);
      }).catch(function () {
        pdfDoc = null;
        setError("p2i-error", "Could not open that PDF. Password-protected PDFs are not supported.");
      });
    });
    $("p2i-go").addEventListener("click", function () {
      setError("p2i-error", "");
      if (!pdfDoc) { setError("p2i-error", "Please choose a PDF file first."); return; }
      var done = busy(this, "Converting…");
      var format = $("p2i-format").value;
      var scale = parseFloat($("p2i-scale").value) || 2;
      var ext = format === "image/png" ? "png" : "jpg";
      var out = $("p2i-pages");
      out.innerHTML = "";
      var chain = Promise.resolve();
      var total = pdfDoc.numPages;
      for (var n = 1; n <= total; n++) {
        (function (pageNo) {
          chain = chain.then(function () {
            return pdfDoc.getPage(pageNo).then(function (page) {
              var viewport = page.getViewport({ scale: scale });
              var canvas = document.createElement("canvas");
              canvas.width = Math.floor(viewport.width);
              canvas.height = Math.floor(viewport.height);
              var ctx = canvas.getContext("2d");
              ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
              return page.render({ canvasContext: ctx, viewport: viewport }).promise.then(function () {
                return new Promise(function (resolve) {
                  canvas.toBlob(function (blob) {
                    var div = document.createElement("div");
                    div.className = "thumb";
                    var img = document.createElement("img");
                    img.alt = "Page " + pageNo;
                    img.src = URL.createObjectURL(blob);
                    var label = document.createElement("div");
                    label.className = "pageno";
                    label.textContent = "Page " + pageNo + " • " + fmtBytes(blob.size);
                    var btn = document.createElement("button");
                    btn.type = "button"; btn.className = "btn small";
                    btn.textContent = "Download " + ext.toUpperCase();
                    btn.addEventListener("click", function () {
                      downloadBlob(blob, "pdf-page-" + pageNo + "." + ext);
                    });
                    div.appendChild(img); div.appendChild(label); div.appendChild(btn);
                    out.appendChild(div);
                    resolve();
                  }, format, 0.92);
                });
              });
            });
          });
        })(n);
      }
      chain.then(function () {
        $("p2i-result-text").innerHTML =
          "<span class='big'>" + total + " page(s) converted</span><br>Tap Download under any page to save it.";
        show("p2i-result"); done();
      }).catch(function () {
        setError("p2i-error", "Conversion failed part-way. Very large PDFs may run out of phone memory — try lower quality.");
        done();
      });
    });
  }

  /* ---------- Text to PDF ---------- */
  function wrapText(text, font, size, maxWidth) {
    var lines = [];
    String(text).split(/\n/).forEach(function (paragraph) {
      if (!paragraph.trim()) { lines.push(""); return; }
      var words = paragraph.split(/\s+/), line = "";
      words.forEach(function (word) {
        var test = line ? line + " " + word : word;
        if (font.widthOfTextAtSize(test, size) > maxWidth && line) {
          lines.push(line); line = word;
        } else line = test;
      });
      if (line) lines.push(line);
    });
    return lines;
  }

  function initTextToPdf() {
    var textEl = $("t2p-text"); if (!textEl) return;
    $("t2p-go").addEventListener("click", function () {
      setError("t2p-error", "");
      var text = textEl.value.trim();
      if (!text) { setError("t2p-error", "Please type or paste some text first."); return; }
      var done = busy(this, "Making PDF…");
      var PDFLib = global.PDFLib;
      var size = parseInt($("t2p-size").value, 10) || 12;
      PDFLib.PDFDocument.create().then(function (doc) {
        return doc.embedFont(PDFLib.StandardFonts.Helvetica).then(function (font) {
          var title = $("t2p-title").value.trim();
          var margin = 48, pageW = 595.28, pageH = 841.89;
          var lines = wrapText(text, font, size, pageW - margin * 2);
          var page = doc.addPage([pageW, pageH]);
          var y = pageH - margin;
          if (title) {
            page.drawText(title.slice(0, 90), {
              x: margin, y: y, size: size + 7, font: font,
              color: PDFLib.rgb(0.08, 0.08, 0.2)
            });
            y -= (size + 7) * 1.9;
          }
          lines.forEach(function (line) {
            if (y < margin) { page = doc.addPage([pageW, pageH]); y = pageH - margin; }
            if (line) {
              // Standard PDF fonts support Latin text; strip unsupported glyphs.
              var safe = line.replace(/[^\x20-\x7E]/g, "");
              if (safe) page.drawText(safe, { x: margin, y: y, size: size, font: font });
            }
            y -= size * 1.55;
          });
          if (title) doc.setTitle(title);
          return doc.save();
        });
      }).then(function (bytes) {
        downloadBlob(new Blob([bytes], { type: "application/pdf" }), "text-to-pdf.pdf");
        $("t2p-result-text").innerHTML =
          "<span class='big'>PDF ready</span><br>" + fmtBytes(bytes.length) + " • text-to-pdf.pdf";
        show("t2p-result"); done();
      }).catch(function () {
        setError("t2p-error", "Could not make the PDF. Try shorter text."); done();
      });
    });
  }

  /* ---------- Watermark (text or logo, PDF + photo) ---------- */
  function drawWatermarkText(ctx, w, h, opts) {
    var text = opts.text || "TP Free Tools";
    var size = opts.size || 48;
    ctx.save();
    ctx.globalAlpha = opts.opacity == null ? 0.35 : opts.opacity;
    ctx.fillStyle = opts.color || "#888888";
    ctx.font = "800 " + size + "px system-ui, sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    if (opts.position === "bottom") {
      ctx.fillText(text, w / 2, h - size);
    } else if (opts.position === "center") {
      ctx.translate(w / 2, h / 2);
      ctx.rotate((opts.angle || 0) * Math.PI / 180);
      ctx.fillText(text, 0, 0);
    } else { /* diagonal tiled */
      var angle = (opts.angle == null ? -30 : opts.angle) * Math.PI / 180;
      var stepX = Math.max(220, ctx.measureText(text).width + 90);
      var stepY = Math.max(150, size * 4);
      for (var y = -h; y < h * 2; y += stepY) {
        for (var x = -w; x < w * 2; x += stepX) {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(angle);
          ctx.fillText(text, 0, 0);
          ctx.restore();
        }
      }
    }
    ctx.restore();
  }

  function initWatermark() {
    var input = $("wm-file"); if (!input) return;
    $("wm-go").addEventListener("click", function () {
      var file = input.files[0];
      setError("wm-error", "");
      if (!file) { setError("wm-error", "Choose a PDF or photo first."); return; }
      var opts = {
        text: $("wm-text").value.trim() || "TP Free Tools",
        size: parseInt($("wm-size").value, 10) || 48,
        opacity: parseInt($("wm-opacity").value, 10) / 100,
        angle: parseInt($("wm-angle").value, 10) || 0,
        position: $("wm-position").value
      };
      var logoFile = $("wm-image").files[0];
      var done = busy(this, "Adding watermark…");
      var logoPromise = logoFile
        ? loadImageFromFile(logoFile).then(function (l) { return l.img; })
        : Promise.resolve(null);
      logoPromise.then(function (logo) {
        if (/pdf$/i.test(file.type) || /\.pdf$/i.test(file.name)) {
          return file.arrayBuffer().then(function (buf) {
            return global.PDFLib.PDFDocument.load(buf, { ignoreEncryption: true });
          }).then(function (doc) {
            return doc.embedFont(global.PDFLib.StandardFonts.HelveticaBold)
              .then(function (font) {
                var logoEmbed = logo
                  ? canvasToJpegBytes((function () {
                      var c = document.createElement("canvas");
                      c.width = logo.naturalWidth; c.height = logo.naturalHeight;
                      var cx = c.getContext("2d");
                      cx.fillStyle = "#ffffff"; cx.fillRect(0, 0, c.width, c.height);
                      cx.drawImage(logo, 0, 0);
                      return c;
                    })(), 0.9).then(function (bytes) { return doc.embedJpg(bytes); })
                  : Promise.resolve(null);
                return logoEmbed.then(function (logoImg) {
                  doc.getPages().forEach(function (page) {
                    var size = page.getSize();
                    if (logoImg) {
                      var lw = size.width * 0.45;
                      var lh = lw * logoImg.height / logoImg.width;
                      page.drawImage(logoImg, {
                        x: (size.width - lw) / 2, y: (size.height - lh) / 2,
                        width: lw, height: lh, opacity: opts.opacity
                      });
                    } else if (opts.position === "bottom") {
                      var tw = font.widthOfTextAtSize(opts.text, opts.size * 0.7);
                      page.drawText(opts.text, {
                        x: (size.width - tw) / 2, y: 28,
                        size: opts.size * 0.7, font: font,
                        color: global.PDFLib.rgb(0.45, 0.45, 0.45),
                        opacity: opts.opacity
                      });
                    } else {
                      var reps = opts.position === "center" ? [[0.5, 0.5]]
                        : [[0.28, 0.78], [0.72, 0.55], [0.28, 0.32], [0.72, 0.12]];
                      reps.forEach(function (pos) {
                        var tw2 = font.widthOfTextAtSize(opts.text, opts.size);
                        page.drawText(opts.text, {
                          x: size.width * pos[0] - tw2 / 2,
                          y: size.height * pos[1],
                          size: opts.size, font: font,
                          color: global.PDFLib.rgb(0.45, 0.45, 0.45),
                          opacity: opts.opacity,
                          rotate: global.PDFLib.degrees(
                            opts.position === "center" ? opts.angle : (opts.angle || -30))
                        });
                      });
                    }
                  });
                  return doc.save();
                });
              });
          }).then(function (bytes) {
            downloadBlob(new Blob([bytes], { type: "application/pdf" }), "watermarked.pdf");
            $("wm-result-text").innerHTML = "<span class='big'>Watermark added</span><br>" +
              fmtBytes(bytes.length) + " • watermarked.pdf";
            show("wm-result"); done();
          });
        }
        return loadImageFromFile(file).then(function (loaded) {
          var canvas = document.createElement("canvas");
          canvas.width = loaded.img.naturalWidth;
          canvas.height = loaded.img.naturalHeight;
          var ctx = canvas.getContext("2d");
          ctx.drawImage(loaded.img, 0, 0);
          if (logo) {
            var lw = canvas.width * 0.45;
            var lh = lw * logo.naturalHeight / logo.naturalWidth;
            ctx.save(); ctx.globalAlpha = opts.opacity;
            ctx.drawImage(logo, (canvas.width - lw) / 2, (canvas.height - lh) / 2, lw, lh);
            ctx.restore();
          } else {
            drawWatermarkText(ctx, canvas.width, canvas.height, opts);
          }
          return new Promise(function (resolve) {
            canvas.toBlob(function (blob) {
              if (blob) downloadBlob(blob, "watermarked.jpg");
              $("wm-result-text").innerHTML = "<span class='big'>Watermark added</span><br>watermarked.jpg";
              show("wm-result"); done(); resolve();
            }, "image/jpeg", 0.92);
          });
        });
      }).catch(function () {
        setError("wm-error", "Could not add the watermark. The PDF may be password-protected.");
        done();
      });
    });
  }

  /* ---------- Compress PDF (honest re-encode) ---------- */
  function initCompressPdf() {
    var input = $("cp-file"); if (!input) return;
    if (global.pdfjsLib) {
      global.pdfjsLib.GlobalWorkerOptions.workerSrc = "assets/vendor/pdf.worker.min.js";
    }
    $("cp-go").addEventListener("click", function () {
      var file = input.files[0];
      setError("cp-error", ""); hide("cp-result");
      if (!file) { setError("cp-error", "Choose a PDF first."); return; }
      if (!global.pdfjsLib) { setError("cp-error", "PDF engine could not load. Reopen the tool."); return; }
      var level = $("cp-level").value;
      var scale = level === "small" ? 1.1 : level === "balanced" ? 1.6 : 2.2;
      var quality = level === "small" ? 0.55 : level === "balanced" ? 0.72 : 0.85;
      var done = busy(this, "Compressing…");
      file.arrayBuffer().then(function (buf) {
        return global.pdfjsLib.getDocument({
          data: buf, standardFontDataUrl: "assets/vendor/standard_fonts/"
        }).promise;
      }).then(function (doc) {
        var canvases = [];
        var chain = Promise.resolve();
        for (var n = 1; n <= doc.numPages; n++) {
          (function (pageNo) {
            chain = chain.then(function () {
              return doc.getPage(pageNo).then(function (page) {
                var viewport = page.getViewport({ scale: scale });
                var canvas = document.createElement("canvas");
                canvas.width = Math.floor(viewport.width);
                canvas.height = Math.floor(viewport.height);
                var ctx = canvas.getContext("2d");
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                return page.render({ canvasContext: ctx, viewport: viewport }).promise
                  .then(function () { canvases.push(canvas); });
              });
            });
          })(n);
        }
        return chain.then(function () {
          return canvasesToPdf(canvases, "a4", quality, { marginMm: 0 });
        });
      }).then(function (bytes) {
        var saved = file.size - bytes.length;
        var pct = file.size ? Math.round(saved / file.size * 100) : 0;
        downloadBlob(new Blob([bytes], { type: "application/pdf" }), "compressed.pdf");
        $("cp-result-text").innerHTML =
          "<span class='big'>" + fmtBytes(file.size) + " → " + fmtBytes(bytes.length) + "</span><br>" +
          (saved > 0
            ? pct + "% smaller • compressed.pdf"
            : "This PDF did not shrink — text PDFs are already small. The re-encoded copy was still saved.");
        show("cp-result"); done();
      }).catch(function () {
        setError("cp-error", "Could not compress that PDF. It may be password-protected or very large.");
        done();
      });
    });
  }

  if (typeof document !== "undefined") document.addEventListener("DOMContentLoaded", function () {
    initPhotoToPdf();
    initScanner();
    initMerge();
    initSplit();
    initRotatePdf();
    initPdfToImage();
    initTextToPdf();
    initWatermark();
    initCompressPdf();
  });

  /* Exported for automated tests (Node). */
  var api = {
    parsePageRanges: parsePageRanges,
    mergePdfBytes: mergePdfBytes,
    canvasesToPdf: canvasesToPdf,
    enhanceCanvas: enhanceCanvas,
    gradePixels: gradePixels,
    sharpenPixels: sharpenPixels,
    warpPerspectiveData: warpPerspectiveData,
    quadOutputSize: quadOutputSize,
    detectDocumentCorners: detectDocumentCorners,
      drawWatermarkText: drawWatermarkText,
    wrapText: wrapText
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.TPPdf = api;
})(typeof window !== "undefined" ? window : globalThis);
