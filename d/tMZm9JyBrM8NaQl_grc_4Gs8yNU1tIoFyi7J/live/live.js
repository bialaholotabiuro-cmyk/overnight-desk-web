/* Desk LIVE (PAPER) – read-only dashboard. Public Bybit data only. No keys, no orders. */
(() => {
'use strict';
const REST = 'https://api.bybit.com';
const WSURL = 'wss://stream.bybit.com/v5/public/linear';
const DESK_URL = new URLSearchParams(location.search).get('desk') || 'desk.json';
const SYMS = ['BTCUSDT','ETHUSDT','SOLUSDT','1000PEPEUSDT','ALGOUSDT','DOGEUSDT','ENAUSDT','STRKUSDT','SUIUSDT','XRPUSDT','ZECUSDT','ZETAUSDT'];
const S1 = ['BTCUSDT','ETHUSDT','SOLUSDT'];
const TFS = {'1m':{iv:'1',sec:60},'5m':{iv:'5',sec:300},'15m':{iv:'15',sec:900},'1h':{iv:'60',sec:3600},'4h':{iv:'240',sec:14400}};
const WARSAW = 'Europe/Warsaw';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fT = new Intl.DateTimeFormat('pl-PL',{timeZone:WARSAW,hour:'2-digit',minute:'2-digit',hour12:false});
const fTS = new Intl.DateTimeFormat('pl-PL',{timeZone:WARSAW,hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
const fD = new Intl.DateTimeFormat('pl-PL',{timeZone:WARSAW,day:'2-digit',month:'2-digit'});
const fDT = new Intl.DateTimeFormat('pl-PL',{timeZone:WARSAW,day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});

const st = {
  sym: localStorage.getItem('dl_sym') || 'BTCUSDT', tf: localStorage.getItem('dl_tf') || '15m',
  store: {}, tick: {}, prec: {}, tickers: {}, gen: 0, desk: null, deskAt: 0,
  ovl: JSON.parse(localStorage.getItem('dl_ovl') || '{"vwap":1,"ema9":1,"ema20":1,"ema50":1,"sr":1,"pat":1}'),
  buckets: new Map(), feed: [], feedKeys: new Set(), lastMsg: 0, lastClosed1m: 0, wsOk: false,
};
if (!SYMS.includes(st.sym)) st.sym = 'BTCUSDT';
if (!TFS[st.tf]) st.tf = '15m';

// ---------- formatting
const prec = () => st.prec[st.sym] ?? 2;
const fp = (x, p) => (x == null || isNaN(x)) ? '—' : Number(x).toLocaleString('pl-PL',{minimumFractionDigits:p ?? prec(),maximumFractionDigits:p ?? prec()});
const short = s => s.replace('USDT','').replace('1000','');
const sgn = (x, d=2) => (x>=0?'+':'−') + Math.abs(x).toFixed(d);
const pct = (a,b) => ((a-b)/b*100);

// ---------- REST
async function jget(url) { const r = await fetch(url, {cache:'no-store'}); if (!r.ok) throw new Error(r.status); return r.json(); }
async function klines(sym, iv, total) {
  let out = [], end = null;
  while (out.length < total) {
    const lim = Math.min(1000, total - out.length);
    const j = await jget(`${REST}/v5/market/kline?category=linear&symbol=${sym}&interval=${iv}&limit=${lim}` + (end ? `&end=${end}` : ''));
    const l = j.result.list; if (!l || !l.length) break;
    out = out.concat(l); end = Number(l[l.length-1][0]) - 1;
    if (l.length < lim) break;
  }
  return out.reverse().map(k => ({time: Number(k[0])/1000, open:+k[1], high:+k[2], low:+k[3], close:+k[4], volume:+k[5]}));
}
async function loadPrec(sym) {
  if (st.prec[sym] != null) return;
  try {
    const j = await jget(`${REST}/v5/market/instruments-info?category=linear&symbol=${sym}`);
    const ts = j.result.list[0].priceFilter.tickSize; st.tick[sym] = +ts;
    st.prec[sym] = (ts.split('.')[1] || '').length;
  } catch { st.prec[sym] = 2; st.tick[sym] = 0.01; }
}
async function seedTrades(sym, gen) {
  try {
    const j = await jget(`${REST}/v5/market/recent-trade?category=linear&symbol=${sym}&limit=1000`);
    if (gen !== st.gen) return;
    for (const t of j.result.list) addTrade(+t.time, t.side, +t.size);
  } catch {}
}

// ---------- indicators
function ema(vals, n) { const k = 2/(n+1); const o = new Array(vals.length); let e = null;
  for (let i=0;i<vals.length;i++){ e = e==null ? vals[i] : vals[i]*k + e*(1-k); o[i] = i < n-1 ? null : e; } return o; }
function vwapSeries(c, sec) {
  const o = []; let key = null, pv = 0, v = 0;
  for (const x of c) {
    const d = x.time/86400;
    const k = sec >= 14400 ? Math.floor((d+3)/7) : Math.floor(d);   // 4h: weekly anchor (Mon), else daily anchor (00:00 UTC)
    if (k !== key) { key = k; pv = 0; v = 0; }
    const tp = (x.high+x.low+x.close)/3; pv += tp*x.volume; v += x.volume;
    o.push(v > 0 ? pv/v : null);
  }
  return o;
}
function avgRange(a, i, n=14) { let s=0,m=0; for (let j=Math.max(0,i-n);j<i;j++){ s+=a[j].high-a[j].low; m++; } return m ? s/m : 0; }
function pat(a, i) {
  const c = a[i], p = a[i-1]; if (!c || !p) return [];
  const res = [], body = Math.abs(c.close-c.open), pb = Math.abs(p.close-p.open), rng = c.high-c.low, ar = avgRange(a,i);
  const cu = c.close>c.open, pu = p.close>p.open;
  if (body >= 0.6*ar && body > pb) {
    if (cu && !pu && c.close >= p.open && c.open <= p.close) res.push('ENG_UP');
    if (!cu && pu && c.close <= p.open && c.open >= p.close) res.push('ENG_DN');
  }
  if (ar > 0 && rng > 0 && rng < 0.5*ar) res.push('TIGHT');
  const up = c.high - Math.max(c.open,c.close), lo = Math.min(c.open,c.close) - c.low;
  if (rng > 0 && rng >= 0.8*ar) {
    if (up/rng >= 0.6 && up >= 2*body) res.push('REJ_UP');
    if (lo/rng >= 0.6 && lo >= 2*body) res.push('REJ_DN');
  }
  return res;
}
function pivots(a, L=4) {
  const hi = [], lo = [], n = a.length, from = Math.max(L, n-400);
  for (let i=from;i<n-L;i++) {
    let h=true,l=true;
    for (let j=1;j<=L;j++){ if (a[i-j].high>=a[i].high||a[i+j].high>a[i].high) h=false; if (a[i-j].low<=a[i].low||a[i+j].low<a[i].low) l=false; }
    if (h) hi.push(a[i].high); if (l) lo.push(a[i].low);
  }
  return {hi, lo};
}
function levels(a, price) {
  const {hi, lo} = pivots(a), eps = price*0.0002;
  const R = hi.filter(x => x > price+eps).sort((x,y)=>x-y), S = lo.filter(x => x < price-eps).sort((x,y)=>y-x);
  const dd = arr => { const o=[]; for (const x of arr) if (!o.some(y => Math.abs(y-x)/x < 0.0006)) o.push(x); return o; };
  return {R: dd(R).slice(0,2), S: dd(S).slice(0,2)};
}
function enrich(c, sec) {
  return {c, vw: vwapSeries(c, sec), e9: ema(c.map(x=>x.close), 9), e20: ema(c.map(x=>x.close), 20), e50: ema(c.map(x=>x.close), 50)};
}

// ---------- chart
let chart, cs, vol, lines = {}, plines = [], srLines = [], posLines = [], chartReady = false;
function initChart() {
  const el = $('chart');
  chart = LightweightCharts.createChart(el, {
    width: el.clientWidth, height: el.clientHeight,
    layout: {background:{type:'solid', color:'#131722'}, textColor:'#8b94a8', fontSize: 11},
    grid: {vertLines:{color:'#1a2030'}, horzLines:{color:'#1a2030'}},
    rightPriceScale: {borderColor:'#222836', scaleMargins:{top:0.06, bottom:0.2}},
    timeScale: {borderColor:'#222836', timeVisible:true, secondsVisible:false, rightOffset:6,
      tickMarkFormatter: (t, type) => { const d = new Date(t*1000); return type < 3 ? fD.format(d) : fT.format(d); }},
    localization: {timeFormatter: t => fDT.format(new Date(t*1000))},
    crosshair: {mode: 0},
    handleScroll: {vertTouchDrag:false}, handleScale: {axisPressedMouseMove:true},
  });
  cs = chart.addCandlestickSeries({upColor:'#26c281', downColor:'#f6465d', borderUpColor:'#26c281', borderDownColor:'#f6465d', wickUpColor:'#26c281', wickDownColor:'#f6465d'});
  vol = chart.addHistogramSeries({priceFormat:{type:'volume'}, priceScaleId:'vol', lastValueVisible:false, priceLineVisible:false});
  chart.priceScale('vol').applyOptions({scaleMargins:{top:0.82, bottom:0}});
  const L = (color, w=1) => chart.addLineSeries({color, lineWidth:w, lastValueVisible:false, priceLineVisible:false, crosshairMarkerVisible:false});
  lines = {vwap:L('#f5c542',2), ema9:L('#35d0e6'), ema20:L('#b07cff'), ema50:L('#ff8a3d')};
  new ResizeObserver(() => chart.applyOptions({width: el.clientWidth, height: el.clientHeight})).observe(el);
  chartReady = true;
}
function setPrec() {
  const p = prec(), mm = st.tick[st.sym] || Math.pow(10,-p);
  cs.applyOptions({priceFormat:{type:'price', precision:p, minMove:mm}});
}
function drawAll(full) {
  if (!chartReady) return;
  const c = st.store[st.tf]; if (!c || !c.length) return;
  const sec = TFS[st.tf].sec, E = enrich(c, sec);
  st.E = E;
  if (full) {
    cs.setData(c);
    vol.setData(c.map(x => ({time:x.time, value:x.volume, color: x.close>=x.open ? 'rgba(38,194,129,.35)' : 'rgba(246,70,93,.35)'})));
  } else {
    const l = c[c.length-1];
    cs.update(l); vol.update({time:l.time, value:l.volume, color: l.close>=l.open ? 'rgba(38,194,129,.35)' : 'rgba(246,70,93,.35)'});
  }
  const ser = (arr) => arr.map((v,i) => v==null ? null : {time:c[i].time, value:v}).filter(Boolean);
  for (const [k, arr] of [['vwap',E.vw],['ema9',E.e9],['ema20',E.e20],['ema50',E.e50]]) {
    lines[k].applyOptions({visible: !!st.ovl[k]});
    lines[k].setData(st.ovl[k] ? ser(arr) : []);
  }
  drawLevels(c); drawMarkers(c); drawPositions(); drawLegend(c, E);
}
function drawLevels(c) {
  for (const l of srLines) cs.removePriceLine(l); srLines = [];
  if (!st.ovl.sr) return;
  const price = c[c.length-1].close, lv = levels(c, price);
  lv.R.forEach((p,i) => srLines.push(cs.createPriceLine({price:p, color: i? 'rgba(246,70,93,.45)':'#f6465d', lineWidth:1, lineStyle: i?3:2, axisLabelVisible:true, title: i? 'R2':'OPÓR'})));
  lv.S.forEach((p,i) => srLines.push(cs.createPriceLine({price:p, color: i? 'rgba(38,194,129,.45)':'#26c281', lineWidth:1, lineStyle: i?3:2, axisLabelVisible:true, title: i? 'S2':'WSPARCIE'})));
  st.lv = lv;
}
const PL = {ENG_UP:['belowBar','arrowUp','#26c281','ENG↑'], ENG_DN:['aboveBar','arrowDown','#f6465d','ENG↓'], TIGHT:['inBar','circle','#9aa4b8','wąska'],
            REJ_UP:['aboveBar','arrowDown','#ff9f43','ODRZ↓'], REJ_DN:['belowBar','arrowUp','#35d0e6','ODRZ↑']};
function drawMarkers(c) {
  const m = [];
  if (st.ovl.pat) for (let i = Math.max(1, c.length-45); i < c.length; i++) {
    for (const k of pat(c, i)) { const d = PL[k]; m.push({time:c[i].time, position:d[0], shape:d[1], color:d[2], text:d[3], size: k==='TIGHT'?0.5:1}); }
  }
  const d = st.desk, sec = TFS[st.tf].sec, t0 = c[0].time, snap = ms => Math.floor(ms/1000/sec)*sec;
  if (d && d.available) {
    for (const t of (d.trade_markers||[])) if (t.coin === st.sym) {
      const ti = snap(t.t_in_ms), to = snap(t.t_out_ms);
      if (ti >= t0) m.push({time:ti, position:'belowBar', shape:'arrowUp', color:'#4aa3ff', text:'WEJŚCIE '+(t.side==='LONG'?'L':'S')});
      if (to >= t0) m.push({time:to, position:'aboveBar', shape:'square', color: t.usdt>0?'#26c281':'#f6465d', text:`${t.reason} ${t.R>=0?'+':''}${t.R.toFixed(1)}R`});
    }
    for (const p of (d.open_positions||[])) if (p.coin === st.sym && p.t_in_ms) {
      const ti = snap(p.t_in_ms); if (ti >= t0) m.push({time:ti, position:'belowBar', shape:'arrowUp', color:'#4aa3ff', text:'WEJŚCIE '+(p.side==='LONG'?'L':'S')});
    }
  }
  m.sort((a,b)=>a.time-b.time);
  cs.setMarkers(m);
}
function drawPositions() {
  for (const l of posLines) cs.removePriceLine(l); posLines = [];
  const d = st.desk; if (!d || !d.available) return;
  for (const p of d.open_positions) if (p.coin === st.sym) {
    const tag = p.strategy === 'S1_EMA4H' ? 'S1' : 'S2';
    posLines.push(cs.createPriceLine({price:p.entry, color:'#4aa3ff', lineWidth:2, lineStyle:0, axisLabelVisible:true, title:`${tag} ${p.side} WEJŚCIE`}));
    posLines.push(cs.createPriceLine({price:p.stop, color:'#f6465d', lineWidth:2, lineStyle:1, axisLabelVisible:true, title:`${tag} STOP`}));
    posLines.push(cs.createPriceLine({price:p.target, color:'#26c281', lineWidth:2, lineStyle:1, axisLabelVisible:true, title:`${tag} CEL`}));
  }
}
function drawLegend(c, E) {
  const i = c.length-1, f = v => v==null ? '—' : fp(v);
  $('legend').innerHTML = `<span>O ${fp(c[i].open)}</span><span>H ${fp(c[i].high)}</span><span>L ${fp(c[i].low)}</span><span>C ${fp(c[i].close)}</span>` +
    `<span style="color:#f5c542">VWAP ${f(E.vw[i])}</span><span style="color:#35d0e6">EMA9 ${f(E.e9[i])}</span><span style="color:#b07cff">EMA20 ${f(E.e20[i])}</span><span style="color:#ff8a3d">EMA50 ${f(E.e50[i])}</span>` +
    (st.lv && st.lv.R[0] ? `<span class="dn">opór ${fp(st.lv.R[0])}</span>` : '') + (st.lv && st.lv.S[0] ? `<span class="up">wsparcie ${fp(st.lv.S[0])}</span>` : '');
}

// ---------- taker buy/sell (10 s buckets)
function addTrade(ms, side, size) {
  const k = Math.floor(ms/10000), b = st.buckets.get(k) || [0,0];
  if (side === 'Buy') b[0] += size; else b[1] += size; st.buckets.set(k, b);
}
function share(sec) {
  const now = Math.floor(Date.now()/10000), n = sec/10; let b = 0, s = 0;
  for (let k = now-n+1; k <= now; k++) { const x = st.buckets.get(k); if (x) { b += x[0]; s += x[1]; } }
  return {b, s};
}
function renderShare() {
  for (const [id, sec] of [['1',60],['5',300]]) {
    const {b, s} = share(sec), t = b+s, p = t ? b/t*100 : 50;
    $('vb'+id).style.width = p + '%';
    $('vt'+id).innerHTML = t ? `<span class="up">${p.toFixed(0)}% K</span> / <span class="dn">${(100-p).toFixed(0)}% S</span>` : '—';
  }
  const old = Math.floor(Date.now()/10000) - 100; for (const k of st.buckets.keys()) if (k < old) st.buckets.delete(k);
}

// ---------- commentary (rules, 1m)
function rule1m() {
  const c = st.store['1m']; if (!c || c.length < 60) return null;
  const E = enrich(c, 60), n = c.length, cur = c[n-1], p = c[n-2], p2 = c[n-3], price = cur.close;
  return {c, E, n, cur, p, p2, price};
}
const ts = (sec) => fT.format(new Date(sec*1000));
function evAt(R, i) {   // events caused by the CLOSED bar i
  const {c, E} = R, b = c[i], pb = c[i-1], out = [], t = b.time + 60;
  const P = x => fp(x);
  const add = (key, tone, text) => out.push({key: `${b.time}:${key}`, time: t, tone, text});
  if (i < 25) return out;
  if (b.close < pb.low) add('brk-dn','bear',`Świeca 1m zamknęła się pod dołkiem poprzedniej (${P(pb.low)}) – przewaga sprzedających.`);
  if (b.close > pb.high) add('brk-up','bull',`Świeca 1m zamknęła się nad szczytem poprzedniej (${P(pb.high)}) – przewaga kupujących.`);
  const vw = E.vw[i], vwp = E.vw[i-1];
  if (vw && vwp) {
    if (pb.close >= vwp && b.close < vw) add('vw-lost','bear',`Cena straciła VWAP (${P(vw)}) – zamknięcie pod linią.`);
    if (pb.close <= vwp && b.close > vw) add('vw-rec','bull',`Cena odzyskała VWAP (${P(vw)}) – zamknięcie nad linią.`);
  }
  const hOpen = hourOpen(c, i);
  if (hOpen != null) {
    if (pb.close >= hOpen && b.close < hOpen) add('ho-lost','bear',`Cena straciła otwarcie godziny (${P(hOpen)}).`);
    if (pb.close <= hOpen && b.close > hOpen) add('ho-rec','bull',`Cena odzyskała otwarcie godziny (${P(hOpen)}).`);
  }
  for (const k of pat(c, i)) {
    if (k==='ENG_UP') add(k,'bull','Byczy engulfing 1m – korpus pochłonął poprzednią świecę.');
    if (k==='ENG_DN') add(k,'bear','Niedźwiedzi engulfing 1m – korpus pochłonął poprzednią świecę.');
    if (k==='TIGHT') add(k,'neu','Wąska świeca 1m – rynek się ściska, możliwy wybicie.');
    if (k==='REJ_UP') add(k,'bear',`Odrzucenie od góry na ${P(b.high)} – długi górny knot, sprzedający bronią poziomu.`);
    if (k==='REJ_DN') add(k,'bull',`Odrzucenie od dołu na ${P(b.low)} – długi dolny knot, kupujący bronią poziomu.`);
  }
  let av = 0; for (let j=i-20;j<i;j++) av += c[j].volume; av /= 20;
  if (av > 0 && b.volume >= 1.9*av) add('vol', b.close>=b.open?'bull':'bear', `Skok wolumenu ×${(b.volume/av).toFixed(1)} średniej – ruch ${b.close>=b.open?'w górę':'w dół'} z zaangażowaniem.`);
  let run = 0, dir = b.close>=b.open ? 1 : -1;
  for (let j=i;j>i-8 && j>0;j--) { if ((c[j].close>=c[j].open?1:-1)===dir) run++; else break; }
  if (run === 5) add('run','neu',`5 ${dir>0?'zielonych':'czerwonych'} świec 1m z rzędu – silny pęd ${dir>0?'w górę':'w dół'}.`);
  // failed retest of a broken level
  const lowL = Math.min(...c.slice(i-14,i-4).map(x=>x.low)), highL = Math.max(...c.slice(i-14,i-4).map(x=>x.high));
  const brokeDn = c.slice(i-4,i).some(x => x.close < lowL), brokeUp = c.slice(i-4,i).some(x => x.close > highL);
  if (brokeDn && b.high >= lowL*0.9996 && b.close < lowL && c[i-1].high < lowL*1.0004) add('retest-dn','bear',`Nieudany retest wybitego dołka (${P(lowL)}) – cena wróciła pod poziom, sprzyja sprzedającym.`);
  if (brokeUp && b.low <= highL*1.0004 && b.close > highL && c[i-1].low > highL*0.9996) add('retest-up','bull',`Udany retest wybitego szczytu (${P(highL)}) – poziom utrzymany jako wsparcie.`);
  return out;
}
function hourOpen(c, i) {
  const h = Math.floor(c[i].time/3600)*3600; for (let j=i;j>=0 && c[j].time>=h-60;j--) if (c[j].time === h) return c[j].open; return null;
}
function pushEvents(list) {
  for (const e of list) if (!st.feedKeys.has(e.key)) { st.feedKeys.add(e.key); st.feed.push(e); }
  st.feed.sort((a,b)=>b.time-a.time); st.feed = st.feed.slice(0,40);
}
function renderFeed() {
  $('feed').innerHTML = st.feed.length ? st.feed.map(e => `<div class="fe ${e.tone}"><time>${ts(e.time)}</time><span>${esc(e.text)}</span></div>`).join('') : '<div class="empty">Brak zdarzeń 1m w ostatnich minutach.</div>';
}
function renderNow() {
  const R = rule1m(); if (!R) return;
  const {c, E, n, cur, p, price} = R, i = n-1, P = x => fp(x);
  const vw = E.vw[i], e9 = E.e9[i], e20 = E.e20[i], e50 = E.e50[i], ho = hourOpen(c, i);
  const bs = share(300), tot = bs.b+bs.s, bsp = tot ? bs.b/tot*100 : 50;
  let score = 0; const L = [];
  if (vw) { const up = price > vw; score += up?1:-1; L.push(`Cena ${up?'nad':'pod'} VWAP (${P(vw)}), ${sgn(pct(price,vw),2)}%.`); }
  if (ho != null) { const up = price > ho; score += up?1:-1; L.push(up ? `Cena utrzymuje się nad otwarciem godziny (${P(ho)}).` : `Cena jest pod otwarciem godziny (${P(ho)}) – kupujący stracili otwarcie.`); }
  if (e9 && e20) { const up = e9 > e20; score += up?1:-1; L.push(`EMA9 ${up?'nad':'pod'} EMA20 – krótkoterminowo ${up?'siła':'słabość'}${e50 ? (price>e50 ? ', cena nad EMA50' : ', cena pod EMA50') : ''}.`); }
  if (tot) { if (bsp>=55) score++; else if (bsp<=45) score--; L.push(`Agresywni kupujący ${bsp.toFixed(0)}% vs sprzedający ${(100-bsp).toFixed(0)}% (ostatnie 5 min).`); }
  if (price < p.low) L.push(`Bieżąca cena jest pod dołkiem poprzedniej świecy 1m (${P(p.low)}).`);
  else if (price > p.high) L.push(`Bieżąca cena jest nad szczytem poprzedniej świecy 1m (${P(p.high)}).`);
  const lv = levels(c.slice(-300), price);
  if (lv.R[0] && (lv.R[0]-price)/price < 0.0012) L.push(`Cena testuje opór ${P(lv.R[0])} (${(pct(lv.R[0],price)).toFixed(2)}% wyżej).`);
  if (lv.S[0] && (price-lv.S[0])/price < 0.0012) L.push(`Cena testuje wsparcie ${P(lv.S[0])} (${(pct(price,lv.S[0])).toFixed(2)}% niżej).`);
  const w = cur.high-cur.low;
  if (w>0 && (cur.high-Math.max(cur.open,cur.close))/w > 0.6 && w > 0.8*avgRange(c,i)) L.push('Bieżąca świeca ma długi górny knot – odrzucenie od góry.');
  if (w>0 && (Math.min(cur.open,cur.close)-cur.low)/w > 0.6 && w > 0.8*avgRange(c,i)) L.push('Bieżąca świeca ma długi dolny knot – odrzucenie od dołu.');
  const bias = score >= 3 ? ['bull','PRZEWAGA KUPUJĄCYCH'] : score <= -3 ? ['bear','PRZEWAGA SPRZEDAJĄCYCH'] : score > 0 ? ['bull','lekka przewaga kupujących'] : score < 0 ? ['bear','lekka przewaga sprzedających'] : ['neutral','brak przewagi'];
  const bEl = $('bias'); bEl.className = 'bias ' + bias[0]; bEl.textContent = bias[1];
  $('now').innerHTML = `<div class="hd ${bias[0]==='bull'?'up':bias[0]==='bear'?'dn':'dim'}">${bias[1]} <small class="dim">(wynik ${score>0?'+':''}${score}, ${esc(short(st.sym))}, 1m)</small></div><ul>${L.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`;
}

// ---------- header
function renderHeader() {
  const t = st.tickers[st.sym] || {}, c = st.store['1m'], last = t.lastPrice ? +t.lastPrice : (c && c.length ? c[c.length-1].close : null);
  const pe = $('price');
  if (last != null) {
    const prev = pe.dataset.v ? +pe.dataset.v : last; pe.dataset.v = last;
    pe.textContent = fp(last); if (last !== prev) { pe.className = 'price ' + (last>prev?'u':'d'); }
  }
  const ch = t.price24hPcnt != null ? +t.price24hPcnt*100 : null;
  const ce = $('chg'); ce.textContent = ch==null ? '' : sgn(ch)+'% 24h'; ce.className = 'chg ' + (ch>=0?'up':'dn');
  $('symname').textContent = st.sym;
  $('fund').textContent = t.fundingRate != null ? `funding ${(+t.fundingRate*100).toFixed(4)}% · mark ${fp(+t.markPrice)}` : '';
  const age = Date.now() - st.lastMsg, cn = $('conn');
  if (st.wsOk && age < 8000) { cn.className = 'conn ok'; cn.textContent = '● LIVE'; }
  else if (age < 20000) { cn.className = 'conn warn'; cn.textContent = '● opóźnione'; }
  else { cn.className = 'conn bad'; cn.textContent = '● brak danych'; }
}
function renderChips() {
  const hasPos = new Set(((st.desk && st.desk.open_positions) || []).map(p => p.coin));
  $('chips').innerHTML = SYMS.map(s => {
    const t = st.tickers[s], ch = t ? +t.price24hPcnt*100 : null;
    return `<button class="chip ${s===st.sym?'sel':''}" data-s="${s}">${hasPos.has(s)?'<i class="dot"></i>':''}${esc(short(s))}<small class="${ch>=0?'up':'dn'}">${ch==null?'':sgn(ch,1)+'%'}</small></button>`;
  }).join('');
}
async function pollTickers() {
  try {
    const j = await jget(`${REST}/v5/market/tickers?category=linear`);
    for (const t of j.result.list) if (SYMS.includes(t.symbol)) st.tickers[t.symbol] = Object.assign(st.tickers[t.symbol] || {}, t);
    renderChips(); renderHeader();
  } catch {}
}

// ---------- WS
let ws, pingT, retry = 0, topics = [];
function wantTopics() { const s = st.sym, iv = TFS[st.tf].iv; return [...new Set([`kline.${iv}.${s}`, `kline.1.${s}`, `tickers.${s}`, `publicTrade.${s}`])]; }
function wsSend(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
function resub() { const w = wantTopics(); const rm = topics.filter(t => !w.includes(t)), ad = w.filter(t => !topics.includes(t));
  if (rm.length) wsSend({op:'unsubscribe', args: rm}); if (ad.length) wsSend({op:'subscribe', args: ad}); topics = w; }
function connect() {
  ws = new WebSocket(WSURL);
  ws.onopen = () => { st.wsOk = true; retry = 0; topics = wantTopics(); wsSend({op:'subscribe', args: topics}); clearInterval(pingT); pingT = setInterval(() => wsSend({op:'ping'}), 20000); };
  ws.onmessage = ev => { let m; try { m = JSON.parse(ev.data); } catch { return; } if (!m.topic) return; st.lastMsg = Date.now(); onWs(m); };
  ws.onclose = ws.onerror = () => { st.wsOk = false; clearInterval(pingT); topics = []; setTimeout(connect, Math.min(15000, 1000*(++retry))); ws.onclose = ws.onerror = null; };
}
let redraw = null;
function schedule(full) { if (redraw) { redraw.full = redraw.full || full; return; } redraw = {full}; setTimeout(() => { const f = redraw.full; redraw = null; drawAll(f); }, 250); }
function applyK(tfKey, k) {
  const a = st.store[tfKey]; if (!a) return;
  const bar = {time:+k.start/1000, open:+k.open, high:+k.high, low:+k.low, close:+k.close, volume:+k.volume};
  const l = a[a.length-1];
  if (l && l.time === bar.time) a[a.length-1] = bar; else if (!l || bar.time > l.time) a.push(bar);
  return bar;
}
const IVMAP = {'1':'1m','5':'5m','15':'15m','60':'1h','240':'4h'};
function onWs(m) {
  const [kind, a, b] = m.topic.split('.');
  if (kind === 'kline') {
    if (b !== st.sym) return;
    const tfKey = IVMAP[a]; const k = m.data[0];
    if (!st.store[tfKey]) return;
    const l1 = st.store['1m']; const prevLast = l1 && l1.length ? l1[l1.length-1].time : 0;
    applyK(tfKey, k);
    if (tfKey === st.tf) schedule(false);
    if (tfKey === '1m' && st.store['1m']) { const nl = st.store['1m'][st.store['1m'].length-1].time; if (nl !== prevLast) newClosed1m(); }
  } else if (kind === 'tickers') {
    if (a !== st.sym) return; st.tickers[st.sym] = Object.assign(st.tickers[st.sym] || {}, m.data); renderHeader();
  } else if (kind === 'publicTrade') {
    for (const t of m.data) addTrade(+t.T, t.S, +t.v);
  }
}
function newClosed1m() { const R = rule1m(); if (R) { pushEvents(evAt(R, R.n-2)); renderFeed(); } }
async function pollFallback() {
  if (Date.now() - st.lastMsg < 12000) return;
  try {
    for (const tf of new Set(['1m', st.tf])) {
      const j = await jget(`${REST}/v5/market/kline?category=linear&symbol=${st.sym}&interval=${TFS[tf].iv}&limit=3`);
      for (const k of j.result.list.reverse()) applyK(tf, {start:k[0], open:k[1], high:k[2], low:k[3], close:k[4], volume:k[5]});
    }
    st.lastMsg = Date.now() - 9000; schedule(false); newClosed1m();
    const t = await jget(`${REST}/v5/market/tickers?category=linear&symbol=${st.sym}`); Object.assign(st.tickers[st.sym] ||= {}, t.result.list[0]); renderHeader();
  } catch {}
}

// ---------- load
function showRecent() { const c = st.store[st.tf]; if (!c) return; const n = c.length; chart.timeScale().setVisibleLogicalRange({from: n-90, to: n+6}); }
async function load() {
  const gen = ++st.gen; st.store = {}; st.buckets.clear(); st.feed = []; st.feedKeys.clear(); st.lv = null;
  $('now').textContent = 'Ładowanie…'; $('feed').innerHTML = '';
  await loadPrec(st.sym); setPrec();
  const want = [...new Set(['1m', st.tf])];
  try {
    const res = await Promise.all(want.map(tf => klines(st.sym, TFS[tf].iv, tf === '1m' ? 1500 : 1000)));
    if (gen !== st.gen) return;
    want.forEach((tf, i) => st.store[tf] = res[i]);
  } catch (e) { $('now').textContent = 'Błąd pobierania danych z Bybit: ' + e.message; return; }
  seedTrades(st.sym, gen);
  drawAll(true); showRecent();
  const R = rule1m(); if (R) { for (let i = R.n-12; i <= R.n-2; i++) pushEvents(evAt(R, i)); }
  renderFeed(); renderNow(); renderHeader(); resub();
}
async function loadTf() {
  const gen = ++st.gen;
  if (!st.store[st.tf]) { try { const k = await klines(st.sym, TFS[st.tf].iv, 1000); if (gen !== st.gen) return; st.store[st.tf] = k; } catch { return; } }
  drawAll(true); showRecent(); resub();
}

// ---------- desk panel
async function pollDesk() {
  const al = $('desk-alert');
  try {
    const d = await jget(`${DESK_URL}${DESK_URL.includes('?')?'&':'?'}_=${Date.now()}`);
    st.desk = d; st.deskAt = Date.now(); renderDesk(); renderChips(); drawPositions(); if (st.store[st.tf]) drawMarkers(st.store[st.tf]);
  } catch (e) {
    st.desk = st.desk || null; al.className = 'alert red'; al.textContent = '⚠ Brak połączenia z deskiem (desk.json) – dane PAPER mogą być nieaktualne.';
    $('hb').className = 'hb bad'; $('hb').textContent = 'BRAK DANYCH';
  }
}
const money = (x, d=2) => x==null ? '—' : (x>=0?'+':'−') + Math.abs(x).toFixed(d);
function renderDesk() {
  const d = st.desk, al = $('desk-alert'), hb = $('hb'); if (!d) return;
  if (!d.available) { al.className = 'alert red'; al.textContent = '⚠ Brak plików PAPER (paper_live nie wystartował?).'; hb.className='hb bad'; hb.textContent='BRAK'; return; }
  const age = d.heartbeat.age_s != null ? d.heartbeat.age_s + (Date.now() - st.deskAt)/1000 : null;
  const stale = age == null || age > d.heartbeat.stale_after_s || d.heartbeat.process_alive === false || !d.heartbeat.ok;
  // age of the published desk.json itself (static hosting publishes every ~2 min; > 6 min = publisher problem)
  const pub = $('pub');
  if (pub) {
    const pubMs = d.published_ms || d.server_ms;
    const page = pubMs ? (Date.now() - pubMs)/1000 : null;
    const fmt = x => x < 90 ? Math.round(x)+' s' : Math.round(x/60)+' min';
    pub.className = 'pub ' + (page == null ? 'bad' : page > 360 ? 'bad' : page > 180 ? 'warn' : 'ok');
    pub.textContent = 'dane: ' + (page == null ? 'brak' : fmt(page) + ' temu') + (pubMs ? ' (' + fTS.format(new Date(pubMs)) + ')' : '');
    if (page != null && page > 360 && !stale) { al.className = 'alert amber'; al.textContent = `⚠ Plik desk.json nie był publikowany od ${fmt(page)} – publikacja stanu PAPER może stać.`; }
  }
  hb.className = 'hb ' + (stale ? 'bad' : 'ok');
  hb.textContent = (stale ? '⚠ ' : '♥ ') + (age == null ? 'brak' : age < 90 ? Math.round(age)+' s' : Math.round(age/60)+' min');
  if (stale) { al.className = 'alert red'; al.textContent = `⚠ PAPER nie odpowiada: heartbeat sprzed ${age==null?'?':Math.round(age)} s` + (d.heartbeat.process_alive===false ? ', proces nie działa' : '') + (d.heartbeat.last_error ? ' – ' + d.heartbeat.last_error : '') + '. Dane desku mogą być nieaktualne.'; }
  else if (d.daily_stop.blocked) { al.className = 'alert amber'; al.textContent = '⛔ Dzienny stop aktywny: ' + d.daily_stop.blocked + ' – brak nowych wejść do 00:00.'; }
  else al.className = 'alert hidden';
  const a = d.account, t = d.today, pnl = t.net_usdt + (t.unrealized || 0);
  $('acct').innerHTML = `<div><b>${a.balance.toFixed(2)}</b><span>Saldo PAPER (USDT)</span></div><div><b>${a.equity.toFixed(2)}</b><span>Equity (z niezreal.)</span></div>` +
    `<div><b class="${pnl>=0?'up':'dn'}">${money(pnl)}</b><span>P&amp;L dziś (zreal. ${money(t.net_usdt)} + otw. ${money(t.unrealized||0)})</span></div>` +
    `<div><b>${a.all_time.n} <small class="dim">(${a.all_time.wins}W)</small></b><span>Transakcji łącznie · ${money(a.all_time.net_usdt)} USDT</span></div>`;
  $('strats').innerHTML = Object.entries(d.strategies).map(([k, s]) => {
    const cls = s.status==='POZYCJA'?'pos':s.status==='SYGNAŁ'?'sig':'wait';
    const nx = s.next_close ? 'następna świeca: ' + s.next_close.slice(5,16) : '';
    return `<div class="st"><div class="l"><b>${k==='S1_EMA4H'?'S1':'S2'} · ${esc(s.label)}</b><small>${esc(s.detail)} · ${esc(nx)}</small><small>${s.n||0} trans., ${s.wins||0} wygr., ${money(s.net_usdt||0)} USDT${s.avg_R!=null?', śr. '+s.avg_R+'R':''}</small></div><span class="badge ${cls}">${s.status}</span></div>`;
  }).join('');
  const ds = d.daily_stop, pctUsed = Math.min(100, Math.max(0, -ds.net_usdt / -ds.limit_usdt * 100));
  $('dstop').innerHTML = `<div class="st"><div class="l"><b>${ds.blocked ? 'AKTYWNY – brak wejść' : 'Nieaktywny – wejścia dozwolone'}</b><small>Dziś ${money(ds.net_usdt)} / ${ds.limit_usdt} USDT · pierwsze 3 transakcje: ${ds.first3_lost}/${ds.first3_done} przegranych</small><small>Reguła: ${esc(ds.rule)}</small></div><span class="badge ${ds.blocked?'stop':'okb'}">${ds.blocked?'STOP':'OK'}</span></div>` +
    `<div class="bar" style="height:6px;border-radius:3px;background:#1f2636;overflow:hidden"><i style="display:block;height:100%;width:${pctUsed}%;background:${pctUsed>66?'#f6465d':'#f5a623'}"></i></div>`;
  $('pos').innerHTML = d.open_positions.length ? d.open_positions.map(p => `<div class="it" data-s="${p.coin}"><span class="${p.side==='LONG'?'long':'short'}">${p.side}</span><span><b>${esc(short(p.coin))}</b> · ${p.strategy==='S1_EMA4H'?'S1':'S2'}</span><span class="${p.unreal>=0?'up':'dn'}">${money(p.unreal)} USDT</span><div class="s2">wejście ${fpS(p.coin,p.entry)} · stop ${fpS(p.coin,p.stop)} · cel ${fpS(p.coin,p.target)} · teraz ${fpS(p.coin,p.last)}</div></div>`).join('') : '<div class="empty">Brak otwartych pozycji – desk czeka na sygnał.</div>';
  $('trades').innerHTML = d.last_trades.length ? d.last_trades.slice(0,8).map(x => `<div class="it" data-s="${x.coin}"><span class="${x.side==='LONG'?'long':'short'}">${x.side}</span><span><b>${esc(short(x.coin))}</b> · ${x.strategy==='S1_EMA4H'?'S1':'S2'} · ${esc(x.reason)}</span><span class="${x.usdt>=0?'up':'dn'}">${money(x.usdt)} (${x.R>=0?'+':''}${x.R.toFixed(2)}R)</span><div class="s2">${x.t_out_ms?fDT.format(new Date(x.t_out_ms)):''} · wejście ${fpS(x.coin,x.entry)} → wyjście ${fpS(x.coin,x.exit)}</div></div>`).join('') : '<div class="empty">Brak zamkniętych transakcji (od startu PAPER).</div>';
  $('devents').innerHTML = d.events.length ? d.events.slice(0,10).map(e => `<div class="it"><span class="dim">${esc((e.time||'').slice(5,16))}</span><span><b>${esc(e.type)}</b> ${esc(e.strategy==='S1_EMA4H'?'S1':'S2')} ${esc(short(e.coin||''))} ${esc(e.side||'')} ${esc(e.reason||'')}</span></div>`).join('') : '<div class="empty">Brak zdarzeń (sygnałów, wejść, wyjść).</div>';
  $('foot').textContent = `desk: ${a.generated || ''} (Europa/Warszawa)`;
}
function fpS(sym, x) { const p = st.prec[sym] ?? (x < 1 ? 5 : x < 100 ? 3 : 2); return fp(x, p); }

// ---------- UI
function renderTabs() {
  $('tfs').innerHTML = Object.keys(TFS).map(t => `<button data-t="${t}" class="${t===st.tf?'act':''}">${t}</button>`).join('');
  document.querySelectorAll('#ovl button').forEach(b => b.classList.toggle('on', !!st.ovl[b.dataset.o]));
}
function selectSym(s) { if (s === st.sym || !SYMS.includes(s)) return; st.sym = s; localStorage.setItem('dl_sym', s); renderChips(); renderHeader(); load(); window.scrollTo({top:0, behavior:'smooth'}); }
function bind() {
  $('chips').addEventListener('click', e => { const b = e.target.closest('.chip'); if (b) selectSym(b.dataset.s); });
  $('tfs').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; st.tf = b.dataset.t; localStorage.setItem('dl_tf', st.tf); renderTabs(); loadTf(); });
  $('ovl').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; st.ovl[b.dataset.o] = st.ovl[b.dataset.o] ? 0 : 1; localStorage.setItem('dl_ovl', JSON.stringify(st.ovl)); renderTabs(); drawAll(false); });
  $('pos').addEventListener('click', e => { const b = e.target.closest('.it'); if (b) selectSym(b.dataset.s); });
  $('trades').addEventListener('click', e => { const b = e.target.closest('.it'); if (b) selectSym(b.dataset.s); });
}

function init() {
  initChart(); renderTabs(); renderChips(); bind();
  load(); connect(); pollTickers(); pollDesk();
  setInterval(pollTickers, 15000); setInterval(pollDesk, 5000); setInterval(pollFallback, 6000);
  setInterval(() => { renderShare(); renderHeader(); renderNow(); renderDesk(); if (st.store[st.tf] && st.E) drawLegend(st.store[st.tf], st.E); }, 2000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { if (!ws || ws.readyState > 1) connect(); load(); } });
}
init();
})();
