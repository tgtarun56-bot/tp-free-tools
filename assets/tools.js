/*
 * TP Free Tools — all tool logic.
 * Everything runs locally in the browser / app WebView.
 * No input typed into any tool is sent to a server.
 */
(function (global) {
  "use strict";

  /* ---------- Pure helpers (also unit-tested with Node) ---------- */

  function formatNumber(n, decimals) {
    if (!isFinite(n)) return "—";
    return Number(n).toLocaleString("en-IN", {
      minimumFractionDigits: decimals || 0,
      maximumFractionDigits: decimals || 0
    });
  }
  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) return "—";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(2) + " MB";
  }

  function calculateEmi(principal, annualRatePercent, years) {
    var n = Math.round(years * 12);
    var r = annualRatePercent / 12 / 100;
    var emi = r === 0 ? principal / n
      : principal * r * Math.pow(1 + r, n) / (Math.pow(1 + r, n) - 1);
    var total = emi * n;
    return { emi: emi, months: n, totalPayment: total, totalInterest: total - principal };
  }

  function calculateAge(birth, today) {
    var years = today.getFullYear() - birth.getFullYear();
    var months = today.getMonth() - birth.getMonth();
    var days = today.getDate() - birth.getDate();
    if (days < 0) {
      months -= 1;
      var prevMonth = new Date(today.getFullYear(), today.getMonth(), 0);
      days += prevMonth.getDate();
    }
    if (months < 0) { years -= 1; months += 12; }
    var totalDays = Math.floor((stripTime(today) - stripTime(birth)) / 86400000);
    var nextBirthday = new Date(today.getFullYear(), birth.getMonth(), birth.getDate());
    if (stripTime(nextBirthday) < stripTime(today)) {
      nextBirthday = new Date(today.getFullYear() + 1, birth.getMonth(), birth.getDate());
    }
    var daysToBirthday = Math.round((stripTime(nextBirthday) - stripTime(today)) / 86400000);
    return {
      years: years, months: months, days: days, totalDays: totalDays,
      totalMonths: years * 12 + months,
      nextBirthday: nextBirthday, daysToBirthday: daysToBirthday,
      turningAge: nextBirthday.getFullYear() - birth.getFullYear()
    };
  }
  function stripTime(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }

  var STOP_WORDS = ("the a an and or but if then else of at by for with about into through after over " +
    "between out against during without before under around among is are was were be been being " +
    "have has had do does did will would shall should can could may might must i you he she it we " +
    "they this that these those my your his her its our their me him us them as to in on").split(" ");

  function countWords(text) {
    var trimmed = text.trim();
    var words = trimmed === "" ? [] : trimmed.split(/\s+/);
    var sentences = trimmed === "" ? 0
      : (trimmed.match(/[^.!?]+[.!?]+/g) || []).length || (trimmed ? 1 : 0);
    var paragraphs = trimmed === "" ? 0 : trimmed.split(/\n\s*\n/).filter(function (p) {
      return p.trim() !== "";
    }).length;
    var freq = {};
    words.forEach(function (w) {
      var clean = w.toLowerCase().replace(/[^a-z0-9']/g, "");
      if (clean.length >= 3 && STOP_WORDS.indexOf(clean) === -1) {
        freq[clean] = (freq[clean] || 0) + 1;
      }
    });
    var keywords = Object.keys(freq).map(function (k) { return { word: k, count: freq[k] }; })
      .sort(function (a, b) { return b.count - a.count; }).slice(0, 8);
    return {
      words: words.length,
      characters: text.length,
      charactersNoSpaces: text.replace(/\s/g, "").length,
      sentences: sentences,
      paragraphs: paragraphs,
      readingMinutes: words.length / 200,
      speakingMinutes: words.length / 130,
      keywords: keywords
    };
  }

  function convertCase(text, mode) {
    switch (mode) {
      case "upper": return text.toUpperCase();
      case "lower": return text.toLowerCase();
      case "title":
        return text.toLowerCase().replace(/(^|\s|[("'])(\S)/g, function (m, pre, ch) {
          return pre + ch.toUpperCase();
        });
      case "sentence":
        return text.toLowerCase().replace(/(^\s*\S|[.!?]\s+\S)/g, function (m) {
          return m.toUpperCase();
        });
      case "capitalize":
        return text.toLowerCase().replace(/\b\w/g, function (ch) { return ch.toUpperCase(); });
      case "alternating": {
        var i = 0;
        return text.split("").map(function (ch) {
          if (!/[a-z]/i.test(ch)) return ch;
          return (i++ % 2 === 0) ? ch.toLowerCase() : ch.toUpperCase();
        }).join("");
      }
      case "inverse":
        return text.split("").map(function (ch) {
          return ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase();
        }).join("");
      default: return text;
    }
  }

  function randomInt(max) {
    var array = new Uint32Array(1);
    var limit = Math.floor(4294967296 / max) * max;
    do { global.crypto.getRandomValues(array); } while (array[0] >= limit);
    return array[0] % max;
  }
  function generatePassword(length, options) {
    var sets = [];
    if (options.lower) sets.push("abcdefghijkmnopqrstuvwxyz");
    if (options.upper) sets.push("ABCDEFGHJKLMNPQRSTUVWXYZ");
    if (options.digits) sets.push("23456789");
    if (options.symbols) sets.push("!@#$%^&*()-_=+[]{}<>?");
    if (!sets.length) sets.push("abcdefghijkmnopqrstuvwxyz");
    var all = sets.join("");
    var chars = sets.map(function (s) { return s[randomInt(s.length)]; });
    while (chars.length < length) chars.push(all[randomInt(all.length)]);
    for (var i = chars.length - 1; i > 0; i--) {
      var j = randomInt(i + 1), tmp = chars[i]; chars[i] = chars[j]; chars[j] = tmp;
    }
    return chars.slice(0, length).join("");
  }
  function passwordStrength(password, options) {
    var pool = 0;
    if (options.lower) pool += 25;
    if (options.upper) pool += 24;
    if (options.digits) pool += 8;
    if (options.symbols) pool += 21;
    var bits = password.length * Math.log2(Math.max(pool, 2));
    var label = bits < 40 ? "Weak" : bits < 60 ? "Fair" : bits < 80 ? "Strong" : "Very strong";
    return { bits: Math.round(bits), label: label, percent: Math.min(100, bits) };
  }

  var api = {
    formatNumber: formatNumber, formatBytes: formatBytes,
    calculateEmi: calculateEmi, calculateAge: calculateAge,
    countWords: countWords, convertCase: convertCase,
    generatePassword: generatePassword, passwordStrength: passwordStrength
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.TPTools = api;

  /* ---------- Browser-only wiring below ---------- */
  if (typeof document === "undefined") return;

  function $(id) { return document.getElementById(id); }
  function show(id) { var el = $(id); if (el) el.classList.add("show"); }
  function hide(id) { var el = $(id); if (el) el.classList.remove("show"); }

  function notifySaveComplete() {
    // v1.9: app ma save puri thay pachhi j interstitial no moko
    // (frequency cap native AdManager ma). Web par kai nahi.
    try {
      if (global.AndroidBridge && global.AndroidBridge.onSaveComplete) {
        global.AndroidBridge.onSaveComplete();
      }
    } catch (e) { /* ignore */ }
  }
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
  function copyText(text, button) {
    function done() {
      if (!button) return;
      var old = button.textContent;
      button.textContent = "Copied!";
      button.classList.add("copied");
      setTimeout(function () { button.textContent = old; button.classList.remove("copied"); }, 1600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallback(); });
    } else fallback();
    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = text; document.body.appendChild(ta);
      ta.select(); try { document.execCommand("copy"); } catch (e) { /* ignore */ }
      ta.remove(); done();
    }
  }

  /* ----- Ad slots: placeholders unless real AdSense IDs are configured ----- */
  function initAds() {
    var config = global.TP_ADS;
    var slots = document.querySelectorAll(".ad-slot");
    if (global.AndroidBridge) {
      // In the app the native top/bottom AdMob banners are used instead;
      // hide web banners so ads never double up or block the interface.
      // Remote sponsor banners (v1.5) stay visible; remote.js hides the
      // native strips while a sponsor is on.
      slots.forEach(function (slot) {
        if (!slot.hasAttribute("data-remote-sponsor")) {
          slot.style.display = "none";
        }
      });
      return;
    }
    // Direct sponsor banner in the top slot (before Google approval).
    if (config && config.sponsor && config.sponsor.enabled &&
        config.sponsor.imageUrl && config.sponsor.linkUrl) {
      var top = document.querySelector('[data-ad-position="topBanner"]');
      if (top) {
        top.classList.add("live");
        top.innerHTML = "";
        var a = document.createElement("a");
        a.href = config.sponsor.linkUrl;
        a.target = "_blank"; a.rel = "noopener sponsored";
        var img = document.createElement("img");
        img.src = config.sponsor.imageUrl;
        img.alt = config.sponsor.alt || "Sponsor";
        img.style.maxWidth = "100%"; img.style.maxHeight = "90px";
        img.style.display = "block"; img.style.margin = "0 auto";
        a.appendChild(img); top.appendChild(a);
      }
    }
    if (!config || !config.enabled || !config.publisherId) {
      // v1.9: publisher ID na hoy tya sudhi ad slot santayela —
      // khali jagya tools/download button ne dhake nahi.
      slots.forEach(function (slot) {
        if (!slot.hasAttribute("data-remote-sponsor")) {
          slot.style.display = "none";
        }
      });
      return;
    }
    var scriptLoaded = false;
    slots.forEach(function (slot) {
      if (slot.hasAttribute("data-remote-sponsor")) return;
      var unitId = config.slots[slot.getAttribute("data-ad-position")];
      if (!unitId) { slot.style.display = "none"; return; }
      slot.classList.add("live");
      slot.innerHTML = "";
      var ins = document.createElement("ins");
      ins.className = "adsbygoogle";
      ins.style.display = "block";
      ins.setAttribute("data-ad-client", config.publisherId);
      ins.setAttribute("data-ad-slot", unitId);
      ins.setAttribute("data-ad-format", "auto");
      ins.setAttribute("data-full-width-responsive", "true");
      slot.appendChild(ins);
      if (!scriptLoaded) {
        var s = document.createElement("script");
        s.async = true;
        s.src = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=" +
          encodeURIComponent(config.publisherId);
        s.crossOrigin = "anonymous";
        document.head.appendChild(s);
        scriptLoaded = true;
      }
      (global.adsbygoogle = global.adsbygoogle || []).push({});
    });
  }

  /* ----- Image compressor / resizer ----- */
  function initImageTool() {
    var input = $("img-file"); if (!input) return;
    var originalFile = null, resultBlob = null, resultName = "compressed.jpg";
    var quality = $("img-quality"), qualityOut = $("img-quality-out");
    quality.addEventListener("input", function () { qualityOut.textContent = quality.value + "%"; });
    input.addEventListener("change", function () {
      originalFile = input.files[0] || null;
      if (!originalFile) return;
      $("img-original-info").textContent = originalFile.name + " • " + formatBytes(originalFile.size);
      var url = URL.createObjectURL(originalFile);
      var img = $("img-preview");
      img.src = url; img.style.display = "block";
      img.onload = function () {
        $("img-original-info").textContent += " • " + img.naturalWidth + " × " + img.naturalHeight + " px";
      };
      hide("img-result");
    });
    $("img-compress").addEventListener("click", function () {
      if (!originalFile) { $("img-error").textContent = "Please choose an image first."; return; }
      $("img-error").textContent = "";
      var img = new Image();
      img.onload = function () {
        var maxWidth = parseInt($("img-maxwidth").value, 10) || 0;
        var scale = maxWidth > 0 && img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1;
        var canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        var ctx = canvas.getContext("2d");
        var format = $("img-format").value;
        if (format === "image/jpeg") { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height); }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(function (blob) {
          if (!blob) { $("img-error").textContent = "This format is not supported by your browser. Try JPG."; return; }
          resultBlob = blob;
          var ext = format === "image/png" ? "png" : format === "image/webp" ? "webp" : "jpg";
          resultName = originalFile.name.replace(/\.[^.]+$/, "") + "-compressed." + ext;
          var saved = originalFile.size - blob.size;
          var pct = originalFile.size ? Math.round(saved / originalFile.size * 100) : 0;
          $("img-result-text").innerHTML =
            "<span class='big'>" + formatBytes(blob.size) + "</span><br>" +
            canvas.width + " × " + canvas.height + " px • " +
            (saved >= 0 ? pct + "% smaller than the original (" + formatBytes(originalFile.size) + ")"
                        : "larger than the original — try lower quality or JPG format");
          $("img-result-preview").src = URL.createObjectURL(blob);
          show("img-result");
        }, format, parseInt(quality.value, 10) / 100);
        URL.revokeObjectURL(img.src);
      };
      img.onerror = function () { $("img-error").textContent = "Could not read that file. Please choose a JPG, PNG or WebP image."; };
      img.src = URL.createObjectURL(originalFile);
    });
    $("img-download").addEventListener("click", function () {
      if (resultBlob) downloadBlob(resultBlob, resultName);
    });
  }

  /* ----- QR code generator ----- */
  function initQrTool() {
    var text = $("qr-text"); if (!text) return;
    var canvas = $("qr-canvas");
    function generate() {
      var value = text.value.trim();
      $("qr-error").textContent = "";
      if (!value) { hide("qr-result"); return; }
      var qr = global.TPQR.encode(value);
      if (!qr) {
        $("qr-error").textContent = "Text is too long for one QR code. Please shorten it (about 200 characters maximum).";
        hide("qr-result"); return;
      }
      var outputSize = parseInt($("qr-size").value, 10) || 512;
      var quiet = 4, total = qr.size + quiet * 2;
      var scale = Math.max(1, Math.floor(outputSize / total));
      canvas.width = total * scale; canvas.height = total * scale;
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = $("qr-color").value || "#000000";
      for (var y = 0; y < qr.size; y++) for (var x = 0; x < qr.size; x++) {
        if (qr.modules[y][x]) ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
      }
      show("qr-result");
    }
    text.addEventListener("input", generate);
    $("qr-size").addEventListener("change", generate);
    $("qr-color").addEventListener("input", generate);
    $("qr-download").addEventListener("click", function () {
      canvas.toBlob(function (blob) { if (blob) downloadBlob(blob, "qr-code.png"); }, "image/png");
    });
    if (text.value) generate();
  }

  /* ----- Password generator ----- */
  function initPasswordTool() {
    var length = $("pw-length"); if (!length) return;
    function options() {
      return {
        lower: $("pw-lower").checked, upper: $("pw-upper").checked,
        digits: $("pw-digits").checked, symbols: $("pw-symbols").checked
      };
    }
    function generate() {
      $("pw-length-out").textContent = length.value;
      var opts = options();
      if (!opts.lower && !opts.upper && !opts.digits && !opts.symbols) {
        $("pw-error").textContent = "Select at least one character type.";
        return;
      }
      $("pw-error").textContent = "";
      var pw = generatePassword(parseInt(length.value, 10), opts);
      $("pw-output").value = pw;
      var s = passwordStrength(pw, opts);
      $("pw-strength").textContent = s.label + " • about " + s.bits + " bits of entropy";
      $("pw-meter").style.width = s.percent + "%";
    }
    length.addEventListener("input", generate);
    ["pw-lower", "pw-upper", "pw-digits", "pw-symbols"].forEach(function (id) {
      $(id).addEventListener("change", generate);
    });
    $("pw-generate").addEventListener("click", generate);
    $("pw-copy").addEventListener("click", function () { copyText($("pw-output").value, this); });
    generate();
  }

  /* ----- Word counter ----- */
  function initWordTool() {
    var text = $("wc-text"); if (!text) return;
    function update() {
      var stats = countWords(text.value);
      $("wc-words").textContent = formatNumber(stats.words);
      $("wc-chars").textContent = formatNumber(stats.characters);
      $("wc-chars-ns").textContent = formatNumber(stats.charactersNoSpaces);
      $("wc-sentences").textContent = formatNumber(stats.sentences);
      $("wc-paragraphs").textContent = formatNumber(stats.paragraphs);
      $("wc-reading").textContent = stats.words === 0 ? "0 min"
        : stats.readingMinutes < 1 ? "under 1 min" : stats.readingMinutes.toFixed(1) + " min";
      $("wc-keywords").innerHTML = stats.keywords.length
        ? "<strong>Most used words:</strong> " + stats.keywords.map(function (k) {
            return k.word + " (" + k.count + ")";
          }).join(", ")
        : "";
    }
    text.addEventListener("input", update);
    $("wc-clear").addEventListener("click", function () { text.value = ""; update(); text.focus(); });
    $("wc-copy").addEventListener("click", function () { copyText(text.value, this); });
    update();
  }

  /* ----- Age calculator ----- */
  function initAgeTool() {
    var dob = $("age-dob"); if (!dob) return;
    var todayInput = $("age-today");
    todayInput.value = new Date().toISOString().slice(0, 10);
    dob.max = todayInput.value;
    function calculate() {
      if (!dob.value) { $("age-error").textContent = "Please enter your date of birth."; hide("age-result"); return; }
      var birth = new Date(dob.value + "T00:00:00");
      var today = todayInput.value ? new Date(todayInput.value + "T00:00:00") : new Date();
      if (birth > today) { $("age-error").textContent = "Date of birth cannot be in the future."; hide("age-result"); return; }
      $("age-error").textContent = "";
      var age = calculateAge(birth, today);
      $("age-main").textContent = age.years + " years, " + age.months + " months, " + age.days + " days";
      $("age-total-days").textContent = formatNumber(age.totalDays);
      $("age-total-months").textContent = formatNumber(age.totalMonths);
      $("age-total-weeks").textContent = formatNumber(Math.floor(age.totalDays / 7));
      $("age-next").textContent = age.daysToBirthday === 0
        ? "Today! Happy birthday — you turn " + age.turningAge + "."
        : "In " + age.daysToBirthday + " days (" +
          age.nextBirthday.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }) +
          "), turning " + age.turningAge + ".";
      show("age-result");
    }
    $("age-calculate").addEventListener("click", calculate);
    dob.addEventListener("change", calculate);
    todayInput.addEventListener("change", calculate);
  }

  /* ----- EMI calculator ----- */
  function initEmiTool() {
    var principal = $("emi-principal"); if (!principal) return;
    function calculate() {
      var p = parseFloat(principal.value), rate = parseFloat($("emi-rate").value),
          years = parseFloat($("emi-years").value);
      if (!(p > 0) || !(rate >= 0) || !(years > 0)) {
        $("emi-error").textContent = "Enter a loan amount, interest rate and tenure above zero.";
        hide("emi-result"); return;
      }
      $("emi-error").textContent = "";
      var r = calculateEmi(p, rate, years);
      $("emi-monthly").textContent = "₹" + formatNumber(r.emi, 0);
      $("emi-interest").textContent = "₹" + formatNumber(r.totalInterest, 0);
      $("emi-total").textContent = "₹" + formatNumber(r.totalPayment, 0);
      $("emi-months").textContent = formatNumber(r.months);
      // Year-by-year balance summary
      var monthlyRate = rate / 12 / 100, balance = p, rows = "";
      for (var year = 1; year <= Math.ceil(years); year++) {
        var paidThisYear = 0;
        for (var m = 0; m < 12 && balance > 0.01; m++) {
          var interest = balance * monthlyRate;
          var principalPaid = Math.min(balance, r.emi - interest);
          balance -= principalPaid; paidThisYear += principalPaid + interest;
        }
        rows += "<tr><td>Year " + year + "</td><td>₹" + formatNumber(paidThisYear, 0) +
          "</td><td>₹" + formatNumber(Math.max(balance, 0), 0) + "</td></tr>";
        if (balance <= 0.01) break;
      }
      $("emi-table-body").innerHTML = rows;
      show("emi-result");
    }
    $("emi-calculate").addEventListener("click", calculate);
    [principal, $("emi-rate"), $("emi-years")].forEach(function (el) {
      el.addEventListener("input", calculate);
    });
    calculate();
  }

  /* ----- Percentage calculator ----- */
  function initPercentageTool() {
    if (!$("pct-a")) return;
    function num(id) { return parseFloat($(id).value); }
    function set(id, text) { $(id).textContent = text; }
    function update() {
      var a = num("pct-a"), b = num("pct-b");
      set("pct-result-1", isFinite(a) && isFinite(b)
        ? a + "% of " + b + " = " + trimNum(a / 100 * b) : "Enter both numbers.");
      var c = num("pct-c"), d = num("pct-d");
      set("pct-result-2", isFinite(c) && isFinite(d) && d !== 0
        ? c + " is " + trimNum(c / d * 100) + "% of " + d : "Enter both numbers (second cannot be zero).");
      var e = num("pct-e"), f = num("pct-f");
      if (isFinite(e) && isFinite(f) && e !== 0) {
        var change = (f - e) / Math.abs(e) * 100;
        set("pct-result-3", "Change from " + e + " to " + f + " = " +
          (change >= 0 ? "+" : "") + trimNum(change) + "% (" +
          (change >= 0 ? "increase" : "decrease") + " of " + trimNum(Math.abs(f - e)) + ")");
      } else set("pct-result-3", "Enter both numbers (first cannot be zero).");
      var g = num("pct-g"), h = num("pct-h");
      set("pct-result-4", isFinite(g) && isFinite(h)
        ? g + " with " + h + "% added = " + trimNum(g * (1 + h / 100)) +
          " • with " + h + "% removed = " + trimNum(g * (1 - h / 100))
        : "Enter both numbers.");
    }
    function trimNum(n) {
      return Number(n.toFixed(4)).toLocaleString("en-IN", { maximumFractionDigits: 4 });
    }
    ["pct-a", "pct-b", "pct-c", "pct-d", "pct-e", "pct-f", "pct-g", "pct-h"].forEach(function (id) {
      $(id).addEventListener("input", update);
    });
    update();
  }

  /* ----- Case converter ----- */
  function initCaseTool() {
    var text = $("case-text"); if (!text) return;
    document.querySelectorAll("[data-case]").forEach(function (button) {
      button.addEventListener("click", function () {
        text.value = convertCase(text.value, button.getAttribute("data-case"));
        updateCount();
      });
    });
    function updateCount() {
      var stats = countWords(text.value);
      $("case-count").textContent = stats.words + " words • " + stats.characters + " characters";
    }
    text.addEventListener("input", updateCount);
    $("case-copy").addEventListener("click", function () { copyText(text.value, this); });
    $("case-download").addEventListener("click", function () {
      downloadBlob(new Blob([text.value], { type: "text/plain" }), "converted-text.txt");
    });
    $("case-clear").addEventListener("click", function () { text.value = ""; updateCount(); });
    updateCount();
  }

  api.initAds = initAds; // v1.5 remote config farethi ad apply kare chhe
  document.addEventListener("DOMContentLoaded", function () {
    initAds();
    initImageTool();
    initQrTool();
    initPasswordTool();
    initWordTool();
    initAgeTool();
    initEmiTool();
    initPercentageTool();
    initCaseTool();
    var year = $("year");
    if (year) year.textContent = new Date().getFullYear();
  });
})(typeof window !== "undefined" ? window : globalThis);
