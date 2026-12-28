/**
 * Admin dashboard served at /admin: one page without a build step or libraries.
 * __NONCE__ is replaced for every request.
 */
import { DASHBOARD_SCRIPT } from './dashboardScript';
import { DASHBOARD_STYLE } from './dashboardStyle';

const REFRESH =
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.4-5.7M20 3v4.5h-4.5"/></svg>';
const LEAVE =
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h8M10 12h10M16.5 8.5L20 12l-3.5 3.5"/></svg>';
const LOGO =
  '<svg viewBox="0 0 34 34" aria-hidden="true"><circle cx="17" cy="17" r="16" fill="#1ed760"/><path d="M14 23.500V11l9-2v11.500" fill="none" stroke="#04140a" stroke-width="2.400" stroke-linecap="round" stroke-linejoin="round"/><circle cx="11.700" cy="23.500" r="2.800" fill="#04140a"/><circle cx="20.700" cy="20.500" r="2.800" fill="#04140a"/></svg>';

export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
<meta name="theme-color" content="#0b0f0e"/>
<title>Sinc admin</title>
<style nonce="__NONCE__">${DASHBOARD_STYLE}</style>
</head>
<body>
<div id="gate">
  <form id="signIn">
    <svg id="gateRecord"></svg>
    <h1>Your side of Sinc</h1>
    <p class="second">Admins find all of this in the app, under Settings, Dashboard. Here you need the admin token.</p>
    <input id="token" class="field" type="password" placeholder="Admin token" aria-label="Admin token" autocomplete="off"/>
    <button id="load" class="button" type="submit">Sign in</button>
    <p id="gateStatus" role="alert"></p>
  </form>
</div>
<div id="app" hidden>
  <nav class="rail" aria-label="Pages">
    <div class="brand">${LOGO}Sinc admin</div>
    <div id="railTabs"></div>
    <div class="space"></div>
    <button class="tab refresh" type="button">${REFRESH}Refresh</button>
    <button class="tab leave" type="button">${LEAVE}Sign out</button>
  </nav>
  <main>
    <div class="head">
      <h1 id="title">Overview</h1>
      <span id="updated" class="second small"></span>
      <button class="round refresh" type="button" aria-label="Refresh">${REFRESH}</button>
      <button class="round leave" type="button" aria-label="Sign out">${LEAVE}</button>
    </div>
    <div id="view"></div>
  </main>
  <nav id="dock" class="dock" aria-label="Pages"></nav>
</div>
<dialog id="sheet" aria-labelledby="sheetTitle"><div id="sheetBody" class="sheet"></div></dialog>
<div id="toast" role="status" popover="manual" hidden></div>
<script nonce="__NONCE__">${DASHBOARD_SCRIPT}</script>
</body>
</html>`;
