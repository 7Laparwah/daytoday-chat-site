# DayToDay Chat Site

Clean Gemini-style Chat + PIN-locked synced Entries sidebar linked with the DayToDay Wallet Android app (`daytoday-e6646`).

## Features
- Open AI Chat (entries, wallet balance, party dues, general & live search questions)
- Side Entries panel locked behind a 4-digit PIN (auto-locks on every page refresh)
- Edit & Delete synced entries directly from the site
- Dark & Light theme + 3-line slide-out Menu Drawer

## Option 1: GitHub Pages (Static Hosting)
1. Upload all files (`index.html`, `styles.css`, `app.js`, `config.js`, `.gitignore`, `README.md`) to a GitHub repository.
2. Go to **Settings -> Pages -> Build and deployment -> Deploy from a branch** (`main` / `/ (root)`).
3. Open your live `https://<username>.github.io/<repo>/` link, open **3-line Menu -> Gemini AI Key** to set your key once (saved in browser localStorage) and **Link App Account** to sync with your DayToDay APK.

## Option 2: Run Locally with Node.js (Automatic `.env` Gemini Proxy)
```bash
node server.js
```
Open `http://localhost:8090` (or double-click `START_SITE.bat`).
