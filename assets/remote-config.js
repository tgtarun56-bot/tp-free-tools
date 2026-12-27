/*
 * TP Free Tools — remote control configuration (v1.6)
 * ---------------------------------------------------
 * Aa ek j jagya e URL badlo to app + website banne tya thi
 * remote-config.json leshe. Android ma aaj URL RemoteConfig.java ma
 * pan chhe; banne sarkha rakho.
 *
 * Haju kai live publish thayu nathi: niche no URL planned GitHub Pages
 * path chhe. Jyare Tarun manjuri aape ane website host thay, tya
 * remote-config.json mukta j app update vagar badhu badlai jashe.
 * Tya sudhi app bundled default config thi chalshe (internet vagar pan).
 */
window.TP_REMOTE = {
  configUrl: "https://tgtarun56-bot.github.io/tp-free-tools/remote-config.json",
  trustedHosts: ["tgtarun56-bot.github.io"],
  appVersionCode: 7,

  /* Bundled fallback: remote file na male to aa config chalshe.
     website/remote-config.json ma aaj config chhe (host karva mate). */
  defaultConfig: {
    schemaVersion: 1,
    configVersion: 1,
    announcement: {
      enabled: true,
      id: "welcome-v15",
      title: "Welcome to TP Free Tools 🔥",
      body: "Scan documents, make passport photos, remove backgrounds and use 32 free tools — all in one app!",
      linkUrl: "document-scanner.html",
      linkText: "Try Scanner",
      showOnce: true
    },
    maintenance: { enabled: false, message: "" },
    minVersionCode: 0,
    update: { url: "", message: "A new version is available. Please update TP Free Tools." },
    promo: {
      enabled: false, title: "", body: "", imageUrl: "",
      linkUrl: "", buttonText: "Open"
    },
    ads: {
      enabled: false,
      publisherId: "",
      slots: { topBanner: "", top: "", middle: "", bottom: "" },
      sponsorTop: { enabled: false, imageUrl: "", linkUrl: "", alt: "Sponsor" },
      sponsorBottom: { enabled: false, imageUrl: "", linkUrl: "", alt: "Sponsor" }
    },
    tools: {
      hidden: [],
      featureFlags: {},
      order: [],
      sections: []
    },
    newTools: [
      {
        id: "sample-new-tool",
        enabled: false,
        name: "Sample New Tool",
        icon: "✨",
        section: "daily-tools",
        url: "tool-template.html",
        tag: "NEW",
        description: "Example remote tool. Copy tool-template.html, change it, set enabled true — no app update needed."
      }
    ],
    notifications: [
      {
        id: "welcome-v15-note",
        enabled: true,
        title: "Welcome to TP Free Tools 🔥",
        body: "Scan documents, make passport photos, remove backgrounds and use 32 free tools — all in one app!",
        linkUrl: "document-scanner.html"
      }
    ],
    dailyReminder: {
      title: "TP Free Tools",
      body: "Scan a document, make a passport photo, or print an ID card — free.",
      hour: 10,
      minute: 0
    },
    links: {
      instagram: "https://instagram.com/tarun_parmar_0412",
      youtube: "https://youtube.com/@gj4editing",
      gj4: "https://youtube.com/@gj4editing"
    }
  }
};
