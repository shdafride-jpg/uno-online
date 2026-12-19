# 💰 LastCard! Online — Ad Monetization Setup Guide (Zero Code Editing!)

Your game is now **100% trademark-safe (`LastCard! Online`)** and pre-wired with a **Universal Ad Manager** (`public/ads.js`), dynamic `/ads.txt`, `/robots.txt`, `/sitemap.xml`, and required policy/rules pages (`/how-to-play.html`, `/about.html`, `/privacy.html`).

> **Preview Ad Slots Anytime:** Add `?adpreview=1` to your URL (e.g., `https://uno-online-multiplayer.onrender.com/?adpreview=1`) to see exactly where the Home & Lobby banner ads appear. Real players see zero empty boxes until you activate an ad provider!

---

## Option A: Earn With Google AdSense / H5 Games Ads (On Your Own Domain)

1. **Connect a Custom Domain** (Google AdSense requires a real domain like `lastcard.fun` or `lastcardgame.com`, not `.onrender.com` — usually ~$2–$10/year from Cloudflare Registrar, Namecheap, or Porkbun):
   - In Render Dashboard → your `uno-online-multiplayer` service → **Settings → Custom Domains** → add your domain and update your DNS records.
2. **Apply to Google AdSense** (https://adsense.google.com):
   - Submit your domain. Your site already includes `/how-to-play.html`, `/about.html`, `/privacy.html`, `/robots.txt`, and `/sitemap.xml` to help pass review.
3. **Activate Live Ads in 30 Seconds (No Code Changes!):**
   - In Render Dashboard → **Environment** → add these Environment Variables:
     - `AD_PROVIDER` = `adsense`
     - `ADSENSE_CLIENT` = `ca-pub-XXXXXXXXXXXXXXXX` *(your Google AdSense Publisher ID)*
     - `ADSENSE_BANNER_HOME` = `1234567890` *(your responsive banner Ad Slot ID)*
     - `ADSENSE_BANNER_LOBBY` = `1234567890` *(same or separate banner Ad Slot ID)*
   - Click **Save Changes** (Render restarts automatically):
     - Your `/ads.txt` automatically updates with your Publisher ID!
     - Responsive banners appear on Home & Lobby!
     - If you apply for **Google H5 Games Ads** (`adBreak`), between-round interstitial ads activate automatically with a polite 90-second cooldown!

---

## Option B: Earn Faster via CrazyGames / Game Portals (Zero Domain Needed!)

1. Sign up free at **https://developer.crazygames.com**.
2. Submit **LastCard! Online** — `public/ads.js` ALREADY integrates the official CrazyGames SDK hooks:
   - `CrazyGames.SDK.game.gameplayStart()` / `gameplayStop()` / `happytime()`
   - `CrazyGames.SDK.ad.requestAd('midgame')` cleanly between rounds (automatically muting SFX during ads!)
   - Responsive banner ads in Home & Lobby!
3. CrazyGames brings built-in player traffic and shares ad revenue directly with you.

---

## Scaling Tip When You Get Lots of Players
- Render's Free tier handles testing & ~20–80 concurrent players comfortably.
- Once your ad revenue grows past ~$10/month, upgrading Render to **Starter ($7/mo)** removes the 15-minute sleep delay so players connect instantaneously 24/7!
