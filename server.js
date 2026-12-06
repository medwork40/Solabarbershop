const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Load local .env automatically if present (zero external dependency)
const ENV_PATH = path.join(__dirname, '.env');
if (fs.existsSync(ENV_PATH)) {
  const lines = fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      const k = trimmed.slice(0, eqIdx).trim();
      const v = trimmed.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
      if (process.env[k] === undefined) process.env[k] = v;
    }
  }
}

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const ALLOWED_ORIGIN = (process.env.ALLOWED_ORIGIN || '').trim();

const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'store.json');
const AUDIT_LOG_FILE = path.join(DATA_DIR, 'security-audit.log');
const UPLOADS_DIR = path.join(__dirname, 'public', 'uploads');
const ADS_TXT_FILE = path.join(__dirname, 'public', 'ads.txt');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Fix #17 & #18: Hide X-Powered-By, trust reverse proxy, enforce HTTPS + HSTS + strict Security Headers
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  // Enforce HTTPS redirect in production when behind a proxy (Render / Cloudflare / Nginx)
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const hostHdr = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0];
  if (IS_PROD && proto === 'http' && hostHdr) {
    return res.redirect(301, `https://${req.headers['x-forwarded-host'] || req.headers.host}${req.originalUrl}`);
  }

  // Strict Security Headers (#17, #18)
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' https://pagead2.googlesyndication.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob: https:",
      "connect-src 'self'",
      "frame-src 'self' https://www.google.com https://googleads.g.doubleclick.net",
      "frame-ancestors 'self'",
      "base-uri 'self'",
      "form-action 'self'"
    ].join('; ')
  );

  // Fix #19: Strict CORS (Never wildcard `*` with credentials/Authorization!)
  const reqOrigin = req.headers.origin;
  if (reqOrigin) {
    const sameHost = reqOrigin === `${req.protocol}://${req.get('host')}`;
    if (sameHost || (ALLOWED_ORIGIN && reqOrigin === ALLOWED_ORIGIN)) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token');
    }
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Fix #11: Route-scoped body size limits (100KB for public endpoints, 8MB only for authenticated admin uploads)
const smallJsonParser = express.json({ limit: '100kb' });
const adminJsonParser = express.json({ limit: '8mb' });
app.use('/api/admin', adminJsonParser);
app.use('/api', smallJsonParser);

// Fix #25: Security Audit Logger (Logs IP, timestamp, failed logins & sensitive admin actions — NEVER logs passwords/tokens!)
function writeAuditLog(eventType, req, meta = {}) {
  try {
    const ip = (req && (req.ip || req.socket?.remoteAddress)) || 'local';
    const entry = JSON.stringify({
      time: new Date().toISOString(),
      event: eventType,
      ip,
      ...meta
    });
    fs.appendFileSync(AUDIT_LOG_FILE, entry + '\n', 'utf8');
  } catch (_) {}
}

// Fix #2 & #20: In-memory IP Rate Limiters (Login Brute-Force Shield + Public Form Flood Protection)
const rateBuckets = new Map();
function createRateLimiter({ windowMs, max, keyPrefix, onBlockedEvent }) {
  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      rateBuckets.set(key, bucket);
    }
    bucket.count += 1;
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - bucket.count)));
    if (bucket.count > max) {
      if (onBlockedEvent) writeAuditLog(onBlockedEvent, req, { limit: max });
      return res.status(429).json({ error: 'TOO_MANY_REQUESTS' });
    }
    next();
  };
}

const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyPrefix: 'login',
  onBlockedEvent: 'ADMIN_LOGIN_RATE_LIMITED'
});
const publicWriteLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 20,
  keyPrefix: 'pub_write',
  onBlockedEvent: 'PUBLIC_FORM_RATE_LIMITED'
});
const publicReadLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 90,
  keyPrefix: 'pub_read'
});

// Fix #1: Strong Memory-Hard Password Hashing using Node's built-in `crypto.scryptSync` with unique 16-byte random salt & timingSafeEqual!
function hashPasswordStrong(plainPassword) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(plainPassword), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPasswordStrong(plainPassword, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  if (storedHash.startsWith('scrypt$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3) return false;
    const [, salt, keyHex] = parts;
    const derived = crypto.scryptSync(String(plainPassword), salt, 64);
    const keyBuf = Buffer.from(keyHex, 'hex');
    if (derived.length !== keyBuf.length) return false;
    return crypto.timingSafeEqual(derived, keyBuf);
  }
  return false;
}

// Fix #3 & #10: Cookie Helpers (`HttpOnly; SameSite=Strict; Secure` + Session Expiry TTL + CSRF verification)
const SESSION_COOKIE_NAME = 'sola_adm_sid';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours strict session expiry

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = decodeURIComponent(pair.slice(idx + 1).trim());
      out[k] = v;
    }
  });
  return out;
}

function setSessionCookie(res, req, token) {
  const isSecure = IS_PROD || req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (isSecure) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
}

// Fix #7 & #9: Server-Side Input Sanitizer & Validators
function cleanText(val, maxLen = 100) {
  return String(val ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function isValidDateStr(str) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(str || ''));
}

function isValidTimeStr(str) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(str || ''));
}

// Official Google AdSense / IAB ads.txt endpoint (always served cleanly as text/plain UTF-8)
app.get('/ads.txt', (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  const store = loadStore();
  const customAdsTxt = store.settings && store.settings.adsTxtContent;
  if (customAdsTxt && String(customAdsTxt).trim()) {
    return res.send(String(customAdsTxt).trim() + '\n');
  }
  if (fs.existsSync(ADS_TXT_FILE)) {
    return res.sendFile(ADS_TXT_FILE);
  }
  const fallbackLine = process.env.ADS_TXT_PUBLISHER_LINE || 'google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0';
  return res.send(fallbackLine + '\n');
});

// Block direct unauthenticated access to `.map`, `.bak`, `.env`, or hidden dotfiles (#22)
app.use((req, res, next) => {
  if (/(\/\.(?!well-known)|\.map$|\.bak$|\.sql$|\.env)/i.test(req.path)) {
    return res.status(404).json({ error: 'NOT_FOUND' });
  }
  next();
});

app.use(express.static(path.join(__dirname, 'public'), { dotfiles: 'deny' }));

function getTodayMoroccoStr() {
  const now = new Date();
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  const moroccoTime = new Date(utc + 3600000);
  const y = moroccoTime.getFullYear();
  const m = String(moroccoTime.getMonth() + 1).padStart(2, '0');
  const d = String(moroccoTime.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getDefaultCatalog() {
  return {
    settings: {
      salonName: 'SOLA BARBERSHOP',
      phoneDisplay: '+212 715-962484',
      whatsappNumber: '212715962484',
      instagramUrl: 'https://www.instagram.com/barbershopsola',
      instagramHandle: '@barbershopsola',
      mapCoords: '35.758891,-5.848048',
      mapPlaceUrl: "https://www.google.com/maps/place/35%C2%B045'32.0%22N+5%C2%B050'53.0%22W/@35.758891,-5.848048,16z",
      baseHistoricalClients: 0,
      bookingEnabled: true,
      blockedDates: [],
      adsTxtContent: process.env.ADS_TXT_PUBLISHER_LINE || 'google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0',
      adsenseClientId: '',
      googleSiteVerification: '',
      workingHours: [
        { key: 'mon', dayAr: 'الإثنين', dayFr: 'Lundi', dayMa: 'Tnin', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true },
        { key: 'tue', dayAr: 'الثلاثاء', dayFr: 'Mardi', dayMa: 'Tlat', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true },
        { key: 'wed', dayAr: 'الأربعاء', dayFr: 'Mercredi', dayMa: 'Larb3', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true },
        { key: 'thu', dayAr: 'الخميس', dayFr: 'Jeudi', dayMa: 'Lkhmis', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true },
        { key: 'fri', dayAr: 'الجمعة', dayFr: 'Vendredi', dayMa: 'Jem3a', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true },
        { key: 'sat', dayAr: 'السبت', dayFr: 'Samedi', dayMa: 'Sebt', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true },
        { key: 'sun', dayAr: 'الأحد', dayFr: 'Dimanche', dayMa: 'L7ed', hoursAr: '11:00 صباحاً — 10:00 ليلاً', hoursFr: '11h00 — 22h00', hoursMa: '11:00 Sba7 — 22:00 Lil', isOpen: true }
      ]
    },
    services: [
      { id: 'haircut', icon: '✂️', price: 70, durationMin: 35, active: true, nameAr: 'حلاقة رأس', nameFr: 'Coupe de Cheveux', nameMa: '7sana d Ras', descAr: 'قص وتدريج احترافي يناسب ملامح وجهك مع غسيل وتصفيف عصري', descFr: 'Coupe sur mesure, dégradé de précision, shampoing relaxant et coiffage', descMa: 'Dégradé wla coupe 3la 7sab wejhek m3a ghsil d cha3r w brushing pro' },
      { id: 'beard', icon: '🪒', price: 45, durationMin: 30, active: true, nameAr: 'حلاقة لحية', nameFr: 'Taille de Barbe', nameMa: '7sana d L7ya', descAr: 'تحديد وتنعيم اللحية بالبخار الدافئ والفوطة الساخنة وزيوت طبيعية', descFr: 'Traçage précis au rasoir, serviette chaude à la vapeur et huile nourrissante', descMa: 'T7did w traçage m9ad b lmos, fouta skhouna b lbokhar w zit tabi3i' },
      { id: 'facial', icon: '✨', price: 90, durationMin: 40, active: true, nameAr: 'تنظيف بشرة', nameFr: 'Soin du Visage', nameMa: 'Tandif Lbachra', descAr: 'تنظيف عميق بالبخار، إزالة الرؤوس السوداء، قناع الفحم وترطيب منعش', descFr: 'Nettoyage profond vapeur, extraction points noirs, masque charbon & hydratation', descMa: 'Nettoyage 3ami9 b lbokhar, t7yad les points noirs, masque k7el w tartib' },
      { id: 'trim', icon: '📐', price: 40, durationMin: 30, active: true, nameAr: 'تعديل وتحديد', nameFr: 'Contours & Finition', nameMa: 'Ta3dil & Traçage', descAr: 'تعديل دقيق لأطراف الشعر واللحية وترتيب المظهر السريع بأعلى إتقان', descFr: 'Retouche rapide et nette des contours cheveux et barbe pour un look impeccable', descMa: 'Ta3dil khfif w m9ad l jnab cha3r w l7ya bach tb9a dayman n9i w frais' },
      { id: 'protein', icon: '💎', price: 250, durationMin: 45, active: true, nameAr: 'بروتين الشعر', nameFr: 'Protéine Capillaire', nameMa: 'Protéine d Cha3r', descAr: 'جلسة معالجة وتنعيم وتغذية الشعر بالبروتين الأصلي للمعان وانسيابية تدوم', descFr: 'Soin lissant et réparateur intense à la protéine pour des cheveux souples et brillants', descMa: 'Soin d protéine asli kayrطب cha3r w kay3tih lam3an w rtoubiya katdoum' }
    ],
    products: [
      { id: 'p_pomade', price: 120, stock: 25, active: true, image: '/images/prod-pomade.jpg', tagAr: 'الأكثر مبيعاً', tagFr: 'Best-Seller', tagMa: 'Top Mabi3at', nameAr: 'واكس وبوماد Sola المطفي (Matte Clay)', nameFr: 'Cire Coiffante Matte Clay Sola', nameMa: 'Cire & Pomade Matte Clay Sola', descAr: 'ثبات قوي ومظهر طبيعي غير لامع يدوم طوال اليوم برائحة رجالية فاخرة.', descFr: 'Fixation forte et fini mat naturel longue durée au parfum masculin raffiné.', descMa: 'Katched cha3r mzyan بلا لمعان زايد وبريحة رجالية واعرة كتبقى النهار كامل.' },
      { id: 'p_beardoil', price: 140, stock: 18, active: true, image: '/images/prod-beardoil.jpg', tagAr: 'طبيعي 100%', tagFr: '100% Argan Pur', tagMa: '100% Tabi3i', nameAr: 'زيت الأركان المغربي الملكي للحية', nameFr: 'Huile à Barbe Royale à l’Argan', nameMa: 'Zit Argan Malaki l L7ya', descAr: 'ينعم اللحية، يمنع الحكة والتقصف، ويمنحها لمعاناً صحياً وعطراً خشبياً دافئاً.', descFr: 'Adoucit, nourrit en profondeur et parfume délicatement votre barbe.', descMa: 'Kayrteb l7ya, kay7iyed l7ekka w kay3tiha ri7a w mander n9i بزاف.' },
      { id: 'p_protein', price: 190, stock: 12, active: true, image: '/images/prod-protein.jpg', tagAr: 'عناية احترافية', tagFr: 'Soin Pro', tagMa: '3inaya Pro', nameAr: 'سيروم البروتين والكيراتين المغذي للشعر', nameFr: 'Sérum Capillaire Protéine & Kératine', nameMa: 'Sérum Protéine & Kératine d Cha3r', descAr: 'يحافظ على نتائج جلسة البروتين ويحمي الشعر من الجفاف والحرارة.', descFr: 'Prolonge l’effet du soin protéine, protège et fait briller les cheveux.', descMa: 'Kay7afed 3la cha3rek men ba3d lprotéine w kay7mih men chmch w nchoufiya.' },
      { id: 'p_scrub', price: 110, stock: 20, active: true, image: '/images/prod-facescrub.jpg', tagAr: 'نضارة الوجه', tagFr: 'Purifiant', tagMa: 'Safa2 Lwejh', nameAr: 'غسول ومقشر الفحم النشط للبشرة', nameFr: 'Nettoyant & Gommage Visage au Charbon', nameMa: 'Ghasoul w Gommage d Lfa7m l Lbachra', descAr: 'ينظف المسام بعمق ويزيل الدهون الزائدة والرؤوس السوداء لبشرة صافية.', descFr: 'Désincruste les pores, élimine l’excès de sébum et ravive le teint.', descMa: 'Kayn9i lmasam men l3om9 w kay7iyed les points noirs w dhouniyat.' },
      { id: 'p_pack', price: 480, stock: 10, active: true, image: '/images/products-collection.jpg', tagAr: 'توفير خاص VIP', tagFr: 'Pack VIP', tagMa: 'Pack VIP', nameAr: 'المجموعة الكاملة للعناية الرجالية (4 منتوجات)', nameFr: 'Coffret Complet Sola Grooming (4 Produits)', nameMa: 'Pack Kamel Sola Grooming (4 Mantoujat)', descAr: 'احصل على البوماد + زيت اللحية + سيروم البروتين + غسول الفحم بسعر تفضيلي.', descFr: 'Cire Matte + Huile Barbe + Sérum Protéine + Soin Charbon à tarif avantageux.', descMa: 'Khod Cire + Zit L7ya + Sérum Protéine + Ghasoul Lfa7m b taman mna9ess!' }
    ]
  };
}

function getInitialAdminCredentials() {
  const user = cleanText(process.env.INITIAL_ADMIN_USER || 'admin', 40) || 'admin';
  const pass = process.env.INITIAL_ADMIN_PASSWORD || 'Sola@Admin2026!';
  return { user, pass };
}

function loadStore() {
  const defaults = getDefaultCatalog();
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      let upgraded = false;
      const initCreds = getInitialAdminCredentials();

      if (!parsed.admin || !String(parsed.admin.passwordHash || '').startsWith('scrypt$')) {
        parsed.admin = {
          username: (parsed.admin && parsed.admin.username) || initCreds.user,
          passwordHash: hashPasswordStrong(initCreds.pass),
          sessions: []
        };
        upgraded = true;
      }
      // Prune expired sessions automatically (#3)
      const now = Date.now();
      const validSessions = (parsed.admin.sessions || []).filter(s => s && s.expiresAt && s.expiresAt > now);
      if (validSessions.length !== (parsed.admin.sessions || []).length) {
        parsed.admin.sessions = validSessions;
        upgraded = true;
      }
      if (!parsed.settings) {
        parsed.settings = { ...defaults.settings };
        upgraded = true;
      } else if (parsed.settings.adsTxtContent === undefined) {
        parsed.settings.adsTxtContent = defaults.settings.adsTxtContent;
        upgraded = true;
      }
      if (!Array.isArray(parsed.services)) { parsed.services = defaults.services; upgraded = true; }
      if (!Array.isArray(parsed.products)) { parsed.products = defaults.products; upgraded = true; }
      if (!Array.isArray(parsed.bookings)) { parsed.bookings = []; upgraded = true; }
      if (!Array.isArray(parsed.orders)) { parsed.orders = []; upgraded = true; }
      if (upgraded) saveStore(parsed);
      return parsed;
    }
  } catch (_) {}

  const initCreds = getInitialAdminCredentials();
  const initial = {
    admin: {
      username: initCreds.user,
      passwordHash: hashPasswordStrong(initCreds.pass),
      sessions: []
    },
    settings: defaults.settings,
    services: defaults.services,
    products: defaults.products,
    bookings: [],
    orders: []
  };
  saveStore(initial);
  return initial;
}

function saveStore(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
}

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '').slice(-9);
}

// Fix #6: High-entropy non-guessable 8-char alphanumeric Booking Code (e.g. SOLA-8F4K92B1 — 2.8 trillion combinations!)
function generateBookingCode(existingBookings) {
  const codes = new Set(existingBookings.map(b => b.code));
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code = '';
  do {
    const bytes = crypto.randomBytes(8);
    let suffix = '';
    for (let i = 0; i < 8; i++) suffix += alphabet[bytes[i] % alphabet.length];
    code = `SOLA-${suffix}`;
  } while (codes.has(code));
  return code;
}

// Fix #3, #5, #10: Require Admin Auth via HttpOnly Cookie (or Bearer) + Session Expiry + CSRF Check on state-changing methods
function requireAdmin(req, res, next) {
  const cookies = parseCookies(req);
  const authHeader = req.headers.authorization || '';
  const bearerTok = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const token = cookies[SESSION_COOKIE_NAME] || bearerTok;

  if (!token) {
    return res.status(401).json({ error: 'UNAUTHORIZED' });
  }

  const store = loadStore();
  const now = Date.now();
  const session = (store.admin.sessions || []).find(s => s.token === token && s.expiresAt > now);
  if (!session) {
    clearSessionCookie(res);
    return res.status(401).json({ error: 'SESSION_EXPIRED' });
  }

  // CSRF defense for state-mutating requests when authenticated via Cookie (#10)
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && cookies[SESSION_COOKIE_NAME]) {
    const csrfHeader = req.headers['x-csrf-token'] || '';
    if (!session.csrfToken || csrfHeader !== session.csrfToken) {
      writeAuditLog('CSRF_VALIDATION_FAILED', req, { path: req.path });
      return res.status(403).json({ error: 'CSRF_TOKEN_INVALID' });
    }
  }

  req.adminToken = token;
  req.csrfToken = session.csrfToken;
  next();
}

// Fix #11: Strict Image Upload Validation (MIME whitelist + 2MB decoded cap + Magic Bytes binary signature check + random filename)
function hasValidImageMagicBytes(buf, ext) {
  if (!buf || buf.length < 12) return false;
  if (ext === 'png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (ext === 'jpg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === 'gif') {
    return buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38;
  }
  if (ext === 'webp') {
    return (
      buf.slice(0, 4).toString('ascii') === 'RIFF' &&
      buf.slice(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function saveBase64Image(dataUri) {
  const match = String(dataUri || '').match(/^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  const buffer = Buffer.from(match[2], 'base64');
  // Enforce 2 MB max decoded file size
  if (buffer.length === 0 || buffer.length > 2 * 1024 * 1024) return null;
  // Verify real binary Magic Bytes (prevents disguised HTML/JS/SVG polyglot uploads)
  if (!hasValidImageMagicBytes(buffer, ext)) return null;

  const filename = `img_${crypto.randomBytes(12).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, filename), buffer);
  return `/uploads/${filename}`;
}

/* =========================================================
   PUBLIC WEBSITE API
   ========================================================= */

app.get('/api/public-config', publicReadLimiter, (req, res) => {
  const store = loadStore();
  const publicSettings = { ...store.settings };
  delete publicSettings.telegramBotToken;
  delete publicSettings.telegramChatId;
  res.json({
    settings: publicSettings,
    services: store.services.filter(s => s.active !== false),
    products: store.products.filter(p => p.active !== false && (p.stock === undefined || p.stock > 0))
  });
});

async function sendServerTelegramAlert(store, text) {
  const s = (store && store.settings) || {};
  if (s.telegramEnabled === false) return false;
  const botToken = String(process.env.TELEGRAM_BOT_TOKEN || s.telegramBotToken || '').trim();
  const chatId = String(process.env.TELEGRAM_CHAT_ID || s.telegramChatId || '').trim();
  if (!botToken || !chatId) return false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true })
    });
    return r.ok;
  } catch (_) {
    return false;
  }
}

app.get('/api/state', publicReadLimiter, (req, res) => {
  const store = loadStore();
  const rawDate = req.query.date ? String(req.query.date) : getTodayMoroccoStr();
  const date = isValidDateStr(rawDate) ? rawDate : getTodayMoroccoStr();
  const today = getTodayMoroccoStr();

  const nonCancelled = store.bookings.filter(b => b.status !== 'cancelled');
  const isBlockedDate = (store.settings.blockedDates || []).includes(date);

  const confirmedOnDate = store.bookings
    .filter(b => b.status === 'confirmed' && b.date === date)
    .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));

  const bookedSlots = isBlockedDate ? ['ALL_BLOCKED'] : confirmedOnDate.map(b => b.time);
  const todayCount = nonCancelled.filter(b => b.date === today).length;
  const baseClients = Number(store.settings.baseHistoricalClients) || 0;

  res.json({
    totalClientsBooked: baseClients + nonCancelled.length,
    todayBookingsCount: todayCount,
    activeBookingsCount: nonCancelled.length,
    bookingEnabled: store.settings.bookingEnabled !== false,
    isBlockedDate,
    bookedSlots,
    confirmedTimesOnDate: confirmedOnDate.map(b => b.time),
    serverTime: new Date().toISOString()
  });
});

// Fix #7 & #12: Strict Server Validation & Server-Authoritative Pricing on Booking Creation
app.post('/api/bookings', publicWriteLimiter, (req, res) => {
  const body = req.body || {};
  const cleanName = cleanText(body.name, 60);
  const cleanPhone = cleanText(body.phone, 24);
  const date = cleanText(body.date, 10);
  const time = cleanText(body.time, 5);
  const services = Array.isArray(body.services) ? body.services.slice(0, 10).map(s => cleanText(s, 30)) : [];

  if (!cleanName || cleanName.length < 2) return res.status(400).json({ error: 'MISSING_NAME' });
  if (!cleanPhone || normalizePhone(cleanPhone).length < 8) return res.status(400).json({ error: 'INVALID_PHONE' });
  if (services.length === 0) return res.status(400).json({ error: 'MISSING_SERVICES' });
  if (!isValidDateStr(date) || !isValidTimeStr(time)) return res.status(400).json({ error: 'INVALID_DATETIME' });

  const store = loadStore();
  if (store.settings.bookingEnabled === false || (store.settings.blockedDates || []).includes(date)) {
    return res.status(403).json({ error: 'DATE_CLOSED' });
  }

  // Verify ALL requested services exist & are active in server catalog (NEVER fall back to client totalPrice!)
  const activeServicesMap = new Map(
    store.services.filter(s => s.active !== false).map(s => [s.id, s])
  );
  const uniqueServiceIds = [...new Set(services)];
  let calcPrice = 0;
  let calcDuration = 0;
  for (const sid of uniqueServiceIds) {
    const srv = activeServicesMap.get(sid);
    if (!srv) return res.status(400).json({ error: 'INVALID_SERVICE_ID' });
    calcPrice += Number(srv.price) || 0;
    calcDuration += Number(srv.durationMin) || 35;
  }

  const alreadyBooked = store.bookings.find(
    b => b.status === 'confirmed' && b.date === date && b.time === time
  );
  if (alreadyBooked) return res.status(409).json({ error: 'SLOT_ALREADY_BOOKED' });

  const nowMaStr = getTodayMoroccoStr();
  const nowUtc = Date.now() + new Date().getTimezoneOffset() * 60000;
  const nowMa = new Date(nowUtc + 3600000);
  const nowMins = nowMa.getHours() * 60 + nowMa.getMinutes();
  const [targetH, targetM] = time.split(':').map(Number);
  const targetMins = targetH * 60 + targetM;

  const peopleAhead = store.bookings.filter(b => {
    if (b.status !== 'confirmed' || b.date !== date) return false;
    const [bh, bm] = String(b.time || '').split(':').map(Number);
    const bMins = (bh || 0) * 60 + (bm || 0);
    if (date === nowMaStr && bMins + 35 < nowMins) return false;
    return bMins < targetMins;
  }).length;

  const code = generateBookingCode(store.bookings);
  const clientSecret = crypto.randomBytes(16).toString('hex');
  const booking = {
    id: 'bk_' + crypto.randomBytes(8).toString('hex'),
    code,
    clientSecret,
    name: cleanName,
    phone: cleanPhone,
    services: uniqueServiceIds,
    date,
    time,
    totalPrice: calcPrice,
    totalDuration: calcDuration,
    peopleAhead,
    status: 'confirmed',
    createdAt: new Date().toISOString()
  };

  store.bookings.push(booking);
  saveStore(store);

  const srvNames = uniqueServiceIds.map(sid => {
    const found = activeServicesMap.get(sid);
    return found ? `${found.icon || '💈'} ${found.nameAr}` : sid;
  }).join(' + ');

  sendServerTelegramAlert(
    store,
    `💈 حجز موعد جديد — ${store.settings.salonName || 'SOLA BARBERSHOP'}\n━━━━━━━━━━━━━━━━━━\n🔖 كود الحجز: ${booking.code}\n👤 الزبون: ${booking.name}\n📞 الهاتف: ${booking.phone}\n✂️ الخدمات: ${srvNames}\n📅 التاريخ: ${booking.date}\n⏰ الساعة: ${booking.time}\n👥 قبله في الموعد: ${peopleAhead}\n💰 المجموع: ${booking.totalPrice} DH`
  );

  const nonCancelled = store.bookings.filter(b => b.status !== 'cancelled');
  res.status(201).json({
    booking,
    peopleAhead,
    totalClientsBooked: (Number(store.settings.baseHistoricalClients) || 0) + nonCancelled.length
  });
});

// Helper: Mask customer PII on public booking responses so phone numbers are never exposed (#6)
function toSafePublicBooking(bk) {
  const digits = String(bk.phone || '').replace(/\D/g, '');
  const maskedPhone = digits.length >= 4 ? `******${digits.slice(-4)}` : '****';
  return {
    id: bk.id,
    code: bk.code,
    name: bk.name,
    phone: maskedPhone,
    services: bk.services,
    date: bk.date,
    time: bk.time,
    totalPrice: bk.totalPrice,
    totalDuration: bk.totalDuration,
    status: bk.status,
    notifiedAtMs: bk.notifiedAtMs || 0
  };
}

// Fix #6: Prevent IDOR / Phone Enumeration — Lookup requires high-entropy Booking Code (`SOLA-XXXXXXXX`), never raw phone alone!
app.get('/api/bookings/lookup', publicReadLimiter, (req, res) => {
  const rawQuery = cleanText(req.query.q, 40).toUpperCase();
  if (!rawQuery || !rawQuery.startsWith('SOLA-')) {
    return res.json({ bookings: [] });
  }
  const store = loadStore();
  const matches = store.bookings
    .filter(b => b.status === 'confirmed' && b.code.toUpperCase() === rawQuery)
    .map(toSafePublicBooking);

  res.json({ bookings: matches });
});

// Fix #6: Status check requires matching `code` (or `secret`), never sequential/seed `id` alone!
app.get('/api/bookings/status', publicReadLimiter, (req, res) => {
  const code = cleanText(req.query.code, 30).toUpperCase();
  const secret = cleanText(req.query.secret, 40);
  if (!code) return res.status(400).json({ error: 'CODE_REQUIRED' });

  const store = loadStore();
  const bk = store.bookings.find(
    b => b.code.toUpperCase() === code && (!b.clientSecret || !secret || b.clientSecret === secret)
  );
  if (!bk) return res.status(404).json({ error: 'NOT_FOUND' });
  res.json({ booking: toSafePublicBooking(bk) });
});

// Fix #6: Cancel booking requires exact high-entropy `code` (cannot cancel by `id` alone!)
app.post('/api/bookings/cancel', publicWriteLimiter, (req, res) => {
  const code = cleanText(req.body && req.body.code, 30).toUpperCase();
  if (!code || !code.startsWith('SOLA-')) {
    return res.status(400).json({ error: 'BOOKING_CODE_REQUIRED' });
  }

  const store = loadStore();
  const target = store.bookings.find(
    b => b.status === 'confirmed' && b.code.toUpperCase() === code
  );
  if (!target) return res.status(404).json({ error: 'BOOKING_NOT_FOUND' });

  target.status = 'cancelled';
  target.cancelledAt = new Date().toISOString();
  saveStore(store);

  sendServerTelegramAlert(
    store,
    `❌ إلغاء حجز موعد — ${store.settings.salonName || 'SOLA BARBERSHOP'}\n━━━━━━━━━━━━━━━━━━\n🔖 كود الحجز الملغى: ${target.code}\n👤 الزبون: ${target.name}\n📅 التاريخ: ${target.date}  •  ⏰ الساعة: ${target.time}`
  );

  const nonCancelled = store.bookings.filter(b => b.status !== 'cancelled');
  res.json({
    success: true,
    cancelledBooking: toSafePublicBooking(target),
    totalClientsBooked: (Number(store.settings.baseHistoricalClients) || 0) + nonCancelled.length
  });
});

// Fix #7 & #12: Store Orders — Strict Positive Integer Quantities + 100% Server-Calculated Product Prices & Totals!
app.post('/api/orders', publicWriteLimiter, (req, res) => {
  const body = req.body || {};
  const customerName = cleanText(body.customerName, 60) || 'زبون المتجر';
  const customerPhone = cleanText(body.customerPhone, 24);
  const rawItems = Array.isArray(body.items) ? body.items : [];

  if (!customerPhone || normalizePhone(customerPhone).length < 8) {
    return res.status(400).json({ error: 'INVALID_PHONE' });
  }
  if (rawItems.length === 0 || rawItems.length > 25) {
    return res.status(400).json({ error: 'INVALID_CART' });
  }

  const store = loadStore();
  const verifiedItems = [];
  let serverCalculatedTotal = 0;

  for (const rawIt of rawItems) {
    const pid = cleanText(rawIt && rawIt.id, 40);
    const qty = Number(rawIt && rawIt.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) {
      return res.status(400).json({ error: 'INVALID_ITEM_QUANTITY' });
    }
    const catalogProd = store.products.find(p => p.id === pid && p.active !== false);
    if (!catalogProd) {
      return res.status(400).json({ error: 'PRODUCT_NOT_AVAILABLE' });
    }
    if (typeof catalogProd.stock === 'number' && catalogProd.stock < qty) {
      return res.status(409).json({ error: 'INSUFFICIENT_STOCK', productId: pid });
    }
    const unitPrice = Number(catalogProd.price) || 0;
    verifiedItems.push({
      id: catalogProd.id,
      name: catalogProd.nameAr,
      price: unitPrice,
      qty
    });
    serverCalculatedTotal += unitPrice * qty;
  }

  // Deduct verified positive stock
  verifiedItems.forEach(vi => {
    const p = store.products.find(x => x.id === vi.id);
    if (p && typeof p.stock === 'number') {
      p.stock = Math.max(0, p.stock - vi.qty);
    }
  });

  const orderCode = 'ORD-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const order = {
    id: 'ord_' + crypto.randomBytes(8).toString('hex'),
    orderCode,
    customerName,
    customerPhone,
    items: verifiedItems,
    totalAmount: serverCalculatedTotal,
    status: 'pending',
    createdAt: new Date().toISOString()
  };

  store.orders.push(order);
  saveStore(store);

  const ordItemsTxt = verifiedItems.map(it => `  • ${it.name} (×${it.qty}) = ${it.price * it.qty} DH`).join('\n');
  sendServerTelegramAlert(
    store,
    `🛍️ طلب مبيعات جديد من المتجر — ${store.settings.salonName || 'SOLA BARBERSHOP'}\n━━━━━━━━━━━━━━━━━━\n📦 رقم الطلب: ${order.orderCode}\n👤 الزبون: ${order.customerName}\n📞 الهاتف: ${order.customerPhone}\n🧴 المنتوجات:\n${ordItemsTxt}\n💰 المجموع الكلي المحسوب: ${order.totalAmount} DH`
  );

  res.status(201).json({ success: true, order });
});

/* =========================================================
   ADMIN AUTHENTICATION & FULL CONTROL DASHBOARD API
   ========================================================= */

app.post('/api/admin/login', loginLimiter, (req, res) => {
  const username = cleanText(req.body && req.body.username, 50);
  const password = String((req.body && req.body.password) || '');
  const store = loadStore();

  const validUser = username.toLowerCase() === String(store.admin.username).toLowerCase();
  const validPass = verifyPasswordStrong(password, store.admin.passwordHash);

  if (!validUser || !validPass) {
    writeAuditLog('ADMIN_LOGIN_FAILED', req, { attemptedUser: username });
    return res.status(401).json({ error: 'INVALID_CREDENTIALS' });
  }

  const token = crypto.randomBytes(32).toString('hex');
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const now = Date.now();

  store.admin.sessions = (store.admin.sessions || [])
    .filter(s => s.expiresAt > now)
    .slice(-8);
  store.admin.sessions.push({
    token,
    csrfToken,
    createdAt: new Date(now).toISOString(),
    expiresAt: now + SESSION_TTL_MS
  });
  saveStore(store);

  setSessionCookie(res, req, token);
  writeAuditLog('ADMIN_LOGIN_SUCCESS', req, { adminUser: store.admin.username });

  res.json({
    success: true,
    csrfToken,
    username: store.admin.username
  });
});

app.post('/api/admin/logout', requireAdmin, (req, res) => {
  const store = loadStore();
  store.admin.sessions = (store.admin.sessions || []).filter(s => s.token !== req.adminToken);
  saveStore(store);
  clearSessionCookie(res);
  writeAuditLog('ADMIN_LOGOUT', req, {});
  res.json({ success: true });
});

app.get('/api/admin/dashboard', requireAdmin, (req, res) => {
  const store = loadStore();
  const today = getTodayMoroccoStr();

  const confirmedBookings = store.bookings.filter(b => b.status === 'confirmed');
  const completedBookings = store.bookings.filter(b => b.status === 'completed');
  const cancelledBookings = store.bookings.filter(b => b.status === 'cancelled');
  const todayBookings = store.bookings.filter(b => b.date === today && b.status !== 'cancelled');

  const bookingsRevenue = [...confirmedBookings, ...completedBookings].reduce(
    (sum, b) => sum + (Number(b.totalPrice) || 0),
    0
  );
  const storeRevenue = store.orders
    .filter(o => o.status !== 'cancelled')
    .reduce((sum, o) => sum + (Number(o.totalAmount) || 0), 0);

  // Never send raw telegramBotToken back in plaintext if configured — mask it unless updated
  const safeSettings = { ...store.settings };
  if (safeSettings.telegramBotToken) {
    safeSettings.telegramBotToken = '••••••••' + String(safeSettings.telegramBotToken).slice(-4);
  }

  res.json({
    adminUsername: store.admin.username,
    csrfToken: req.csrfToken,
    todayDate: today,
    stats: {
      totalBookingsAll: store.bookings.length,
      confirmedCount: confirmedBookings.length,
      completedCount: completedBookings.length,
      cancelledCount: cancelledBookings.length,
      todayCount: todayBookings.length,
      bookingsRevenue,
      ordersCount: store.orders.length,
      pendingOrdersCount: store.orders.filter(o => o.status === 'pending').length,
      storeRevenue,
      publicCounterValue:
        (Number(store.settings.baseHistoricalClients) || 0) +
        confirmedBookings.length +
        completedBookings.length
    },
    settings: safeSettings,
    services: store.services,
    products: store.products,
    bookings: [...store.bookings].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')),
    orders: [...store.orders].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
  });
});

app.post('/api/admin/bookings', requireAdmin, (req, res) => {
  const body = req.body || {};
  const name = cleanText(body.name, 60);
  const phone = cleanText(body.phone, 24);
  const date = cleanText(body.date, 10);
  const time = cleanText(body.time, 5);
  if (!name || !isValidDateStr(date) || !isValidTimeStr(time)) {
    return res.status(400).json({ error: 'MISSING_OR_INVALID_FIELDS' });
  }
  const store = loadStore();
  const code = generateBookingCode(store.bookings);
  const booking = {
    id: 'bk_' + crypto.randomBytes(8).toString('hex'),
    code,
    name,
    phone,
    services: Array.isArray(body.services) && body.services.length ? body.services.map(s => cleanText(s, 30)) : ['haircut'],
    date,
    time,
    totalPrice: Math.max(0, Number(body.totalPrice) || 0),
    status: ['confirmed', 'completed', 'cancelled'].includes(body.status) ? body.status : 'confirmed',
    createdAt: new Date().toISOString()
  };
  store.bookings.push(booking);
  saveStore(store);
  writeAuditLog('ADMIN_BOOKING_CREATE', req, { bookingId: booking.id });
  res.status(201).json({ success: true, booking });
});

app.put('/api/admin/bookings/:id', requireAdmin, (req, res) => {
  const store = loadStore();
  const bk = store.bookings.find(b => b.id === req.params.id);
  if (!bk) return res.status(404).json({ error: 'NOT_FOUND' });

  const body = req.body || {};
  if (body.name !== undefined) bk.name = cleanText(body.name, 60);
  if (body.phone !== undefined) bk.phone = cleanText(body.phone, 24);
  if (Array.isArray(body.services)) bk.services = body.services.map(s => cleanText(s, 30));
  if (body.date !== undefined && isValidDateStr(body.date)) bk.date = body.date;
  if (body.time !== undefined && isValidTimeStr(body.time)) bk.time = body.time;
  if (body.totalPrice !== undefined) bk.totalPrice = Math.max(0, Number(body.totalPrice) || 0);
  if (body.status !== undefined && ['confirmed', 'completed', 'cancelled'].includes(body.status)) {
    bk.status = body.status;
  }

  saveStore(store);
  writeAuditLog('ADMIN_BOOKING_UPDATE', req, { bookingId: bk.id, status: bk.status });
  res.json({ success: true, booking: bk });
});

app.delete('/api/admin/bookings/:id', requireAdmin, (req, res) => {
  const store = loadStore();
  store.bookings = store.bookings.filter(b => b.id !== req.params.id);
  saveStore(store);
  writeAuditLog('ADMIN_BOOKING_DELETE', req, { bookingId: req.params.id });
  res.json({ success: true });
});

app.post('/api/admin/bookings/:id/notify', requireAdmin, (req, res) => {
  const store = loadStore();
  const bk = store.bookings.find(b => b.id === req.params.id);
  if (!bk) return res.status(404).json({ error: 'NOT_FOUND' });
  bk.notifiedAtMs = Date.now();
  saveStore(store);
  res.json({ success: true, booking: bk });
});

app.post('/api/admin/products', requireAdmin, (req, res) => {
  const store = loadStore();
  const body = req.body || {};

  let imagePath = cleanText(body.image, 200) || '/images/prod-pomade.jpg';
  if (body.imageBase64 && String(body.imageBase64).startsWith('data:image/')) {
    const saved = saveBase64Image(body.imageBase64);
    if (!saved) return res.status(400).json({ error: 'INVALID_IMAGE_FILE' });
    imagePath = saved;
  }

  const nameAr = cleanText(body.nameAr || 'منتوج جديد', 90);
  const newProd = {
    id: 'prod_' + crypto.randomBytes(6).toString('hex'),
    price: Math.max(0, Number(body.price) || 100),
    stock: body.stock !== undefined ? Math.max(0, Math.floor(Number(body.stock) || 0)) : 20,
    active: body.active !== false,
    image: imagePath,
    tagAr: cleanText(body.tagAr || 'جديد', 40),
    tagFr: cleanText(body.tagFr || body.tagAr || 'Nouveau', 40),
    tagMa: cleanText(body.tagMa || body.tagAr || 'Jdid', 40),
    nameAr,
    nameFr: cleanText(body.nameFr || nameAr, 90),
    nameMa: cleanText(body.nameMa || body.nameFr || nameAr, 90),
    descAr: cleanText(body.descAr, 300),
    descFr: cleanText(body.descFr || body.descAr, 300),
    descMa: cleanText(body.descMa || body.descAr, 300)
  };

  store.products.unshift(newProd);
  saveStore(store);
  writeAuditLog('ADMIN_PRODUCT_CREATE', req, { productId: newProd.id });
  res.status(201).json({ success: true, product: newProd });
});

app.put('/api/admin/products/:id', requireAdmin, (req, res) => {
  const store = loadStore();
  const prod = store.products.find(p => p.id === req.params.id);
  if (!prod) return res.status(404).json({ error: 'PRODUCT_NOT_FOUND' });

  const body = req.body || {};
  if (body.imageBase64 && String(body.imageBase64).startsWith('data:image/')) {
    const saved = saveBase64Image(body.imageBase64);
    if (!saved) return res.status(400).json({ error: 'INVALID_IMAGE_FILE' });
    prod.image = saved;
  } else if (body.image !== undefined && String(body.image).trim()) {
    prod.image = cleanText(body.image, 200);
  }

  ['nameAr', 'nameFr', 'nameMa', 'descAr', 'descFr', 'descMa', 'tagAr', 'tagFr', 'tagMa'].forEach(f => {
    if (body[f] !== undefined) prod[f] = cleanText(body[f], 300);
  });

  if (body.price !== undefined) prod.price = Math.max(0, Number(body.price) || 0);
  if (body.stock !== undefined) prod.stock = Math.max(0, Math.floor(Number(body.stock) || 0));
  if (body.active !== undefined) prod.active = Boolean(body.active);

  saveStore(store);
  writeAuditLog('ADMIN_PRODUCT_UPDATE', req, { productId: prod.id });
  res.json({ success: true, product: prod });
});

app.delete('/api/admin/products/:id', requireAdmin, (req, res) => {
  const store = loadStore();
  store.products = store.products.filter(p => p.id !== req.params.id);
  saveStore(store);
  writeAuditLog('ADMIN_PRODUCT_DELETE', req, { productId: req.params.id });
  res.json({ success: true });
});

app.post('/api/admin/services', requireAdmin, (req, res) => {
  const store = loadStore();
  const body = req.body || {};
  const nameAr = cleanText(body.nameAr || 'خدمة جديدة', 80);
  const srv = {
    id: 'srv_' + crypto.randomBytes(6).toString('hex'),
    icon: cleanText(body.icon || '💈', 12),
    price: Math.max(0, Number(body.price) || 50),
    durationMin: Math.max(5, Number(body.durationMin) || 30),
    active: body.active !== false,
    nameAr,
    nameFr: cleanText(body.nameFr || nameAr, 80),
    nameMa: cleanText(body.nameMa || body.nameFr || nameAr, 80),
    descAr: cleanText(body.descAr, 240),
    descFr: cleanText(body.descFr || body.descAr, 240),
    descMa: cleanText(body.descMa || body.descAr, 240)
  };
  store.services.push(srv);
  saveStore(store);
  writeAuditLog('ADMIN_SERVICE_CREATE', req, { serviceId: srv.id });
  res.status(201).json({ success: true, service: srv });
});

app.put('/api/admin/services/:id', requireAdmin, (req, res) => {
  const store = loadStore();
  const srv = store.services.find(s => s.id === req.params.id);
  if (!srv) return res.status(404).json({ error: 'SERVICE_NOT_FOUND' });

  const body = req.body || {};
  ['icon', 'nameAr', 'nameFr', 'nameMa', 'descAr', 'descFr', 'descMa'].forEach(f => {
    if (body[f] !== undefined) srv[f] = cleanText(body[f], 240);
  });
  if (body.price !== undefined) srv.price = Math.max(0, Number(body.price) || 0);
  if (body.durationMin !== undefined) srv.durationMin = Math.max(5, Number(body.durationMin) || 20);
  if (body.active !== undefined) srv.active = Boolean(body.active);

  saveStore(store);
  writeAuditLog('ADMIN_SERVICE_UPDATE', req, { serviceId: srv.id });
  res.json({ success: true, service: srv });
});

app.delete('/api/admin/services/:id', requireAdmin, (req, res) => {
  const store = loadStore();
  store.services = store.services.filter(s => s.id !== req.params.id);
  saveStore(store);
  writeAuditLog('ADMIN_SERVICE_DELETE', req, { serviceId: req.params.id });
  res.json({ success: true });
});

app.put('/api/admin/orders/:id', requireAdmin, (req, res) => {
  const store = loadStore();
  const ord = store.orders.find(o => o.id === req.params.id);
  if (!ord) return res.status(404).json({ error: 'ORDER_NOT_FOUND' });
  if (req.body && ['pending', 'delivered', 'cancelled'].includes(req.body.status)) {
    ord.status = req.body.status;
  }
  saveStore(store);
  writeAuditLog('ADMIN_ORDER_UPDATE', req, { orderId: ord.id, status: ord.status });
  res.json({ success: true, order: ord });
});

app.delete('/api/admin/orders/:id', requireAdmin, (req, res) => {
  const store = loadStore();
  store.orders = store.orders.filter(o => o.id !== req.params.id);
  saveStore(store);
  writeAuditLog('ADMIN_ORDER_DELETE', req, { orderId: req.params.id });
  res.json({ success: true });
});

app.put('/api/admin/settings', requireAdmin, (req, res) => {
  const store = loadStore();
  const body = req.body || {};

  const allowed = [
    'salonName', 'phoneDisplay', 'whatsappNumber', 'instagramUrl', 'instagramHandle',
    'mapCoords', 'mapPlaceUrl', 'baseHistoricalClients', 'bookingEnabled', 'blockedDates',
    'workingHours', 'heroBadgeAr', 'heroBadgeFr', 'heroBadgeMa', 'heroTitleStartAr',
    'heroTitleStartFr', 'heroTitleStartMa', 'heroSubtitleAr', 'heroSubtitleFr',
    'heroSubtitleMa', 'storeTitleAr', 'storeTitleFr', 'storeTitleMa', 'storeSubtitleAr',
    'storeSubtitleFr', 'storeSubtitleMa', 'heroImage', 'vibeCards', 'faqItems',
    'telegramEnabled', 'telegramChatId', 'adsTxtContent', 'adsenseClientId', 'googleSiteVerification'
  ];

  allowed.forEach(k => {
    if (body[k] !== undefined) {
      store.settings[k] = k === 'baseHistoricalClients' ? Math.max(0, Number(body[k]) || 0) : body[k];
    }
  });

  // Only update telegramBotToken if admin typed a new unmasked token
  if (body.telegramBotToken !== undefined && !String(body.telegramBotToken).startsWith('••••')) {
    store.settings.telegramBotToken = cleanText(body.telegramBotToken, 120);
  }

  // Persist ads.txt onto disk as well so static/CDN edge servers also serve the updated ads.txt!
  if (body.adsTxtContent !== undefined) {
    try {
      fs.writeFileSync(ADS_TXT_FILE, String(body.adsTxtContent).trim() + '\n', 'utf8');
    } catch (_) {}
  }

  saveStore(store);
  writeAuditLog('ADMIN_SETTINGS_UPDATE', req, {});
  res.json({ success: true });
});

app.post('/api/admin/telegram/detect-chat', requireAdmin, async (req, res) => {
  const store = loadStore();
  const rawTok = String((req.body && req.body.botToken) || '').trim();
  const token = (!rawTok || rawTok.startsWith('••••'))
    ? String(process.env.TELEGRAM_BOT_TOKEN || store.settings.telegramBotToken || '').trim()
    : rawTok;
  if (!token) return res.status(400).json({ error: 'MISSING_TOKEN' });
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/getUpdates?limit=25`);
    const j = await r.json();
    if (!j || !j.ok) return res.status(400).json({ error: 'INVALID_TOKEN' });
    const results = Array.isArray(j.result) ? j.result : [];
    for (let i = results.length - 1; i >= 0; i--) {
      const uItem = results[i];
      const msg = uItem.message || uItem.edited_message || uItem.channel_post;
      if (msg && msg.chat && msg.chat.id) {
        return res.json({
          success: true,
          chatId: String(msg.chat.id),
          chatTitle: msg.chat.title || [msg.chat.first_name, msg.chat.last_name].filter(Boolean).join(' ') || msg.chat.username || 'Telegram User'
        });
      }
    }
    return res.status(404).json({ error: 'NO_MESSAGES_YET' });
  } catch (_) {
    return res.status(500).json({ error: 'NETWORK_ERROR' });
  }
});

app.post('/api/admin/telegram/test', requireAdmin, async (req, res) => {
  const store = loadStore();
  const rawTok = String((req.body && req.body.botToken) || '').trim();
  const token = (!rawTok || rawTok.startsWith('••••'))
    ? String(process.env.TELEGRAM_BOT_TOKEN || store.settings.telegramBotToken || '').trim()
    : rawTok;
  const chatId = cleanText((req.body && req.body.chatId) || store.settings.telegramChatId, 40);
  if (!token || !chatId) return res.status(400).json({ error: 'MISSING_CONFIG' });
  const ok = await sendServerTelegramAlert(
    { settings: { telegramEnabled: true, telegramBotToken: token, telegramChatId: chatId } },
    `✅ تم ربط بوت الإشعارات بنجاح!\n💈 ${store.settings.salonName || 'SOLA BARBERSHOP'}`
  );
  if (!ok) return res.status(400).json({ error: 'SEND_FAILED' });
  res.json({ success: true });
});

app.put('/api/admin/credentials', requireAdmin, (req, res) => {
  const { currentPassword, newUsername, newPassword } = req.body || {};
  const store = loadStore();

  if (!verifyPasswordStrong(currentPassword || '', store.admin.passwordHash)) {
    writeAuditLog('ADMIN_PASSWORD_CHANGE_FAILED', req, {});
    return res.status(400).json({ error: 'WRONG_CURRENT_PASSWORD' });
  }
  if (newUsername && cleanText(newUsername, 40).length >= 3) {
    store.admin.username = cleanText(newUsername, 40);
  }
  if (newPassword) {
    if (String(newPassword).length < 8) {
      return res.status(400).json({ error: 'PASSWORD_TOO_SHORT_MIN_8' });
    }
    store.admin.passwordHash = hashPasswordStrong(newPassword);
    // Invalidate all other sessions upon password change (#3)
    store.admin.sessions = (store.admin.sessions || []).filter(s => s.token === req.adminToken);
  }
  saveStore(store);
  writeAuditLog('ADMIN_CREDENTIALS_UPDATED', req, { adminUser: store.admin.username });
  res.json({ success: true, username: store.admin.username });
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API_ENDPOINT_NOT_FOUND' });
  }
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Fix #21: Production Error Handler — NEVER expose stack traces, file paths, or body-parser internals!
app.use((err, req, res, _next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'PAYLOAD_TOO_LARGE' });
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'INVALID_JSON_PAYLOAD' });
  }
  writeAuditLog('UNHANDLED_SERVER_ERROR', req, { code: err && err.code ? err.code : 'ERR' });
  return res.status(500).json({ error: 'INTERNAL_SERVER_ERROR' });
});

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Sola Barbershop secure server running on http://0.0.0.0:${PORT}`);
  });
}

module.exports = app;
