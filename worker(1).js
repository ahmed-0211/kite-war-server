// Kite War AR: online server. Rooms, string fights and the Pakistan ranking are decided here, not on the phones.
import { DurableObject } from 'cloudflare:workers';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type' };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', ...CORS } });
const cl = (x, a, b) => (x < a ? a : x > b ? b : x), num = (x, a, b, d = a) => (Number.isFinite(x) ? cl(x, a, b) : d), R = (a, b) => a + Math.random() * (b - a);
const CODE = /^[A-Z0-9]{5}$/, LET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), b => LET[b % LET.length]).join('');
const cleanName = s => String(s || '').replace(/[^\p{L}\p{M}\p{N} ._-]/gu, '').trim().slice(0, 14) || 'Khilari';
const isTok = t => typeof t == 'string' && /^[a-f0-9]{32}$/.test(t);

export default {
  async fetch(req, env) {
    if (req.method == 'OPTIONS') return new Response(null, { headers: CORS });
    const u = new URL(req.url), hall = () => env.HALL.get(env.HALL.idFromName('hall'));
    if (u.pathname == '/ws') {
      const c = (u.searchParams.get('room') || '').toUpperCase();
      if (!CODE.test(c) || req.headers.get('Upgrade') != 'websocket') return json({ error: 'bad request' }, 400);
      return env.ROOM.get(env.ROOM.idFromName(c)).fetch(req);
    }
    if (u.pathname == '/quick') return json({ room: await hall().quick() });
    if (u.pathname == '/top') { const m = u.searchParams.get('me'); return json(await hall().top(isTok(m) ? m : '')); }
    return new Response('Kite War AR ka server chal raha hai.', { headers: { 'content-type': 'text/plain; charset=utf-8', ...CORS } });
  }
};

/* one hall for everybody: finds an open public room and keeps the ranking */
export class Hall extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.open = null; this.cache = null;
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS board(tok TEXT PRIMARY KEY,name TEXT,tro INTEGER,wins INTEGER,cuts INTEGER,games INTEGER)');
    ctx.storage.sql.exec('CREATE INDEX IF NOT EXISTS board_tro ON board(tro DESC)');
  }
  quick() { const n = Date.now(); if (!this.open || this.open.n >= 4 || n - this.open.t > 45000) this.open = { c: newCode(), n: 0, t: n }; this.open.n++; return this.open.c; }
  close(c) { if (this.open && this.open.c == c) this.open = null; }
  save(list) {
    for (const p of list) this.ctx.storage.sql.exec(
      'INSERT INTO board VALUES(?1,?2,MAX(0,?3),?4,?5,1) ON CONFLICT(tok) DO UPDATE SET name=?2,tro=MAX(0,tro+?3),wins=wins+?4,cuts=cuts+?5,games=games+1', p.tok, p.name, p.tro, p.win ? 1 : 0, p.cuts);
    this.cache = null;
  }
  top(me) {
    const q = this.ctx.storage.sql;
    if (!this.cache) this.cache = q.exec('SELECT name,tro,wins,cuts FROM board ORDER BY tro DESC,wins DESC LIMIT 50').toArray();
    let mine = null;
    if (me) { const r = q.exec('SELECT tro,wins,cuts FROM board WHERE tok=?', me).toArray()[0]; if (r) mine = { ...r, rank: q.exec('SELECT COUNT(*) c FROM board WHERE tro>?', r.tro).one().c + 1 }; }
    return { top: this.cache, me: mine };
  }
}

const D = Math.PI / 180, TIME = 240, LANES = { 2: [-.24, .24], 3: [-.36, 0, .36], 4: [-.45, -.15, .15, .45] };
const dir = p => { const c = Math.cos(p.el); return [Math.sin(p.az) * c, Math.sin(p.el), -Math.cos(p.az) * c]; };
const angle = (a, b) => Math.acos(cl(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1)) / D;

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.P = []; this.mode = 'ffa'; this.pub = false; this.st = 'lobby'; this.code = ''; this.loop = null; this.auto = 0; this.seq = 0;
    ctx.blockConcurrencyWhile(async () => { const s = await ctx.storage.get('lobby'); if (s && Date.now() - s.t < 900000) { this.P = s.P.map(p => ({ ...p, ws: null, on: false, off: Date.now() })); Object.assign(this, { mode: s.mode, code: s.code, seq: s.seq, pub: s.pub }); } });
  }
  /* the lobby is stored, so a host can leave for WhatsApp and come back */
  keep() {
    if (!this.P.length) { this.ctx.storage.deleteAll(); return; }
    this.ctx.storage.put('lobby', { t: Date.now(), mode: this.mode, code: this.code, seq: this.seq, pub: this.pub, P: this.P.map(({ id, tok, name, kite, cols, dor, pw, team, ready }) => ({ id, tok, name, kite, cols, dor, pw, team, ready })) });
    this.ctx.storage.setAlarm(Date.now() + 200000);
  }
  async alarm() { if (this.st != 'lobby') return void this.ctx.storage.setAlarm(Date.now() + 300000); this.sweep(180000); if (this.P.length) this.ctx.storage.setAlarm(Date.now() + 200000); else await this.ctx.storage.deleteAll(); }
  sweep(ms) { const n = Date.now(), k = this.P.length; this.P = this.P.filter(p => p.on || n - p.off < ms); if (this.P.length != k) { this.lobby(); this.keep(); } }

  async fetch(req) {
    const u = new URL(req.url); this.code = (u.searchParams.get('room') || '').toUpperCase();
    const [a, ws] = Object.values(new WebSocketPair()); ws.accept();
    let me = null, cnt = 0, sec = 0;
    const bye = (why) => { try { ws.send(JSON.stringify({ t: 'no', why })); ws.close(4000, why); } catch (e) {} };
    const late = setTimeout(() => { if (!me) bye('time'); }, 8000);
    ws.addEventListener('message', e => {
      if (typeof e.data != 'string' || e.data.length > 1500) return bye('big');
      const s = Date.now() / 1000 | 0; if (s != sec) { sec = s; cnt = 0; } if (++cnt > 45) return bye('fast');
      let m; try { m = JSON.parse(e.data); } catch (_) { return; } if (!m || typeof m != 'object') return;
      if (!me) { if (m.t == 'hi') { me = this.join(ws, m, bye); if (me) clearTimeout(late); } return; }
      if (me.ws !== ws) return;
      try { this.msg(me, m); } catch (err) { console.log('msg', err && err.stack); }
    });
    const gone = () => { clearTimeout(late); if (me && me.ws === ws) { me.ws = null; me.on = false; me.off = Date.now(); if (this.pub && this.st == 'lobby') { this.P = this.P.filter(p => p !== me); } this.lobby(); if (this.st == 'lobby') this.keep(); } };
    ws.addEventListener('close', gone); ws.addEventListener('error', gone);
    return new Response(null, { status: 101, webSocket: a });
  }
  look(p, m) { p.name = cleanName(m.name); p.kite = num(m.kite, 0, 299, 0) | 0; p.cols = Array.isArray(m.cols) && m.cols.length == 3 && m.cols.every(c => /^#[0-9a-f]{6}$/i.test(c)) ? m.cols : null; p.dor = num(m.dor, 0, 2, 0) | 0; p.pw = num(m.pw, .15, 1, .5); }
  join(ws, m, bye) {
    if (!isTok(m.tok)) return bye('bad'), null;
    let p = this.P.find(q => q.tok == m.tok);
    if (p) { if (p.ws && p.ws !== ws) try { p.ws.close(4001, 'again'); } catch (e) {} if (this.st == 'lobby') this.look(p, m); }
    else {
      if (this.st != 'lobby') return bye('busy'), null;
      this.sweep(180000);
      if (!m.make && !m.pub && !this.P.length) return bye('none'), null;
      if (m.make && this.P.length) return bye('taken'), null;
      if (this.P.length >= 4) return bye('full'), null;
      if (!this.P.length) { this.pub = !!m.pub; this.mode = ['1v1', '2v2', 'ffa'].includes(m.mode) && !this.pub ? m.mode : 'ffa'; }
      if (this.mode == '1v1' && this.P.length >= 2) return bye('full'), null;
      const A = this.P.filter(q => q.team == 0).length;
      p = { id: ++this.seq, tok: m.tok, team: A * 2 > this.P.length ? 1 : A * 2 == this.P.length ? 0 : 0, ready: this.pub }; this.look(p, m); this.P.push(p);
    }
    p.ws = ws; p.on = true;
    this.to(p, { t: 'you', id: p.id, room: this.code });
    this.lobby(); if (this.st == 'lobby') this.keep(); else this.to(p, this.startMsg());
    if (this.pub && this.st == 'lobby' && this.P.length >= 2) this.arm(this.P.length >= 4 ? 2000 : 12000);
    return p;
  }
  arm(ms) { this.auto = Date.now() + ms; this.lobby(); clearTimeout(this.at); this.at = setTimeout(() => { this.auto = 0; if (this.st == 'lobby') { if (this.P.filter(p => p.on).length >= 2) this.start(); else this.lobby(); } }, ms); }
  to(p, o) { if (p.ws) try { p.ws.send(typeof o == 'string' ? o : JSON.stringify(o)); } catch (e) {} }
  all(o) { const s = JSON.stringify(o); for (const p of this.P) this.to(p, s); }
  host() { return this.P.find(p => p.on) || this.P[0]; }
  why() {
    const n = this.P.length; if (n < 2) return 'Kam se kam 2 khilari chahiye'; if (this.mode == '1v1' && n != 2) return '1v1 mein sirf 2 khilari';
    if (this.mode == '2v2') { if (n != 4) return '2v2 ke liye 4 khilari chahiye'; if (this.P.filter(p => p.team == 0).length != 2) return 'Har team mein 2 khilari hon'; }
    if (this.P.some(p => !p.on)) return 'Koi khilari abhi online nahi'; const h = this.host(); if (this.P.some(p => p !== h && !p.ready)) return 'Sab "Tayyar" dabayein'; return '';
  }
  lobby() { if (this.st != 'lobby') return; const h = this.host(); this.all({ t: 'lobby', room: this.code, mode: this.mode, pub: this.pub, host: h ? h.id : 0, why: this.why(), auto: this.auto ? Math.max(0, this.auto - Date.now()) : 0, P: this.P.map(p => ({ id: p.id, name: p.name, kite: p.kite, cols: p.cols, team: p.team, ready: p.ready, on: p.on })) }); }

  msg(p, m) {
    if (m.t == 'ping') return this.to(p, { t: 'pong', k: m.k });
    if (m.t == 'say' && Number.isInteger(m.i) && m.i >= 0 && m.i < 6) { const n = Date.now(); if (n - (p.said || 0) < 1500) return; p.said = n; return this.all({ t: 'say', id: p.id, i: m.i }); }
    if (m.t == 'bye') { if (this.st == 'lobby') { this.P = this.P.filter(q => q !== p); try { p.ws.close(1000, 'bye'); } catch (e) {} this.lobby(); this.keep(); } else { p.lives = 0; p.out = true; p.quit = true; this.dropFight(p, true); const w = p.ws; p.ws = null; p.on = false; p.off = 0; try { w.close(1000, 'bye'); } catch (e) {} } return; }
    if (this.st == 'lobby') {
      if (m.t == 'ready') p.ready = !!m.v; else if (m.t == 'team') p.team = m.v ? 1 : 0; else if (m.t == 'look') this.look(p, m);
      else if (m.t == 'mode' && p === this.host() && !this.pub && ['1v1', '2v2', 'ffa'].includes(m.v)) { if (m.v == '1v1' && this.P.length > 2) return; this.mode = m.v; if (m.v == '2v2') this.P.forEach((q, i) => q.team = i % 2); }
      else if (m.t == 'start' && p === this.host() && !this.why()) return this.start(); else if (m.t != 'ready') { if (m.t != 'team' && m.t != 'look') return; }
      this.lobby(); this.keep(); return;
    }
    if (m.t == 'loaded') { p.loaded = true; return; }
    if (this.st != 'play' || p.out) return;
    if (m.t == 's' && Array.isArray(m.a)) {
      const a = m.a, up = a[8] == 1 && Date.now() > p.down;
      Object.assign(p, { az: num(a[0], -.7, .7, 0), el: num(a[1], -.15, .85, 0), L: num(a[2], 5, 252, 7), h: num(a[3], -3.2, 3.2, 0), ten: num(a[4], 0, 2, .5), rope: num(a[5], -22, 18, 0), pr: num(a[6], 0, 20, 0), seen: Date.now() });
      if (up && !p.up) p.safe = Date.now() + 5000; if (!up && p.up) this.dropFight(p, false); p.up = up;
    } else if (m.t == 'snap' && p.pe) this.cut(p.pe.a === p ? p.pe.b : p.pe.a, p, 1);
  }

  /* ---- match ---- */
  startMsg() { return { t: 'start', mode: this.mode, city: this.city, time: TIME, left: this.st == 'play' ? TIME - this.T : TIME, live: this.st == 'play', P: this.F.map(p => ({ id: p.id, name: p.name, kite: p.kite, cols: p.cols, team: p.team, lane: p.lane, lives: p.lives, cuts: p.cuts })) }; }
  start() {
    clearTimeout(this.at); this.auto = 0; this.P = this.P.filter(p => p.on); this.st = 'load'; this.city = Math.random() * 8 | 0; this.F = [...this.P]; const L = LANES[this.F.length], n = Date.now();
    if (this.pub) this.env.HALL.get(this.env.HALL.idFromName('hall')).close(this.code).catch(() => {});
    this.F.forEach((p, i) => Object.assign(p, { lane: L[i], lives: 3, cuts: 0, loots: 0, out: false, quit: false, loaded: false, up: false, down: 0, safe: 0, pe: null, az: 0, el: .1, L: 7, h: 0, ten: .3, rope: 0, pr: 0, md: 0, mt: 0, seen: n }));
    Object.assign(this, { T: 0, W: 1, air: 0, side: 0, gt: R(9, 14), fights: [], falls: [], fid: 0, w0: n, cd: 0, over: 0 });
    this.all(this.startMsg()); clearInterval(this.loop); this.last = n; this.loop = setInterval(() => { try { this.tick(); } catch (e) { console.log('tick', e && e.stack); } }, 100);
  }
  tick() {
    const n = Date.now(), dt = Math.min(.3, (n - this.last) / 1000); this.last = n;
    if (this.st == 'load') { if (this.F.every(p => p.loaded || !p.on) || n - this.w0 > 15000) { this.st = 'count'; this.cd = n + 3200; this.all({ t: 'count', ms: 3200 }); } return; }
    if (this.st == 'count') { if (n >= this.cd) { this.st = 'play'; this.all({ t: 'go' }); } return; }
    if (this.st != 'play') return;
    this.T += dt;
    this.gt -= dt; if (this.gt < 0) { if (this.air) { this.air = 0; this.side = 0; this.gt = R(9, 15); } else if (Math.random() < .3) { this.air = -.5; this.gt = R(3, 4); } else { this.air = R(.35, .6); this.side = (Math.random() < .5 ? -1 : 1) * R(.2, .6); this.gt = R(3, 5); } }
    for (const p of this.F) { if (!p.on && !p.out && n - p.off > 20000) { p.out = true; p.lives = 0; this.dropFight(p, true); } if (p.up && n - p.seen > 4000 && !p.pe) p.up = false; }
    const fly = this.F.filter(p => p.up && !p.out);
    for (const p of fly) { p.v = dir(p); const md = p.pr > 2.2 ? 1 : p.rope > 2.5 ? -1 : 0; if (md != p.md) { if (md && n - p.mt > 700) p.jerk = n + 1300; p.md = md; p.mt = n; } }
    for (let i = 0; i < fly.length; i++) for (let j = i + 1; j < fly.length; j++) { const a = fly[i], b = fly[j]; if (a.pe || b.pe || n < a.safe || n < b.safe || (this.mode == '2v2' && a.team == b.team) || a.L < 22 || b.L < 22) continue; if (angle(a.v, b.v) < 5.2) { const f = { a, b, ha: 100, hb: 100, age: 0 }; a.pe = b.pe = f; this.fights.push(f); this.all({ t: 'pecha', a: a.id, b: b.id }); } }
    for (const f of [...this.fights]) {
      f.age += dt; const { a, b } = f; if (!a.up || !b.up) { this.end(f); continue; }
      if (f.age > .8) { f.hb -= this.bite(a, b, n) * dt; f.ha -= this.bite(b, a, n) * dt; }
      if (f.hb <= 0 || f.ha <= 0) { if (f.ha <= 0 && f.hb <= 0) f.ha < f.hb ? this.cut(b, a) : this.cut(a, b); else f.hb <= 0 ? this.cut(a, b) : this.cut(b, a); }
      else if (angle(a.v, b.v) > 17 && f.age > 1) { this.end(f); a.safe = b.safe = n + 1500; this.all({ t: 'free', a: a.id, b: b.id }); }
    }
    for (const f of this.falls) {
      f.t += dt; f.y -= Math.min(3.7, f.t * 4) * dt; f.x += f.s * dt; const l = Math.hypot(f.x, f.y - 13.4, f.z), v = [f.x / l, (f.y - 13.4) / l, f.z / l];
      for (const p of fly) { if (p.id == f.by || f.got) continue; const k = p.id; f.h[k] = f.t > .6 && p.v && angle(p.v, v) < 7.5 ? (f.h[k] || 0) + dt : Math.max(0, (f.h[k] || 0) - dt * .4); if (f.h[k] > .7) { f.got = 1; p.loots++; this.all({ t: 'loot', id: k, f: f.id }); } }
    }
    this.falls = this.falls.filter(f => !f.got && f.y > 9 && f.t < 18);
    const r = v => Math.round(v * 1000) / 1000;
    this.all({ t: 'w', T: r(this.T), w: [1 + this.air, this.air, r(this.side)], P: this.F.map(p => [p.id, r(p.az), r(p.el), r(p.L), r(p.h), r(p.ten), p.out ? 3 : n < p.down ? 2 : p.up ? 1 : 0, p.lives, p.cuts, p.md || 0, p.on ? 1 : 0]), F: this.fights.map(f => [f.a.id, f.b.id, Math.round(f.ha), Math.round(f.hb)]), L: this.falls.map(f => [f.id, r(f.x), r(f.y), r(f.z), f.h]) });
    const key = p => this.mode == '2v2' ? p.team : p.id, alive = new Set(this.F.filter(p => !p.out).map(key));
    if (alive.size <= 1 || this.T >= TIME) { this.over += dt; if (this.over > (alive.size <= 1 && !this.F.some(p => p.quit) ? 2.6 : .3) && !(this.T < TIME + 12 && alive.size > 1 && this.fights.length)) this.finish(key, alive); }
  }
  /* how fast x's string saws through y's: a running string cuts, a still one gets cut, a tight one is weaker, a sudden change of play bites */
  bite(x, y, n) {
    const m = x.md, fast = m == 1 ? cl(x.pr / 9, .35, 1.25) * 1.12 : m == -1 ? cl(x.rope / 11, 0, 1.2) * (x.L > 150 ? .65 : .88) : .1;
    return 10.5 * (.8 + .3 * x.pw) * [1, 1.08, 1.15][x.dor] * fast * (.72 + .42 * Math.min(1.4, y.ten)) * (y.md == 0 ? 1.5 : 1) * (n < (x.jerk || 0) && m && m != y.md ? 1.8 : 1);
  }
  end(f) { f.a.pe = f.b.pe = null; this.fights = this.fights.filter(q => q !== f); }
  dropFight(p, lose) { const f = p.pe; if (!f) return; const o = f.a === p ? f.b : f.a; if (lose && this.st == 'play') this.cut(o, p); else { this.end(f); this.all({ t: 'free', a: f.a.id, b: f.b.id }); } }
  cut(w, l, snap) {
    if (l.pe) this.end(l.pe); const n = Date.now(), v = dir(l); w.cuts++; w.safe = n + 2000; l.up = false; l.down = n + 2900; l.lives = Math.max(0, l.lives - 1); if (!l.lives) l.out = true;
    const f = { id: ++this.fid, by: l.id, x: v[0] * l.L, y: 13.4 + v[1] * l.L, z: v[2] * l.L, s: (this.side < 0 ? -1 : 1) * 3, t: 0, h: {}, got: 0 }; this.falls.push(f);
    this.all({ t: 'cut', w: w.id, l: l.id, lives: l.lives, snap: snap ? 1 : 0, f: f.id, x: f.x, y: f.y, z: f.z });
  }
  finish(key, alive) {
    clearInterval(this.loop); this.loop = null; const sc = new Map(); for (const p of this.F) { const k = key(p), s = sc.get(k) || { k, c: 0, l: 0, a: 0 }; s.c += p.cuts; s.l += p.lives; if (alive.has(k)) s.a = 1; sc.set(k, s); }
    const s = [...sc.values()].sort((a, b) => (alive.size <= 1 ? b.a - a.a : 0) || b.c - a.c || b.l - a.l), draw = s.length > 1 && alive.size != 1 && s[0].c == s[1].c && s[0].l == s[1].l, win = draw ? null : s[0] && s[0].k;
    const res = this.F.map(p => { const w = key(p) === win; return { id: p.id, name: p.name, team: p.team, kite: p.kite, cols: p.cols, cuts: p.cuts, loots: p.loots, win: w, tro: this.pub ? (p.quit ? -8 : w ? 15 + 3 * p.cuts : draw ? 4 : 2 * p.cuts - 5) : 0 }; }).sort((a, b) => b.win - a.win || b.cuts - a.cuts);
    this.all({ t: 'end', mode: this.mode, pub: this.pub, draw, res });
    if (this.pub) { const by = new Map(this.F.map(p => [p.id, p.tok])); this.env.HALL.get(this.env.HALL.idFromName('hall')).save(res.map(r => ({ tok: by.get(r.id), name: r.name, tro: r.tro, win: r.win, cuts: r.cuts }))).catch(e => console.log('save', e)); }
    this.st = 'lobby'; this.P = this.P.filter(p => !p.quit); this.P.forEach(p => p.ready = false); this.lobby(); this.keep();
  }
}
