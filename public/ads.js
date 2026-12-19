// Universal Plug-and-Play Ad Manager for LastCard! Online
// Supports:
//  1) Google AdSense + Google H5 Games Ads (adBreak / adConfig) via Render env vars
//  2) CrazyGames SDK (gameplayStart / gameplayStop / happytime / midgame ads)
//  3) Clean silent no-op when no ad credentials are configured (zero broken boxes)
//  4) Optional ?adpreview=1 query parameter to preview ad placements safely

const INTERSTITIAL_COOLDOWN_MS = 90_000; // Respectful 90s minimum gap between video ad breaks

class AdManager {
  constructor() {
    this.config = {
      provider: 'none', // 'none' | 'adsense' | 'crazygames'
      adsenseClient: '',
      bannerSlotHome: '',
      bannerSlotLobby: '',
      testMode: false,
    };
    this.initialized = false;
    this.previewMode = new URLSearchParams(window.location.search).get('adpreview') === '1';
    this.lastInterstitialAt = 0;
    this.roundsSinceAd = 0;
    this.crazySdk = null;
    this.soundCtrl = null;
    this.bannersMounted = new Set();
  }

  attachSoundController(soundFX) {
    this.soundCtrl = soundFX;
  }

  async init() {
    if (this.initialized) return;
    this.initialized = true;

    try {
      const res = await fetch('/api/ad-config');
      if (res.ok) {
        const data = await res.json();
        if (data && data.ok) {
          this.config = { ...this.config, ...data.config };
        }
      }
    } catch {}

    // Auto-detect CrazyGames Portal environment first
    if (window.CrazyGames && window.CrazyGames.SDK) {
      this.config.provider = 'crazygames';
      this.crazySdk = window.CrazyGames.SDK;
      try {
        if (this.crazySdk.init) await this.crazySdk.init();
      } catch {}
      this.renderBanners();
      return;
    }

    // Load Google AdSense + H5 Games Ads when ADSENSE_CLIENT is configured
    if (this.config.adsenseClient && this.config.provider !== 'none') {
      this.config.provider = 'adsense';
      this.loadGoogleAdSense(this.config.adsenseClient, this.config.testMode);
      this.renderBanners();
      return;
    }

    // Developer visual preview (?adpreview=1)
    if (this.previewMode) {
      this.renderPreviewBanners();
    }
  }

  loadGoogleAdSense(clientId, testMode = false) {
    if (document.querySelector('script[data-lc-adsense]')) return;

    window.adsbygoogle = window.adsbygoogle || [];
    window.adBreak =
      window.adBreak ||
      function (o) {
        window.adsbygoogle.push(o);
      };
    window.adConfig =
      window.adConfig ||
      function (o) {
        window.adsbygoogle.push(o);
      };

    const script = document.createElement('script');
    script.async = true;
    script.dataset.lcAdsense = '1';
    script.crossOrigin = 'anonymous';
    script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(clientId)}`;
    if (testMode) {
      script.dataset.adbreakTest = 'on';
    }
    script.onload = () => {
      try {
        window.adConfig({
          preloadAdBreaks: 'on',
          sound: this.soundCtrl?.muted ? 'off' : 'on',
        });
      } catch {}
      this.mountAdSenseSlots();
    };
    document.head.appendChild(script);
  }

  renderBanners() {
    if (this.config.provider === 'adsense') {
      this.mountAdSenseSlots();
    } else if (this.config.provider === 'crazygames' && this.crazySdk?.banner) {
      this.mountCrazyBanner('ad-slot-home');
      this.mountCrazyBanner('ad-slot-lobby');
    }
  }

  mountAdSenseSlots() {
    const slots = [
      { id: 'ad-slot-home', slotId: this.config.bannerSlotHome },
      { id: 'ad-slot-lobby', slotId: this.config.bannerSlotLobby || this.config.bannerSlotHome },
    ];
    for (const item of slots) {
      if (!item.slotId || this.bannersMounted.has(item.id)) continue;
      const container = document.getElementById(item.id);
      if (!container) continue;

      container.classList.remove('hidden');
      container.innerHTML = `
        <span class="ad-disclosure-label">Advertisement</span>
        <ins class="adsbygoogle lc-banner-ins"
             style="display:block;width:100%;max-width:728px;height:60px;"
             data-ad-client="${this.config.adsenseClient}"
             data-ad-slot="${item.slotId}"
             data-ad-format="horizontal"
             data-full-width-responsive="true"></ins>
      `;
      try {
        (window.adsbygoogle = window.adsbygoogle || []).push({});
        this.bannersMounted.add(item.id);
      } catch {}
    }
  }

  mountCrazyBanner(containerId) {
    const container = document.getElementById(containerId);
    if (!container || this.bannersMounted.has(containerId)) return;
    container.classList.remove('hidden');
    container.innerHTML = `<span class="ad-disclosure-label">Advertisement</span><div id="${containerId}-cg" class="cg-banner-inner"></div>`;
    try {
      this.crazySdk.banner.requestResponsiveBanner(`${containerId}-cg`);
      this.bannersMounted.add(containerId);
    } catch {}
  }

  renderPreviewBanners() {
    for (const id of ['ad-slot-home', 'ad-slot-lobby']) {
      const container = document.getElementById(id);
      if (!container) continue;
      container.classList.remove('hidden');
      container.innerHTML = `
        <span class="ad-disclosure-label">Advertisement (Preview Mode)</span>
        <div class="ad-preview-box">Responsive Ad Banner Slot — 728×90 Desktop / 320×50 Mobile</div>
      `;
    }
  }

  // ---------- Game Lifecycle Hooks (CrazyGames + Google H5 Ads) ----------
  notifyGameplayStart() {
    try {
      this.crazySdk?.game?.gameplayStart();
    } catch {}
  }

  notifyGameplayStop() {
    try {
      this.crazySdk?.game?.gameplayStop();
    } catch {}
  }

  notifyHappyTime() {
    try {
      this.crazySdk?.game?.happytime();
    } catch {}
  }

  // Called ONLY between rounds (e.g. clicking Play Next Round on Victory Modal)
  async requestBetweenRoundAd() {
    this.roundsSinceAd += 1;
    const now = Date.now();
    const cooldownPassed = now - this.lastInterstitialAt >= INTERSTITIAL_COOLDOWN_MS;
    if (!cooldownPassed && this.roundsSinceAd < 2) {
      return;
    }

    const wasMuted = Boolean(this.soundCtrl?.muted);
    const muteForAd = () => {
      if (this.soundCtrl && !wasMuted) this.soundCtrl.muted = true;
    };
    const restoreAfterAd = () => {
      if (this.soundCtrl) this.soundCtrl.muted = wasMuted;
    };

    // 1) CrazyGames Midgame Video Ad
    if (this.config.provider === 'crazygames' && this.crazySdk?.ad?.requestAd) {
      this.lastInterstitialAt = now;
      this.roundsSinceAd = 0;
      return new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          restoreAfterAd();
          resolve();
        };
        try {
          this.crazySdk.ad.requestAd('midgame', {
            adStarted: () => muteForAd(),
            adFinished: () => done(),
            adError: () => done(),
          });
          setTimeout(done, 12000);
        } catch {
          done();
        }
      });
    }

    // 2) Google H5 Games Interstitial Ad (adBreak)
    if (this.config.provider === 'adsense' && typeof window.adBreak === 'function') {
      this.lastInterstitialAt = now;
      this.roundsSinceAd = 0;
      return new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          restoreAfterAd();
          resolve();
        };
        try {
          window.adBreak({
            type: 'next',
            name: 'between-rounds',
            beforeAd: () => muteForAd(),
            afterAd: () => restoreAfterAd(),
            adBreakDone: () => done(),
          });
          setTimeout(done, 4000);
        } catch {
          done();
        }
      });
    }
  }
}

export const adManager = new AdManager();
