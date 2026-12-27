/*
 * TP Free Tools — remote control engine (v1.6)
 * -------------------------------------------
 * App ma native Android fetch + WebView fetch (10s timeout, retry,
 * cache-bust) banne thi remote-config.json ave chhe. Male to e
 * pramane announcement, sponsor banner, ad,
 * tool show/hide/order, nava remote tool card, promo, notification
 * message, reminder text/time, maintenance, force-update ane links
 * badlai jay chhe — APK update vagar.
 *
 * Na male / internet na hoy / config khotu hoy to last good cache,
 * pachhi bundled default config chalshe. App kyarey atkse nahi.
 * Koi personal data moklato nathi; fakt config file vanchay chhe.
 * Remote page fakt trusted host (allowlist) mathi j khulse.
 */
(function (global) {
  "use strict";

  var CACHE_KEY = "tp_remote_config_cache";
  var SEEN_KEY = "tp_remote_seen_messages";
  var sessionShown = {};   // aa session ma batavela message id
  var lastAppliedSignature = "";
  var remoteStatus = { configVersion: 0, source: "bundled",
    lastCheckMs: 0, status: "checking…" };
  var originalOrder = null; // card no mool kram (farethi apply mate)
  var originalSections = null;
  var originalSlots = null;

  /* ---------- Pure helpers (Node test mate pan) ---------- */

  function isPlainObject(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }
  function str(v, max) {
    return typeof v === "string" ? v.slice(0, max || 300) : "";
  }
  function bool(v) { return v === true; }
  function num(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : fallback;
  }

  /* URL salaamat chhe? Relative page, ke https trusted host.
     opts: {trustedHosts:[], baseUrl:"", allowLocal:bool, anyHttps:bool} */
  function safeUrl(value, opts) {
    opts = opts || {};
    var raw = str(value, 500).trim();
    if (!raw) return "";
    if (/^(javascript|data|vbscript):/i.test(raw)) return "";
    var base = opts.baseUrl || "https://tgtarun56-bot.github.io/tp-free-tools/";
    var url;
    try { url = new URL(raw, base); } catch (e) { return ""; }
    var host = url.hostname.toLowerCase();
    var isLocal = host === "localhost" || host === "127.0.0.1" ||
      host === "appassets.androidplatform.net";
    if (isLocal) return opts.allowLocal ? url.href : "";
    if (url.protocol !== "https:") return "";
    if (opts.anyHttps) return url.href;
    var trusted = (opts.trustedHosts || []).map(function (h) {
      return String(h).toLowerCase();
    });
    return trusted.indexOf(host) !== -1 ? url.href : "";
  }

  function sanitizeSponsor(s, opts) {
    s = isPlainObject(s) ? s : {};
    var imageUrl = safeUrl(s.imageUrl, opts);
    var linkUrl = safeUrl(s.linkUrl, {
      trustedHosts: opts.trustedHosts, baseUrl: opts.baseUrl,
      allowLocal: opts.allowLocal, anyHttps: true
    });
    return {
      enabled: bool(s.enabled) && !!imageUrl && !!linkUrl,
      imageUrl: imageUrl, linkUrl: linkUrl, alt: str(s.alt, 80) || "Sponsor"
    };
  }

  /* Config validate + sanitize. Khotu hoy to null (ignore thashe). */
  function validateConfig(raw, opts) {
    opts = opts || {};
    if (!isPlainObject(raw)) return null;
    if (raw.schemaVersion !== 1) return null;
    var linkOpts = {
      trustedHosts: opts.trustedHosts, baseUrl: opts.baseUrl,
      allowLocal: opts.allowLocal, anyHttps: true
    };
    var pageOpts = {
      trustedHosts: opts.trustedHosts, baseUrl: opts.baseUrl,
      allowLocal: opts.allowLocal
    };
    var ann = isPlainObject(raw.announcement) ? raw.announcement : {};
    var promo = isPlainObject(raw.promo) ? raw.promo : {};
    var ads = isPlainObject(raw.ads) ? raw.ads : {};
    var slots = isPlainObject(ads.slots) ? ads.slots : {};
    var admob = isPlainObject(ads.admob) ? ads.admob : {};
    var tools = isPlainObject(raw.tools) ? raw.tools : {};
    var reminder = isPlainObject(raw.dailyReminder) ? raw.dailyReminder : {};
    var links = isPlainObject(raw.links) ? raw.links : {};
    var update = isPlainObject(raw.update) ? raw.update : {};
    var maintenance = isPlainObject(raw.maintenance) ? raw.maintenance : {};
    var bgModel = isPlainObject(raw.bgModel) ? raw.bgModel : {};

    function slugList(v, max) {
      if (!Array.isArray(v)) return [];
      return v.slice(0, max || 100).map(function (x) {
        return str(x, 80).trim().toLowerCase();
      }).filter(function (x) { return /^[a-z0-9-]+$/.test(x); });
    }
    var featureFlags = {};
    if (isPlainObject(tools.featureFlags)) {
      Object.keys(tools.featureFlags).slice(0, 100).forEach(function (k) {
        var slug = str(k, 80).trim().toLowerCase();
        if (/^[a-z0-9-]+$/.test(slug)) featureFlags[slug] = tools.featureFlags[k] !== false;
      });
    }
    var sections = [];
    if (Array.isArray(tools.sections)) {
      tools.sections.slice(0, 12).forEach(function (s) {
        if (!isPlainObject(s)) return;
        var id = str(s.id, 80).trim().toLowerCase();
        if (!/^[a-z0-9-]+$/.test(id)) return;
        sections.push({ id: id, tools: slugList(s.tools, 60) });
      });
    }
    var newTools = [];
    if (Array.isArray(raw.newTools)) {
      raw.newTools.slice(0, 40).forEach(function (t) {
        if (!isPlainObject(t)) return;
        var id = str(t.id, 80).trim().toLowerCase();
        var name = str(t.name, 80).trim();
        var url = safeUrl(t.url, pageOpts);
        if (!/^[a-z0-9-]+$/.test(id) || !name || !url) return;
        newTools.push({
          id: id, enabled: bool(t.enabled), name: name,
          icon: str(t.icon, 8) || "✨",
          section: str(t.section, 80).trim().toLowerCase() || "daily-tools",
          url: url, tag: str(t.tag, 16), description: str(t.description, 200)
        });
      });
    }
    var notifications = [];
    if (Array.isArray(raw.notifications)) {
      raw.notifications.slice(0, 20).forEach(function (n) {
        if (!isPlainObject(n)) return;
        var id = str(n.id, 80).trim();
        var title = str(n.title, 120).trim();
        if (!id || !title) return;
        notifications.push({
          id: id, enabled: n.enabled !== false, title: title,
          body: str(n.body, 300),
          linkUrl: safeUrl(n.linkUrl, linkOpts)
        });
      });
    }
    return {
      schemaVersion: 1,
      configVersion: num(raw.configVersion, 1),
      announcement: {
        enabled: bool(ann.enabled),
        id: str(ann.id, 80).trim() || "announcement",
        title: str(ann.title, 120), body: str(ann.body, 300),
        linkUrl: safeUrl(ann.linkUrl, linkOpts),
        linkText: str(ann.linkText, 40),
        showOnce: bool(ann.showOnce)
      },
      maintenance: {
        enabled: bool(maintenance.enabled),
        message: str(maintenance.message, 300)
      },
      minVersionCode: Math.max(0, Math.floor(num(raw.minVersionCode, 0))),
      update: {
        url: safeUrl(update.url, linkOpts),
        message: str(update.message, 300)
      },
      promo: {
        enabled: bool(promo.enabled),
        title: str(promo.title, 120), body: str(promo.body, 300),
        imageUrl: safeUrl(promo.imageUrl, pageOpts),
        linkUrl: safeUrl(promo.linkUrl, linkOpts),
        buttonText: str(promo.buttonText, 40) || "Open"
      },
      ads: {
        enabled: bool(ads.enabled),
        publisherId: /^ca-pub-\d+$/.test(str(ads.publisherId, 40))
          ? str(ads.publisherId, 40) : "",
        slots: {
          topBanner: str(slots.topBanner, 40), top: str(slots.top, 40),
          middle: str(slots.middle, 40), bottom: str(slots.bottom, 40)
        },
        sponsorTop: sanitizeSponsor(ads.sponsorTop || ads.sponsor, pageOpts),
        sponsorBottom: sanitizeSponsor(ads.sponsorBottom, pageOpts),
        // v1.9 third-party ads: AdMob (app) IDs remote thi plug thay.
        // Fakt Google format na ID j svikaray, biju badhu feki devay.
        admob: {
          enabled: bool(admob.enabled),
          testMode: admob.testMode !== false,
          appId: /^ca-app-pub-\d+~\d+$/.test(str(admob.appId, 60))
            ? str(admob.appId, 60) : "",
          bannerUnitId: /^ca-app-pub-\d+\/\d+$/.test(str(admob.bannerUnitId, 60))
            ? str(admob.bannerUnitId, 60) : "",
          interstitialUnitId: /^ca-app-pub-\d+\/\d+$/.test(str(admob.interstitialUnitId, 60))
            ? str(admob.interstitialUnitId, 60) : "",
          rewardedUnitId: /^ca-app-pub-\d+\/\d+$/.test(str(admob.rewardedUnitId, 60))
            ? str(admob.rewardedUnitId, 60) : "",
          interstitialMinIntervalSec: Math.min(3600, Math.max(60,
            Math.floor(num(admob.interstitialMinIntervalSec, 180)))),
          interstitialMaxPerDay: Math.min(20, Math.max(0,
            Math.floor(num(admob.interstitialMaxPerDay, 5))))
        }
      },
      tools: {
        hidden: slugList(tools.hidden, 100),
        featureFlags: featureFlags,
        order: slugList(tools.order, 100),
        sections: sections
      },
      newTools: newTools,
      notifications: notifications,
      dailyReminder: {
        title: str(reminder.title, 80) || "TP Free Tools",
        body: str(reminder.body, 200),
        hour: Math.min(23, Math.max(0, Math.floor(num(reminder.hour, 10)))),
        minute: Math.min(59, Math.max(0, Math.floor(num(reminder.minute, 0))))
      },
      bgModel: {
        enabled: bool(bgModel.enabled),
        version: Math.max(0, Math.floor(num(bgModel.version, 0))),
        type: ["birefnet", "isnet"].indexOf(str(bgModel.type, 20)) !== -1
          ? str(bgModel.type, 20) : "birefnet",
        size: [384, 448, 512, 640, 768, 1024].indexOf(
          Math.floor(num(bgModel.size, 512))) !== -1
          ? Math.floor(num(bgModel.size, 512)) : 512,
        url: safeUrl(bgModel.url, pageOpts),
        sha256: /^[a-f0-9]{64}$/.test(str(bgModel.sha256, 64).toLowerCase())
          ? str(bgModel.sha256, 64).toLowerCase() : ""
      },
      links: {
        instagram: safeUrl(links.instagram, linkOpts),
        youtube: safeUrl(links.youtube, linkOpts),
        gj4: safeUrl(links.gj4, linkOpts)
      }
    };
  }

  var api = { validateConfig: validateConfig, safeUrl: safeUrl };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.TPRemote = api;
  if (typeof document === "undefined") return;

  /* ---------- Browser / app wiring ---------- */

  function remoteSettings() {
    return global.TP_REMOTE || {};
  }
  function inApp() {
    return !!global.AndroidBridge ||
      location.hostname === "appassets.androidplatform.net";
  }
  function isLocalOrigin() {
    return location.hostname === "localhost" ||
      location.hostname === "127.0.0.1" ||
      location.hostname === "appassets.androidplatform.net" ||
      location.protocol === "file:";
  }
  function configUrl() {
    // Test mate j: local origin par override chale (production ma nahi).
    try {
      if (isLocalOrigin()) {
        var override = localStorage.getItem("tp_remote_config_url_override");
        if (override) return override;
      }
    } catch (e) { /* ignore */ }
    try {
      if (global.AndroidBridge && global.AndroidBridge.getRemoteConfigUrl) {
        var fromApp = global.AndroidBridge.getRemoteConfigUrl();
        if (fromApp) return fromApp;
      }
    } catch (e) { /* ignore */ }
    return remoteSettings().configUrl || "";
  }
  function validateOpts(url) {
    return {
      trustedHosts: remoteSettings().trustedHosts || [],
      baseUrl: url || remoteSettings().configUrl,
      allowLocal: isLocalOrigin()
    };
  }
  function seenIds() {
    try {
      var raw = localStorage.getItem(SEEN_KEY);
      var list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) { return []; }
  }
  function markSeen(id) {
    try {
      var list = seenIds();
      if (list.indexOf(id) === -1) list.push(id);
      localStorage.setItem(SEEN_KEY, JSON.stringify(list.slice(-100)));
    } catch (e) { /* ignore */ }
  }
  /* v1.6 ROOT-CAUSE FIX: announcement ane notification no seen
     alag rakho. v1.5 ma banne no id ek j hato (msg-20261227-1);
     announcement pehla e id seen mark kari detu, etle notification
     skip thai jatu ane Android notification kyarey avtu j nahotu.
     Juni (prefix vagar ni) entry fakt announcement ni ganay. */
  function announcementSeen(id) {
    var list = seenIds();
    return list.indexOf("ann:" + id) !== -1 || list.indexOf(id) !== -1;
  }
  function notificationSeen(id) {
    var list = seenIds();
    if (list.indexOf("note:" + id) !== -1) return true;
    // v1.5 welcome: announcement seen chhe to welcome tray farethi nahi.
    if (id === "welcome-v15-note" && list.indexOf("welcome-v15") !== -1) {
      return true;
    }
    return false;
  }
  function updateStatusElements() {
    var when = remoteStatus.lastCheckMs
      ? new Date(remoteStatus.lastCheckMs).toLocaleString() : "—";
    var text = "Remote config: v" + (remoteStatus.configVersion || "?") +
      " (" + remoteStatus.source + ") · Last check: " + when +
      " · " + remoteStatus.status;
    document.querySelectorAll("[data-remote-status]").forEach(function (n) {
      n.textContent = text;
    });
  }
  function setStatus(patch) {
    Object.keys(patch).forEach(function (k) { remoteStatus[k] = patch[k]; });
    updateStatusElements();
  }
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    node.setAttribute("data-remote-injected", "1");
    return node;
  }
  function cardSlug(card) {
    var href = card.getAttribute("href") || "";
    var match = href.match(/([a-z0-9-]+)\.html/i);
    return match ? match[1].toLowerCase() : "";
  }

  function resetInjected() {
    document.querySelectorAll("[data-remote-injected]").forEach(function (n) {
      n.remove();
    });
    document.querySelectorAll("a.card[data-remote-hidden]").forEach(function (c) {
      c.removeAttribute("data-remote-hidden");
      c.style.display = "";
    });
    // Sponsor slot mool placeholder par pachha muko.
    if (originalSlots) {
      originalSlots.forEach(function (item) {
        item.slot.innerHTML = item.html;
        item.slot.className = item.className;
        item.slot.style.display = item.display;
        item.slot.removeAttribute("data-remote-sponsor");
      });
    }
    // Mool kram pachho muko jethi farethi apply safai thi thay.
    if (originalOrder) {
      originalOrder.forEach(function (item) {
        if (item.parent && item.card.parentNode) item.parent.appendChild(item.card);
      });
    }
    if (originalSections) {
      originalSections.forEach(function (item) {
        if (item.parent) item.parent.insertBefore(item.section, item.anchor);
        item.section.style.display = "";
      });
    }
  }
  function snapshotOrder() {
    if (!originalSlots) {
      originalSlots = Array.prototype.map.call(
        document.querySelectorAll(".ad-slot"), function (slot) {
          return {
            slot: slot, html: slot.innerHTML,
            className: slot.className, display: slot.style.display
          };
        });
    }
    if (originalOrder) return;
    originalOrder = [];
    document.querySelectorAll(".tool-section .grid").forEach(function (grid) {
      grid.querySelectorAll("a.card").forEach(function (card) {
        originalOrder.push({ parent: grid, card: card });
      });
    });
    originalSections = Array.prototype.map.call(
      document.querySelectorAll(".tool-section"), function (section) {
        return {
          section: section, parent: section.parentNode,
          anchor: document.querySelector(".reminder-card")
        };
      });
  }

  function applyAnnouncement(cfg) {
    var ann = cfg.announcement;
    if (!ann.enabled || (!ann.title && !ann.body)) return;
    if (ann.showOnce && announcementSeen(ann.id) &&
        !sessionShown["ann:" + ann.id]) return;
    var bar = el("div", "remote-announcement");
    bar.id = "remote-announcement";
    var textWrap = el("div", "remote-announcement-text");
    if (ann.title) textWrap.appendChild(el("strong", "", ann.title));
    if (ann.body) textWrap.appendChild(el("span", "", ann.body));
    bar.appendChild(textWrap);
    if (ann.linkUrl) {
      var link = el("a", "remote-announcement-link", ann.linkText || "Open");
      link.href = ann.linkUrl;
      bar.appendChild(link);
    }
    var close = el("button", "remote-announcement-close", "✕");
    close.type = "button";
    close.setAttribute("aria-label", "Close announcement");
    close.addEventListener("click", function () {
      markSeen("ann:" + ann.id);
      bar.remove();
    });
    bar.appendChild(close);
    var header = document.querySelector("header.site");
    if (header && header.parentNode) {
      header.parentNode.insertBefore(bar, header.nextSibling);
    } else {
      document.body.insertBefore(bar, document.body.firstChild);
    }
    sessionShown["ann:" + ann.id] = true;
    if (ann.showOnce) markSeen("ann:" + ann.id);
  }

  function applyMaintenance(cfg) {
    if (!cfg.maintenance.enabled || !cfg.maintenance.message) return;
    var bar = el("div", "remote-maintenance", cfg.maintenance.message);
    bar.id = "remote-maintenance";
    document.body.insertBefore(bar, document.body.firstChild);
  }

  function applyPromo(cfg) {
    var promo = cfg.promo;
    if (!promo.enabled || !promo.title) return;
    var hero = document.querySelector(".hero");
    if (!hero) return; // promo fakt home par
    var card = el("div", "remote-promo");
    card.id = "remote-promo";
    if (promo.imageUrl) {
      var img = el("img", "remote-promo-img");
      img.src = promo.imageUrl; img.alt = promo.title;
      card.appendChild(img);
    }
    var body = el("div", "remote-promo-body");
    body.appendChild(el("h3", "", promo.title));
    if (promo.body) body.appendChild(el("p", "", promo.body));
    if (promo.linkUrl) {
      var link = el("a", "btn remote-promo-btn", promo.buttonText);
      link.href = promo.linkUrl;
      body.appendChild(link);
    }
    card.appendChild(body);
    hero.parentNode.insertBefore(card, hero.nextSibling);
  }

  function sponsorInto(slot, sponsor) {
    if (!slot) return false;
    if (!sponsor.enabled) return false;
    slot.classList.add("live");
    slot.style.display = "";
    slot.innerHTML = "";
    slot.setAttribute("data-remote-sponsor", "1");
    var a = document.createElement("a");
    a.href = sponsor.linkUrl;
    a.target = "_blank"; a.rel = "noopener sponsored";
    var img = document.createElement("img");
    img.src = sponsor.imageUrl; img.alt = sponsor.alt;
    img.style.maxWidth = "100%"; img.style.maxHeight = "90px";
    img.style.display = "block"; img.style.margin = "0 auto";
    a.appendChild(img);
    slot.appendChild(a);
    return true;
  }

  function applyAds(cfg) {
    // Web AdSense ID/flag remote thi; app ma native strip sponsor
    // hoy to santay, jethi be banner bhega na thay.
    global.TP_ADS = {
      enabled: cfg.ads.enabled,
      publisherId: cfg.ads.publisherId,
      slots: cfg.ads.slots,
      sponsor: cfg.ads.sponsorTop
    };
    var topShown = sponsorInto(
      document.querySelector('[data-ad-position="topBanner"]'),
      cfg.ads.sponsorTop);
    var bottomShown = sponsorInto(
      document.querySelector('[data-ad-position="bottom"]'),
      cfg.ads.sponsorBottom);
    try {
      if (global.AndroidBridge && global.AndroidBridge.setAdConfig) {
        global.AndroidBridge.setAdConfig(JSON.stringify(cfg.ads.admob || {}));
      }
    } catch (e) { /* ignore */ }
    if (inApp()) {
      document.querySelectorAll(".ad-slot").forEach(function (slot) {
        if (!slot.hasAttribute("data-remote-sponsor")) {
          slot.style.display = "none";
        }
      });
      try {
        if (global.AndroidBridge && global.AndroidBridge.setNativeAdStrips) {
          global.AndroidBridge.setNativeAdStrips(!topShown, !bottomShown);
        }
      } catch (e) { /* ignore */ }
    } else if (global.TPTools && global.TPTools.initAds) {
      global.TPTools.initAds();
    }
  }

  function applyTools(cfg) {
    snapshotOrder();
    var hidden = {};
    cfg.tools.hidden.forEach(function (slug) { hidden[slug] = true; });
    Object.keys(cfg.tools.featureFlags).forEach(function (slug) {
      if (cfg.tools.featureFlags[slug] === false) hidden[slug] = true;
    });
    document.querySelectorAll(".tool-section a.card").forEach(function (card) {
      if (hidden[cardSlug(card)]) {
        card.setAttribute("data-remote-hidden", "1");
        card.style.display = "none";
      }
    });
    // Section pramane card khasedo + section kram.
    var main = document.querySelector("main .wrap") || document.querySelector("main");
    cfg.tools.sections.forEach(function (sectionCfg) {
      var section = document.getElementById(sectionCfg.id);
      if (!section) return;
      var grid = section.querySelector(".grid");
      if (!grid) return;
      sectionCfg.tools.forEach(function (slug) {
        var card = document.querySelector(
          '.tool-section a.card[href="' + slug + '.html"]');
        if (card) grid.appendChild(card);
      });
      if (main) {
        var anchor = main.querySelector(".reminder-card");
        if (anchor) main.insertBefore(section, anchor);
        else main.appendChild(section);
      }
    });
    // Ek section ni andar kram.
    if (cfg.tools.order.length) {
      var rank = {};
      cfg.tools.order.forEach(function (slug, i) { rank[slug] = i; });
      document.querySelectorAll(".tool-section .grid").forEach(function (grid) {
        Array.prototype.slice.call(grid.querySelectorAll("a.card"))
          .sort(function (a, b) {
            var ra = rank[cardSlug(a)], rb = rank[cardSlug(b)];
            return (ra === undefined ? 999 : ra) - (rb === undefined ? 999 : rb);
          })
          .forEach(function (card) { grid.appendChild(card); });
      });
    }
    // Nava remote tool card.
    cfg.newTools.forEach(function (tool) {
      if (!tool.enabled || hidden[tool.id]) return;
      var section = document.getElementById(tool.section) ||
        document.querySelector(".tool-section");
      if (!section) return;
      var grid = section.querySelector(".grid");
      if (!grid) return;
      var card = el("a", "card remote-new-tool");
      card.href = tool.url;
      card.setAttribute("data-remote-tool", tool.id);
      if (tool.tag) card.appendChild(el("span", "tag", tool.tag));
      var icon = el("span", "icon remote-tool-icon", tool.icon);
      icon.setAttribute("aria-hidden", "true");
      card.appendChild(icon);
      card.appendChild(el("h3", "", tool.name));
      if (tool.description) card.appendChild(el("p", "", tool.description));
      grid.appendChild(card);
    });
    // Khali section santado (badha tool hidden hoy to).
    document.querySelectorAll(".tool-section").forEach(function (section) {
      var any = Array.prototype.some.call(
        section.querySelectorAll("a.card"), function (card) {
          return !card.hasAttribute("data-remote-hidden");
        });
      section.style.display = any ? "" : "none";
    });
  }

  function applyNotifications(cfg) {
    cfg.notifications.forEach(function (note) {
      if (!note.enabled) return;
      if (sessionShown["note:" + note.id]) return;
      if (notificationSeen(note.id)) return;
      // Pehla in-app message kharekhar batavo, pachhi j seen mark.
      var toast = el("div", "remote-toast");
      toast.id = "remote-toast-" + note.id.replace(/[^a-z0-9-]/gi, "-");
      var textWrap = el("div", "remote-toast-text");
      textWrap.appendChild(el("strong", "", note.title));
      if (note.body) textWrap.appendChild(el("span", "", note.body));
      toast.appendChild(textWrap);
      if (note.linkUrl) {
        var link = el("a", "remote-announcement-link", "Open");
        link.href = note.linkUrl;
        toast.appendChild(link);
      }
      var close = el("button", "remote-announcement-close", "✕");
      close.type = "button";
      close.setAttribute("aria-label", "Close message");
      close.addEventListener("click", function () { toast.remove(); });
      toast.appendChild(close);
      document.body.appendChild(toast);
      sessionShown["note:" + note.id] = true;
      // Android tray notification (native fetch e post karyu hoy to
      // bridge duplicate rokse). Permission bandh hoy to pan in-app
      // message dekhayu chhe, etle seen mark karvu barabar chhe.
      try {
        if (global.AndroidBridge && global.AndroidBridge.showRemoteNotification) {
          global.AndroidBridge.showRemoteNotification(
            note.id, note.title, note.body);
        }
      } catch (e) { /* in-app message to dekhayu j chhe */ }
      markSeen("note:" + note.id);
    });
  }

  function applyReminderAndLinks(cfg) {
    try {
      if (global.AndroidBridge && global.AndroidBridge.setDailyReminderConfig) {
        global.AndroidBridge.setDailyReminderConfig(
          cfg.dailyReminder.hour, cfg.dailyReminder.minute,
          cfg.dailyReminder.title, cfg.dailyReminder.body);
      }
    } catch (e) { /* ignore */ }
    var reminderText = document.querySelector(".reminder-card p");
    if (reminderText && cfg.dailyReminder.body) {
      reminderText.textContent = cfg.dailyReminder.body;
    }
    document.querySelectorAll('a[href*="instagram.com"]').forEach(function (a) {
      if (cfg.links.instagram) a.href = cfg.links.instagram;
    });
    document.querySelectorAll('a[href*="youtube.com"]').forEach(function (a) {
      if (cfg.links.youtube) a.href = cfg.links.youtube;
    });
  }

  function applyForceUpdate(cfg) {
    if (!inApp()) return;
    var current = num(remoteSettings().appVersionCode, 0);
    try {
      if (global.AndroidBridge && global.AndroidBridge.getAppVersionCode) {
        current = num(global.AndroidBridge.getAppVersionCode(), current);
      }
    } catch (e) { /* ignore */ }
    if (!cfg.minVersionCode || current >= cfg.minVersionCode) return;
    var overlay = el("div", "remote-update-overlay");
    overlay.id = "remote-update";
    var card = el("div", "remote-update-card");
    card.appendChild(el("h3", "", "Update TP Free Tools"));
    card.appendChild(el("p", "", cfg.update.message ||
      "A new version is available. Please update TP Free Tools."));
    if (cfg.update.url) {
      var link = el("a", "btn remote-promo-btn", "Update now");
      link.href = cfg.update.url;
      link.target = "_blank"; link.rel = "noopener";
      card.appendChild(link);
    }
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  }

  function applyConfig(cfg, source) {
    if (source) {
      setStatus({ configVersion: cfg.configVersion, source: source });
    }
    // Native + web banne ek j config ape to farethi apply na karo,
    // nahi to dekhata announcement/toast reset ma uddi jashe.
    var signature = JSON.stringify(cfg);
    if (signature === lastAppliedSignature) { updateStatusElements(); return; }
    lastAppliedSignature = signature;
    resetInjected();
    applyMaintenance(cfg);
    applyAnnouncement(cfg);
    applyPromo(cfg);
    applyTools(cfg);
    applyAds(cfg);
    applyNotifications(cfg);
    applyReminderAndLinks(cfg);
    applyForceUpdate(cfg);
    global.TP_REMOTE_ACTIVE = cfg;
    updateStatusElements();
    document.dispatchEvent(new CustomEvent("tp-remote-config", { detail: cfg }));
  }
  api.applyConfig = applyConfig;

  function cachedConfig(url) {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      return validateConfig(JSON.parse(raw), validateOpts(url));
    } catch (e) { return null; }
  }
  function bundledConfig(url) {
    return validateConfig(remoteSettings().defaultConfig, validateOpts(url));
  }

  function fetchConfigOnce(url, attempt) {
    var controller = typeof AbortController !== "undefined"
      ? new AbortController() : null;
    var timer = controller
      ? setTimeout(function () { controller.abort(); }, 10000) : null;
    var bust = url + (url.indexOf("?") === -1 ? "?" : "&") +
      "t=" + Date.now() + "&a=" + attempt;
    return fetch(bust, {
      cache: "no-store",
      signal: controller ? controller.signal : undefined
    }).then(function (response) {
      if (!response.ok) throw new Error("remote config " + response.status);
      return response.text();
    }).then(function (text) {
      if (text.length > 262144) throw new Error("remote config too large");
      return JSON.parse(text);
    }).then(function (raw) {
      if (timer) clearTimeout(timer);
      return raw;
    }).catch(function (err) {
      if (timer) clearTimeout(timer);
      throw err;
    });
  }

  function applyRawConfig(raw, url, source) {
    var cfg = validateConfig(raw, validateOpts(url));
    if (!cfg) throw new Error("bad remote config");
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(raw)); }
    catch (e) { /* ignore */ }
    applyConfig(cfg, source);
    return cfg;
  }

  /* Native Android fetch nu result (app ma). Page load pehla avi
     gayu hoy to bridge mathi cached config load() ma male chhe. */
  global.__tpNativeRemoteConfig = function (configJson, statusJson) {
    try {
      var st = statusJson ? JSON.parse(statusJson) : {};
      setStatus({
        configVersion: st.configVersion || remoteStatus.configVersion,
        source: "native",
        lastCheckMs: st.lastCheckMs || Date.now(),
        status: st.status || remoteStatus.status
      });
    } catch (e) { /* ignore */ }
    if (!configJson) return;
    try {
      applyRawConfig(JSON.parse(configJson), configUrl(), "native");
    } catch (e) { /* khotu config ignore, bundled chalshe */ }
  };

  function load() {
    var url = configUrl();
    var fallback = cachedConfig(url) || bundledConfig(url);
    if (fallback) applyConfig(fallback, cachedConfig(url) ? "cache" : "bundled");
    // Native cached config (app): tarat apply, pachhi fresh fetch.
    try {
      if (global.AndroidBridge && global.AndroidBridge.getNativeRemoteConfigJson) {
        var nativeJson = global.AndroidBridge.getNativeRemoteConfigJson();
        if (nativeJson) {
          applyRawConfig(JSON.parse(nativeJson), url, "native-cache");
        }
        if (global.AndroidBridge.getRemoteStatusJson) {
          var st = JSON.parse(global.AndroidBridge.getRemoteStatusJson());
          setStatus({
            configVersion: st.configVersion || remoteStatus.configVersion,
            lastCheckMs: st.lastCheckMs || 0,
            status: st.status || remoteStatus.status
          });
        }
      }
    } catch (e) { /* ignore */ }
    updateStatusElements();
    if (!url || typeof fetch === "undefined") return Promise.resolve(fallback);
    var attempt = 0;
    function tryFetch() {
      attempt++;
      return fetchConfigOnce(url, attempt).then(function (raw) {
        var cfg = applyRawConfig(raw, url, "web");
        setStatus({ lastCheckMs: Date.now(),
          status: "OK (config v" + cfg.configVersion + ")" });
        return cfg;
      }).catch(function (err) {
        if (attempt < 3) {
          return new Promise(function (res) {
            setTimeout(res, attempt === 1 ? 1500 : 4000);
          }).then(tryFetch);
        }
        setStatus({ lastCheckMs: Date.now(),
          status: "Failed: " + (err && err.message ? err.message : "network") +
            " (bundled/cache config chale chhe)" });
        return fallback;
      });
    }
    return tryFetch();
  }
  api.load = load;
  api.getStatus = function () { return remoteStatus; };

  document.addEventListener("DOMContentLoaded", function () { load(); });
})(typeof window !== "undefined" ? window : globalThis);
