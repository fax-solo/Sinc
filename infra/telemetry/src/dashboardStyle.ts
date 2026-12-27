/** The look of the app (apps/mobile/src/ui/theme.ts) for the dashboard. */
export const DASHBOARD_STYLE = String.raw`
:root {
  color-scheme: dark;
  --bg: #0b0f0e; --raised: #121817; --card: #1b2321;
  --accent: #1ed760; --bright: #43e58b; --soft: rgba(30, 215, 96, 0.14); --on-accent: #04140a;
  --text: #fff; --second: #b3bdb8; --muted: #85918a;
  --glass: rgba(255, 255, 255, 0.07); --glass-strong: rgba(255, 255, 255, 0.11);
  --line: rgba(255, 255, 255, 0.08);
  --bad: #ff7079; --bad-soft: rgba(255, 91, 101, 0.14);
  --side: max(20px, env(safe-area-inset-left), env(safe-area-inset-right));
}
* { box-sizing: border-box; min-width: 0; }
[hidden] { display: none !important; }
html { background: var(--bg); -webkit-text-size-adjust: 100%; scrollbar-gutter: stable; scrollbar-color: #3a4541 transparent; }
html:has(dialog[open]) { overflow: hidden; }
body {
  margin: 0; min-height: 100vh; min-height: 100dvh; color: var(--text); background: var(--bg);
  font: 15px/1.45 Roboto, system-ui, -apple-system, "Segoe UI", sans-serif;
  -webkit-tap-highlight-color: transparent; overflow-x: hidden;
}
body::before {
  content: ""; position: absolute; inset: 0 0 auto; height: 520px; pointer-events: none;
  background:
    radial-gradient(90% 100% at 12% 0%, rgba(30, 215, 96, 0.30), transparent 62%),
    radial-gradient(70% 80% at 96% 0%, rgba(20, 120, 110, 0.26), transparent 60%);
}
h1, h2, h3, p, dl, dd, ol, ul { margin: 0; padding: 0; }
ol, ul { list-style: none; }
button, input, select { font: inherit; color: inherit; }
button { border: 0; background: none; cursor: pointer; padding: 0; }
button:disabled { opacity: 0.45; cursor: default; }
:focus-visible { outline: 2px solid var(--bright); outline-offset: 2px; }
svg.icon { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; flex: none; }
.second { color: var(--second); }
.small { font-size: 13px; }
.num { font-variant-numeric: tabular-nums; }

/* Sign in */
#gate { position: relative; min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: 32px var(--side); }
#gate form { width: min(100%, 360px); display: grid; gap: 14px; }
#gate .record { width: 168px; margin-bottom: 10px; }
#gate h1 { font-size: 34px; line-height: 1.08; font-weight: 900; letter-spacing: -1.1px; }
#gate input { margin-top: 8px; }
#gateStatus { min-height: 20px; color: var(--bad); font-size: 14px; }
.field {
  width: 100%; height: 52px; border-radius: 16px; border: 1px solid transparent;
  background: var(--glass-strong); padding: 0 16px; font-size: 16px; outline: 0;
}
.field::placeholder { color: var(--muted); }
.field:focus { border-color: var(--accent); }
.button {
  min-height: 50px; padding: 0 22px; border-radius: 999px; background: var(--accent); color: var(--on-accent);
  font-size: 16px; font-weight: 800; display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  transition: transform .16s ease;
}
.button:active { transform: scale(.96); }
.button.quiet { background: var(--glass-strong); color: var(--text); }
.button.danger { background: var(--bad-soft); color: var(--bad); }

/* Frame */
#app { position: relative; }
.rail { display: none; }
.dock {
  position: fixed; z-index: 5; inset: auto 0 0; display: flex; background: var(--bg);
  padding: 0 12px env(safe-area-inset-bottom); border-top: 1px solid var(--line);
}
.tab { flex: 1; min-height: 60px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; color: var(--muted); font-size: 12px; font-weight: 500; }
.tab[aria-current] { color: var(--accent); font-weight: 700; }
.tab[aria-current] svg { fill: rgba(30, 215, 96, 0.22); }
main { padding: 14px var(--side) calc(96px + env(safe-area-inset-bottom)); max-width: 1240px; margin: 0 auto; }
.head { display: flex; align-items: center; gap: 10px; min-height: 48px; margin-bottom: 14px; }
.head h1 { flex: 1; font-size: 30px; line-height: 1.1; font-weight: 900; letter-spacing: -1px; }
.round { width: 44px; height: 44px; border-radius: 50%; background: var(--glass-strong); display: grid; place-items: center; flex: none; transition: transform .16s ease; }
.round:active { transform: scale(.92); }
.busy svg { animation: turn 0.9s linear infinite; }
@keyframes turn { to { transform: rotate(360deg); } }
.view { animation: rise .34s cubic-bezier(.2, .8, .2, 1); }
@keyframes rise { from { opacity: 0; transform: translateY(12px); } }

/* Overview */
.hero { display: grid; gap: 18px; margin-bottom: 26px; }
.record { width: min(62vw, 236px); aspect-ratio: 1; display: block; }
.record .shine { transform-origin: 120px 120px; animation: turn 14s linear infinite; }
.record .arc { transition: stroke-dashoffset .9s cubic-bezier(.2, .8, .2, 1); }
.hero .hello { color: var(--bright); font-weight: 700; }
.hero h2 { font-size: 30px; line-height: 1.1; font-weight: 900; letter-spacing: -1px; margin-top: 2px; text-wrap: balance; }
.hero p.second { margin-top: 8px; max-width: 46ch; }
.tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-bottom: 30px; }
.tile { background: var(--glass); border-radius: 20px; padding: 15px 16px; text-align: left; }
.tile b { display: block; font-size: 30px; line-height: 1.15; font-weight: 900; letter-spacing: -1px; }
.tile span { display: block; }
.tile .small { margin-top: 3px; line-height: 1.35; }
.up { color: var(--bright); }
section { margin-bottom: 30px; }
section > h2, .bar-head h2 { font-size: 20px; line-height: 25px; font-weight: 900; letter-spacing: -0.5px; }
section > h2 { margin-bottom: 12px; }
.pane { background: var(--glass); border-radius: 22px; padding: 16px; }
.bar-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
.chips { display: flex; gap: 8px; overflow-x: auto; scrollbar-width: none; margin-inline: calc(-1 * var(--side)); padding-inline: var(--side); }
.chips::-webkit-scrollbar { display: none; }
.pane .chips { margin-inline: -16px; padding-inline: 16px; }
.chip { flex: none; min-height: 38px; padding: 0 15px; border-radius: 999px; background: var(--glass-strong); font-size: 14px; font-weight: 700; color: var(--text); white-space: nowrap; }
.chip[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); }
.chart-total { font-size: 15px; margin: 14px 0 8px; }
.chart-total b { color: var(--text); font-size: 30px; font-weight: 900; letter-spacing: -1px; margin-right: 6px; }
.plot { position: relative; height: 210px; touch-action: pan-y; }
.plot svg { display: block; width: 100%; height: 100%; }
.plot text { fill: var(--muted); font-size: 12px; }
.tip { position: absolute; top: 0; padding: 7px 11px; border-radius: 12px; background: #2a3531; pointer-events: none; font-size: 13px; line-height: 1.3; white-space: nowrap; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4); }
.tip b { display: block; font-size: 16px; }
details { margin-top: 10px; }
summary { cursor: pointer; color: var(--second); font-size: 13px; font-weight: 600; min-height: 32px; display: flex; align-items: center; }
.numbers { max-height: 240px; overflow: auto; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
td, th { text-align: left; padding: 7px 0; border-bottom: 1px solid var(--line); font-weight: 400; }
td:last-child, th:last-child { text-align: right; }
.trio { display: grid; gap: 30px; }
.trio section { margin: 0; }
.trio .pane { padding: 8px 6px; }
.meter { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 7px 12px; width: 100%; text-align: left; padding: 9px 10px; border-radius: 14px; }
button.meter:hover { background: var(--glass); }
.meter .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.meter .track { grid-column: 1 / -1; height: 6px; border-radius: 0 4px 4px 0; background: var(--glass-strong); }
.meter .fill { display: block; height: 100%; min-width: 3px; border-radius: 0 4px 4px 0; background: var(--accent); }
.empty { padding: 22px 14px; color: var(--second); text-align: center; }
.below { display: grid; gap: 30px; }

/* Lists */
.tools { display: grid; gap: 12px; margin-bottom: 16px; }
.search { position: relative; }
.search svg { position: absolute; left: 15px; top: 15px; color: var(--muted); pointer-events: none; }
.search .field { padding-left: 48px; border-radius: 999px; }
.list { background: var(--glass); border-radius: 22px; padding: 6px 0; overflow: hidden; }
.row { width: 100%; min-height: 64px; padding: 10px 14px; display: flex; align-items: center; gap: 12px; text-align: left; }
button.row:hover, button.row:active { background: var(--glass); }
.row .who { flex: 1; }
.row .who b, .row .who span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row .who b { font-size: 16px; font-weight: 700; }
.row .fact { display: none; }
.row > svg.icon:last-child { width: 17px; height: 17px; color: var(--muted); }
.face { width: 42px; height: 42px; border-radius: 50%; display: grid; place-items: center; flex: none; background: var(--glass-strong); font-weight: 800; font-size: 17px; }
.face.square { border-radius: 12px; }
.face.on { background: var(--soft); color: var(--bright); }
.pill { flex: none; display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; background: var(--glass-strong); }
.pill svg { width: 13px; height: 13px; stroke-width: 2.4; }
.pill.bad { background: var(--bad-soft); color: var(--bad); }
.pill.good { background: var(--soft); color: var(--bright); }
.more { width: 100%; margin-top: 12px; }

/* Sheet */
dialog {
  color: var(--text); background: var(--raised); border: 0; padding: 0; margin: auto auto 0; width: 100%; max-width: 640px;
  max-height: 88vh; max-height: 88dvh; border-radius: 28px 28px 0 0; overflow: auto; overscroll-behavior: contain;
}
dialog[open] { animation: up .28s cubic-bezier(.2, .8, .2, 1); }
@keyframes up { from { transform: translateY(40px); opacity: 0; } }
dialog::backdrop { background: rgba(0, 0, 0, 0.62); }
.sheet { padding: 18px 20px calc(24px + env(safe-area-inset-bottom)); display: grid; gap: 20px; }
.sheet header { display: flex; align-items: center; gap: 14px; }
.sheet header .face { width: 58px; height: 58px; font-size: 23px; }
.sheet header div { flex: 1; }
.sheet h2 { font-size: 23px; line-height: 1.15; font-weight: 900; letter-spacing: -0.6px; overflow-wrap: anywhere; }
.sheet h3 { font-size: 16px; font-weight: 800; margin-bottom: 8px; }
.facts { background: var(--glass); border-radius: 18px; padding: 4px 16px; }
.facts div { display: flex; justify-content: space-between; gap: 18px; padding: 10px 0; border-bottom: 1px solid var(--line); }
.facts div:last-child { border: 0; }
.facts dt { color: var(--second); flex: none; }
.facts dd { text-align: right; font-weight: 600; overflow-wrap: anywhere; }
.facts button { color: var(--bright); font-weight: 700; }
.events li { display: flex; gap: 10px; align-items: baseline; padding: 6px 0; }
.events li::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); flex: none; }
.events time { margin-left: auto; color: var(--second); font-size: 13px; text-align: right; }
.actions { display: flex; flex-wrap: wrap; gap: 10px; }
.actions .button { flex: 1 1 140px; }
.ask { display: grid; gap: 14px; }
.ask .chips { margin-inline: -20px; padding-inline: 20px; }

#toast {
  position: fixed; z-index: 9; left: 50%; bottom: calc(84px + env(safe-area-inset-bottom)); transform: translateX(-50%);
  max-width: calc(100vw - 32px); width: max-content; padding: 12px 18px; border-radius: 999px; background: #2a3531; font-weight: 600; font-size: 14px;
  border: 0; margin: 0; top: auto; right: auto; color: var(--text); box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
}
.foot { color: var(--muted); font-size: 13px; max-width: 70ch; }

@media (min-width: 700px) {
  .hero { grid-template-columns: 236px minmax(0, 1fr); align-items: center; gap: 30px; }
  .hero h2 { font-size: 40px; letter-spacing: -1.5px; }
  .tiles { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .trio { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; margin-bottom: 30px; }
  .trio section { display: flex; flex-direction: column; }
  .trio .pane { flex: 1; }
  .tools { grid-template-columns: minmax(0, 360px) minmax(0, 1fr); align-items: center; }
  .tools .chips { margin: 0; padding: 3px; }
}
@media (min-width: 960px) {
  #app { display: grid; grid-template-columns: 232px minmax(0, 1fr); }
  .dock, .head .round { display: none; }
  .rail { position: sticky; top: 0; height: 100vh; display: flex; flex-direction: column; gap: 4px; padding: 26px 14px 20px; }
  .brand { display: flex; align-items: center; gap: 10px; padding: 0 12px 22px; font-size: 22px; font-weight: 900; letter-spacing: -0.7px; }
  .brand svg { width: 34px; height: 34px; }
  .rail .tab { width: 100%; flex: none; flex-direction: row; justify-content: flex-start; gap: 14px; min-height: 48px; padding: 0 14px; border-radius: 14px; font-size: 15px; font-weight: 600; color: var(--second); }
  .rail .tab:hover { color: var(--text); }
  .rail .tab[aria-current] { background: var(--glass-strong); color: var(--text); }
  .rail .tab[aria-current] svg { color: var(--accent); }
  .rail .space { flex: 1; }
  main { padding: 26px 40px 60px 26px; width: 100%; }
  .row .fact { display: block; width: 108px; flex: none; font-size: 14px; color: var(--second); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row .fact.wide { width: 170px; }
  .row .state { width: 92px; flex: none; }
  .plot { height: 260px; }
  .below { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; }
  dialog { margin: 0 0 0 auto; height: 100vh; max-height: none; width: 440px; border-radius: 28px 0 0 28px; }
  @keyframes up { from { transform: translateX(60px); opacity: 0; } }
  .sheet { padding: 26px 24px; }
  .ask .chips { margin-inline: -24px; padding-inline: 24px; }
  #toast { bottom: 28px; }
}
@media (min-width: 1160px) { main { padding-inline: 40px; } }
@media (prefers-reduced-motion: reduce) { *, *::before { animation: none !important; transition: none !important; } }
`;
