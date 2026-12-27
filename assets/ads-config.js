/*
 * TP Free Tools — Google AdSense configuration (website ads)
 * ------------------------------------------------------------
 * Ads are DISABLED by default. This test build contains no real ad code
 * and makes no requests to Google.
 *
 * When Tarun's own AdSense account is approved for his own domain:
 *   1. Set "enabled" to true.
 *   2. Paste his real publisher ID, e.g. "ca-pub-1234567890123456".
 *   3. Paste the ad unit (slot) ID for each position below.
 *   4. Put the matching line in ads.txt at the domain root
 *      (see ads.txt.example) and keep the Privacy Policy page live.
 * Never click your own ads — Google can close the account for that.
 */
window.TP_ADS = {
  enabled: false,
  publisherId: "",           // <-- real AdSense publisher ID goes here later
  slots: {
    topBanner: "",           // <-- ad unit ID: top banner below header
    top: "",                 // <-- ad unit ID: below the page title
    middle: "",              // <-- ad unit ID: in-content, between tool and article
    bottom: ""               // <-- ad unit ID: footer slot, above brand bar
  },
  // Direct sponsor banner (Tarun's own sold ad) for the TOP slot, usable
  // before Google approval. Disabled by default. To use later: set
  // enabled true, paste a banner image URL (about 728x90 or 320x50)
  // and the link it should open. No rebuild needed for the website.
  sponsor: {
    enabled: false,
    imageUrl: "",            // <-- sponsor banner image URL
    linkUrl: "",             // <-- where the banner opens
    alt: "Sponsor"
  }
};
