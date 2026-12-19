import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(__dirname, 'data');
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
const PLATES_DIR = path.resolve(DATA_DIR, 'plates');
const STORE_PATH = path.resolve(DATA_DIR, 'store.json');
const AUTH_PATH = path.resolve(DATA_DIR, 'auth.json');
const DIST_DIR = path.resolve(__dirname, 'dist');

const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const ALLOWED_MEDIA_RE = /^[a-f0-9-]{8,64}\.(png|jpg|jpeg|webp)$/i;
const ALLOWED_PLATES = new Set([
  'base.webp',
  'alpine-puffer.webp',
  'ridge-fleece.webp',
  'drift-shell.webp',
  'harbor-parka.webp'
]);

const CF_PREFIX = 'https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/';
const BASE_MODEL_FILE = 'hf_20261115_071307_1d0f42d5-b05f-4e21-bf76-f52fb4b12bb5.png';
const SHEET_FILE = 'hf_20261115_071304_55f839b8-7976-43af-8b07-b439c6be0936.png';

function higgsProxy(file: string, width: number): string {
  return (
    'https://images.higgs.ai/?default=1&output=webp&url=' +
    encodeURIComponent(CF_PREFIX + file) +
    '&w=' +
    width +
    '&q=85'
  );
}

const VALID_CATEGORIES = [
  'Puffer Jackets',
  'Fleece Jackets',
  'Technical Shells',
  'Parkas',
  'New Arrivals'
];

const VALID_STATUSES = ['Active', 'Draft', 'Out of Stock'];

const VALID_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];

interface ProductColor {
  name: string;
  hex: string;
}

interface PackshotCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ProductRecord {
  id: string;
  sku: string;
  name: string;
  pillName: string;
  description: string;
  price: number;
  originalPrice: number;
  discountPercent: number;
  category: string;
  colors: ProductColor[];
  sizes: string[];
  stock: number;
  status: 'Active' | 'Draft' | 'Out of Stock';
  featured: boolean;
  isNewArrival: boolean;
  originalImageUrl: string;
  packshotUrl: string;
  packshotCrop: PackshotCrop | null;
  wearPlateUrl: string;
  tryOnStatus: 'ready' | 'pending' | 'failed';
  bgRemovalStatus: 'ready' | 'pending' | 'failed';
  createdAt: string;
  updatedAt: string;
  sortOrder: number;
}

interface ActivityEntry {
  id: string;
  type: 'upload' | 'update' | 'delete' | 'order';
  message: string;
  productId?: string;
  timestamp: string;
}

interface OrderItem {
  productId: string;
  name: string;
  sku: string;
  color: string;
  size: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

interface OrderRecord {
  id: string;
  customerName: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  pinCode: string;
  items: OrderItem[];
  subtotal: number;
  total: number;
  createdAt: string;
}

interface StoreData {
  products: ProductRecord[];
  orders: OrderRecord[];
  activity: ActivityEntry[];
}

interface AuthRecord {
  email: string;
  salt: string;
  hash: string;
  createdAt: string;
}

interface AuthenticatedRequest extends Request {
  adminEmail?: string;
}

const revokedTokens = new Set<string>();

function ensureDirectories(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

function calcDiscount(price: number, originalPrice: number): number {
  if (!Number.isFinite(price) || !Number.isFinite(originalPrice) || originalPrice <= price || price <= 0) {
    return 0;
  }
  return Math.round(((originalPrice - price) / originalPrice) * 100);
}

function createSeedStore(): StoreData {
  const now = new Date().toISOString();
  return {
    products: [
      {
        id: 'alpine-puffer',
        sku: 'VST-AP-001',
        name: 'Alpine Puffer',
        pillName: 'Alpine Puffer Jacket',
        description:
          'Sculpted high-loft insulated puffer engineered with a glossy water-repellent shell, concealed storm placket, and brushed tricot pockets for crisp winter poise.',
        price: 19999,
        originalPrice: 24999,
        discountPercent: 20,
        category: 'Puffer Jackets',
        colors: [{ name: 'Ice Grey', hex: '#D4DCE2' }],
        sizes: ['S', 'M', 'L', 'XL'],
        stock: 18,
        status: 'Active',
        featured: true,
        isNewArrival: true,
        originalImageUrl: higgsProxy(SHEET_FILE, 2048),
        packshotUrl: higgsProxy(SHEET_FILE, 2048),
        packshotCrop: { x: 134, y: 79, w: 760, h: 863 },
        wearPlateUrl: '/api/plates/alpine-puffer.webp',
        tryOnStatus: 'ready',
        bgRemovalStatus: 'ready',
        createdAt: now,
        updatedAt: now,
        sortOrder: 0
      },
      {
        id: 'ridge-fleece',
        sku: 'VST-RF-002',
        name: 'Ridge Fleece',
        pillName: 'Ridge Fleece Jacket',
        description:
          'Plush heavyweight sage-green fleece zip jacket crafted for effortless layering. Finished with tonal binding, stand collar warmth, and deep welt pockets.',
        price: 12499,
        originalPrice: 14999,
        discountPercent: 17,
        category: 'Fleece Jackets',
        colors: [{ name: 'Sage', hex: '#94A696' }],
        sizes: ['S', 'M', 'L', 'XL'],
        stock: 24,
        status: 'Active',
        featured: true,
        isNewArrival: true,
        originalImageUrl: higgsProxy(SHEET_FILE, 2048),
        packshotUrl: higgsProxy(SHEET_FILE, 2048),
        packshotCrop: { x: 1138, y: 79, w: 790, h: 863 },
        wearPlateUrl: '/api/plates/ridge-fleece.webp',
        tryOnStatus: 'ready',
        bgRemovalStatus: 'ready',
        createdAt: now,
        updatedAt: now,
        sortOrder: 1
      },
      {
        id: 'drift-shell',
        sku: 'VST-DS-003',
        name: 'Drift Shell',
        pillName: 'Drift Shell Jacket',
        description:
          'Featherweight 3-layer technical hooded shell featuring fully taped seams, weather-sealed zips, and articulated sleeves built for coastal rain and city movement.',
        price: 16499,
        originalPrice: 19999,
        discountPercent: 18,
        category: 'Technical Shells',
        colors: [{ name: 'Light Grey', hex: '#C6CBD0' }],
        sizes: ['S', 'M', 'L', 'XL'],
        stock: 15,
        status: 'Active',
        featured: true,
        isNewArrival: true,
        originalImageUrl: higgsProxy(SHEET_FILE, 2048),
        packshotUrl: higgsProxy(SHEET_FILE, 2048),
        packshotCrop: { x: 137, y: 1024, w: 748, h: 901 },
        wearPlateUrl: '/api/plates/drift-shell.webp',
        tryOnStatus: 'ready',
        bgRemovalStatus: 'ready',
        createdAt: now,
        updatedAt: now,
        sortOrder: 2
      },
      {
        id: 'harbor-parka',
        sku: 'VST-HP-004',
        name: 'Harbor Parka',
        pillName: 'Harbor Parka',
        description:
          'Structured deep-navy hooded parka cut to an architectural silhouette. Designed with insulated lining, adjustable storm cuffs, and matte tonal hardware.',
        price: 23999,
        originalPrice: 28999,
        discountPercent: 17,
        category: 'Parkas',
        colors: [{ name: 'Navy', hex: '#1F2A3C' }],
        sizes: ['M', 'L', 'XL', 'XXL'],
        stock: 11,
        status: 'Active',
        featured: true,
        isNewArrival: false,
        originalImageUrl: higgsProxy(SHEET_FILE, 2048),
        packshotUrl: higgsProxy(SHEET_FILE, 2048),
        packshotCrop: { x: 1146, y: 1011, w: 776, h: 966 },
        wearPlateUrl: '/api/plates/harbor-parka.webp',
        tryOnStatus: 'ready',
        bgRemovalStatus: 'ready',
        createdAt: now,
        updatedAt: now,
        sortOrder: 3
      }
    ],
    orders: [],
    activity: [
      {
        id: crypto.randomUUID(),
        type: 'upload',
        message: 'Initial Style Tower 4-piece outerwear collection seeded',
        timestamp: now
      }
    ]
  };
}

function readStore(): StoreData {
  ensureDirectories();
  if (!fs.existsSync(STORE_PATH)) {
    const seed = createSeedStore();
    writeStore(seed);
    return seed;
  }
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as StoreData;
    if (!Array.isArray(parsed.products)) parsed.products = [];
    if (!Array.isArray(parsed.orders)) parsed.orders = [];
    if (!Array.isArray(parsed.activity)) parsed.activity = [];
    // Upgrade legacy Higgsfield opaque plates for the 4 core products to transparent cutouts
    let migrated = false;
    const plateMap: Record<string, string> = {
      'alpine-puffer': '/api/plates/alpine-puffer.webp',
      'ridge-fleece': '/api/plates/ridge-fleece.webp',
      'drift-shell': '/api/plates/drift-shell.webp',
      'harbor-parka': '/api/plates/harbor-parka.webp'
    };
    for (const p of parsed.products) {
      if (plateMap[p.id] && p.wearPlateUrl && p.wearPlateUrl.includes('images.higgs.ai')) {
        p.wearPlateUrl = plateMap[p.id];
        migrated = true;
      }
    }
    if (migrated) writeStore(parsed);
    return parsed;
  } catch {
    const seed = createSeedStore();
    writeStore(seed);
    return seed;
  }
}

function writeStore(store: StoreData): void {
  ensureDirectories();
  const tmpPath = STORE_PATH + '.tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf-8');
  fs.renameSync(tmpPath, STORE_PATH);
}

function pushActivity(store: StoreData, entry: Omit<ActivityEntry, 'id' | 'timestamp'>): void {
  store.activity.unshift({
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    ...entry
  });
  if (store.activity.length > 50) {
    store.activity = store.activity.slice(0, 50);
  }
}

function readAuthRecord(): AuthRecord | null {
  ensureDirectories();
  if (!fs.existsSync(AUTH_PATH)) return null;
  try {
    const raw = fs.readFileSync(AUTH_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as AuthRecord;
    if (parsed && typeof parsed.email === 'string' && typeof parsed.salt === 'string' && typeof parsed.hash === 'string') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function safeEqualString(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf-8');
  const bb = Buffer.from(b, 'utf-8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function hasEnvAdmin(): boolean {
  return Boolean(process.env.ADMIN_EMAIL?.trim() && process.env.ADMIN_PASSWORD?.trim());
}

function isAdminConfigured(): boolean {
  return hasEnvAdmin() || readAuthRecord() !== null;
}

function signToken(email: string): string {
  const payload = {
    email,
    jti: crypto.randomUUID(),
    exp: Date.now() + TOKEN_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return encoded + '.' + sig;
}

function verifyToken(token: string): { email: string; jti: string } | null {
  if (!token || revokedTokens.has(token)) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  if (!safeEqualString(sig, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as {
      email?: string;
      jti?: string;
      exp?: number;
    };
    if (!payload.email || !payload.jti || !payload.exp || Date.now() > payload.exp) return null;
    return { email: payload.email, jti: payload.jti };
  } catch {
    return null;
  }
}

function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const token = authHeader.slice(7).trim();
  const verified = verifyToken(token);
  if (!verified) {
    res.status(401).json({ error: 'Invalid or expired session' });
    return;
  }
  req.adminEmail = verified.email;
  next();
}

function sanitizeImageUrl(url: unknown): string {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/plates/')) {
    const plateFile = trimmed.slice('/api/plates/'.length);
    return ALLOWED_PLATES.has(plateFile) ? trimmed : '';
  }
  if (trimmed.startsWith('/api/media/')) {
    const filename = trimmed.slice('/api/media/'.length);
    return ALLOWED_MEDIA_RE.test(filename) ? trimmed : '';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

function detectImageExtension(buffer: Buffer): { ext: string; mime: string } | null {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { ext: '.png', mime: 'image/png' };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { ext: '.webp', mime: 'image/webp' };
  }
  return null;
}

function parseDataUrlOrBase64(input: string): Buffer | null {
  const trimmed = input.trim();
  const match = trimmed.match(/^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
  const rawBase64 = match ? match[1] : trimmed;
  if (!rawBase64 || rawBase64.length > Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 1024) return null;
  try {
    const buf = Buffer.from(rawBase64, 'base64');
    if (buf.length === 0 || buf.length > MAX_UPLOAD_BYTES) return null;
    return buf;
  } catch {
    return null;
  }
}

function saveImageBuffer(buffer: Buffer): { filename: string; url: string; mime: string } | null {
  const detected = detectImageExtension(buffer);
  if (!detected) return null;
  ensureDirectories();
  const filename = crypto.randomUUID() + detected.ext;
  const resolved = path.resolve(UPLOADS_DIR, filename);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) return null;
  fs.writeFileSync(resolved, buffer);
  return { filename, url: '/api/media/' + filename, mime: detected.mime };
}

function loadLocalMediaBuffer(mediaUrl: string): { buffer: Buffer; mime: string } | null {
  if (!mediaUrl.startsWith('/api/media/')) return null;
  const filename = mediaUrl.slice('/api/media/'.length);
  if (!ALLOWED_MEDIA_RE.test(filename)) return null;
  const resolved = path.resolve(UPLOADS_DIR, filename);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) return null;
  const buffer = fs.readFileSync(resolved);
  const detected = detectImageExtension(buffer);
  if (!detected) return null;
  return { buffer, mime: detected.mime };
}

function getIntegrationStatus() {
  return {
    removeBg: Boolean(process.env.REMOVE_BG_API_KEY?.trim()),
    virtualTryOn: Boolean(process.env.FASHN_API_KEY?.trim())
  };
}

function validateProductPayload(body: Record<string, unknown>, existing?: ProductRecord): {
  data?: Omit<ProductRecord, 'id' | 'createdAt' | 'updatedAt' | 'sortOrder'>;
  error?: string;
} {
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
  if (!name) return { error: 'Product name is required.' };

  const pillName =
    typeof body.pillName === 'string' && body.pillName.trim()
      ? body.pillName.trim().slice(0, 120)
      : name + ' Jacket';

  const sku =
    typeof body.sku === 'string' && body.sku.trim()
      ? body.sku.trim().toUpperCase().slice(0, 40)
      : 'VST-' + crypto.randomBytes(2).toString('hex').toUpperCase();

  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 1500) : '';

  const price = Math.round(Number(body.price));
  if (!Number.isFinite(price) || price < 0 || price > 10000000) {
    return { error: 'Selling price must be a valid INR amount.' };
  }

  const rawOrig = body.originalPrice !== undefined && body.originalPrice !== '' ? Number(body.originalPrice) : price;
  const originalPrice = Number.isFinite(rawOrig) && rawOrig >= price ? Math.round(rawOrig) : price;
  const discountPercent = calcDiscount(price, originalPrice);

  const category =
    typeof body.category === 'string' && VALID_CATEGORIES.includes(body.category)
      ? body.category
      : 'New Arrivals';

  const rawStock = Number(body.stock ?? 0);
  const stock = Number.isFinite(rawStock) ? Math.max(0, Math.min(99999, Math.round(rawStock))) : 0;
  let status =
    typeof body.status === 'string' && VALID_STATUSES.includes(body.status)
      ? (body.status as 'Active' | 'Draft' | 'Out of Stock')
      : 'Active';
  if (stock === 0 && status === 'Active') {
    status = 'Out of Stock';
  }

  const rawColors = Array.isArray(body.colors) ? body.colors : [];
  const colors: ProductColor[] = rawColors
    .map((c) => {
      if (!c || typeof c !== 'object') return null;
      const obj = c as Record<string, unknown>;
      const cname = typeof obj.name === 'string' ? obj.name.trim().slice(0, 40) : '';
      const hex = typeof obj.hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(obj.hex.trim()) ? obj.hex.trim() : '#8E7AB5';
      if (!cname) return null;
      return { name: cname, hex };
    })
    .filter((x): x is ProductColor => x !== null);
  if (colors.length === 0) {
    colors.push({ name: 'Lavender Mist', hex: '#D8C9F2' });
  }

  const rawSizes = Array.isArray(body.sizes) ? body.sizes : ['S', 'M', 'L', 'XL'];
  const sizes = rawSizes
    .map((s) => (typeof s === 'string' ? s.trim().toUpperCase() : ''))
    .filter((s) => VALID_SIZES.includes(s));
  if (sizes.length === 0) sizes.push('M', 'L');

  const featured = Boolean(body.featured);
  const isNewArrival = Boolean(body.isNewArrival);

  const originalImageUrl =
    sanitizeImageUrl(body.originalImageUrl) || existing?.originalImageUrl || '';
  const packshotUrl = sanitizeImageUrl(body.packshotUrl) || originalImageUrl || existing?.packshotUrl || '';
  const wearPlateUrl = sanitizeImageUrl(body.wearPlateUrl) || existing?.wearPlateUrl || '';

  let packshotCrop: PackshotCrop | null = existing?.packshotCrop ?? null;
  if (body.packshotCrop === null) {
    packshotCrop = null;
  } else if (body.packshotCrop && typeof body.packshotCrop === 'object') {
    const c = body.packshotCrop as Record<string, unknown>;
    const x = Number(c.x);
    const y = Number(c.y);
    const w = Number(c.w);
    const h = Number(c.h);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      packshotCrop = { x, y, w, h };
    }
  }

  const tryOnStatus =
    wearPlateUrl
      ? 'ready'
      : body.tryOnStatus === 'failed'
        ? 'failed'
        : 'pending';

  const bgRemovalStatus =
    body.bgRemovalStatus === 'ready' || body.bgRemovalStatus === 'failed' || body.bgRemovalStatus === 'pending'
      ? body.bgRemovalStatus
      : packshotUrl
        ? 'ready'
        : 'pending';

  return {
    data: {
      sku,
      name,
      pillName,
      description,
      price,
      originalPrice,
      discountPercent,
      category,
      colors,
      sizes,
      stock,
      status,
      featured,
      isNewArrival,
      originalImageUrl,
      packshotUrl,
      packshotCrop,
      wearPlateUrl,
      tryOnStatus,
      bgRemovalStatus
    }
  };
}

async function startServer(): Promise<void> {
  ensureDirectories();
  readStore();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '20mb' }));

  // Serve safe uploaded/processed media files
  app.get('/api/media/:filename', (req: Request, res: Response) => {
    const filename = String(req.params.filename || '');
    if (!ALLOWED_MEDIA_RE.test(filename)) {
      res.status(400).json({ error: 'Invalid media filename' });
      return;
    }
    const resolved = path.resolve(UPLOADS_DIR, filename);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Media not found' });
      return;
    }
    res.sendFile(resolved);
  });

  // Serve allowlisted transparent background-removed model plates
  app.get('/api/plates/:filename', (req: Request, res: Response) => {
    const filename = String(req.params.filename || '');
    if (!ALLOWED_PLATES.has(filename)) {
      res.status(404).json({ error: 'Plate not found' });
      return;
    }
    const resolved = path.resolve(PLATES_DIR, filename);
    if (!resolved.startsWith(PLATES_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Plate not found' });
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(resolved);
  });

  // Public catalogue endpoint (excludes Drafts)
  app.get('/api/products', (_req: Request, res: Response) => {
    const store = readStore();
    const publicProducts = store.products
      .filter((p) => p.status !== 'Draft')
      .sort((a, b) => a.sortOrder - b.sortOrder);
    res.json({
      baseModelUrl: '/api/plates/base.webp',
      baseModelUrlMobile: '/api/plates/base.webp',
      sheetUrl: higgsProxy(SHEET_FILE, 2048),
      sheetUrlMobile: higgsProxy(SHEET_FILE, 1024),
      products: publicProducts
    });
  });

  // Public checkout / order creation (server-authoritative totals + stock deduction)
  app.post('/api/orders', (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const customerName = typeof body.customerName === 'string' ? body.customerName.trim().slice(0, 120) : '';
    const email = typeof body.email === 'string' ? body.email.trim().slice(0, 160) : '';
    const phone = typeof body.phone === 'string' ? body.phone.trim().slice(0, 20) : '';
    const address = typeof body.address === 'string' ? body.address.trim().slice(0, 300) : '';
    const city = typeof body.city === 'string' ? body.city.trim().slice(0, 80) : '';
    const state = typeof body.state === 'string' ? body.state.trim().slice(0, 80) : '';
    const pinCode = typeof body.pinCode === 'string' ? body.pinCode.trim().slice(0, 10) : '';
    const rawItems = Array.isArray(body.items) ? body.items : [];

    if (!customerName || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Please provide a valid name and email address.' });
      return;
    }
    if (!address || !city || !state || !/^\d{6}$/.test(pinCode)) {
      res.status(400).json({ error: 'Please provide a complete shipping address with a 6-digit Indian PIN code.' });
      return;
    }
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'Your cart is empty.' });
      return;
    }

    const store = readStore();
    const orderItems: OrderItem[] = [];
    let subtotal = 0;

    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') {
        res.status(400).json({ error: 'Invalid cart item.' });
        return;
      }
      const item = raw as Record<string, unknown>;
      const productId = typeof item.productId === 'string' ? item.productId : '';
      const quantity = Math.round(Number(item.quantity));
      const color = typeof item.color === 'string' ? item.color.trim().slice(0, 40) : '';
      const size = typeof item.size === 'string' ? item.size.trim().toUpperCase().slice(0, 8) : 'M';

      if (!productId || !Number.isFinite(quantity) || quantity < 1 || quantity > 20) {
        res.status(400).json({ error: 'Invalid quantity in cart.' });
        return;
      }
      const product = store.products.find((p) => p.id === productId);
      if (!product || product.status === 'Draft') {
        res.status(400).json({ error: 'One of the selected products is no longer available.' });
        return;
      }
      if (product.stock < quantity) {
        res.status(409).json({
          error: `Only ${product.stock} left in stock for ${product.name}.`
        });
        return;
      }

      const lineTotal = product.price * quantity;
      subtotal += lineTotal;
      orderItems.push({
        productId: product.id,
        name: product.name,
        sku: product.sku,
        color: color || product.colors[0]?.name || 'Standard',
        size: product.sizes.includes(size) ? size : product.sizes[0] || 'M',
        quantity,
        unitPrice: product.price,
        lineTotal
      });
    }

    // Deduct stock atomically
    for (const item of orderItems) {
      const product = store.products.find((p) => p.id === item.productId);
      if (product) {
        product.stock = Math.max(0, product.stock - item.quantity);
        if (product.stock === 0) {
          product.status = 'Out of Stock';
        }
        product.updatedAt = new Date().toISOString();
      }
    }

    const order: OrderRecord = {
      id: 'VST-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(2).toString('hex').toUpperCase(),
      customerName,
      email,
      phone,
      address,
      city,
      state,
      pinCode,
      items: orderItems,
      subtotal,
      total: subtotal,
      createdAt: new Date().toISOString()
    };

    store.orders.unshift(order);
    pushActivity(store, {
      type: 'order',
      message: `Order ${order.id} placed by ${customerName} (${orderItems.reduce((a, b) => a + b.quantity, 0)} items)`
    });
    writeStore(store);

    res.status(201).json({ order });
  });

  // Admin Auth Status (public, leaks no credentials)
  app.get('/api/admin/status', (req: Request, res: Response) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const session = verifyToken(token);
    res.json({
      configured: isAdminConfigured(),
      envManaged: hasEnvAdmin(),
      authenticated: Boolean(session),
      integrations: getIntegrationStatus()
    });
  });

  // First-run atomic admin setup (only usable when no env credentials and no saved auth record)
  app.post('/api/admin/bootstrap', (req: Request, res: Response) => {
    if (isAdminConfigured()) {
      res.status(409).json({ error: 'Admin account is already configured. Please sign in.' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(password, salt);
    const record: AuthRecord = {
      email,
      salt,
      hash,
      createdAt: new Date().toISOString()
    };

    ensureDirectories();
    try {
      fs.writeFileSync(AUTH_PATH, JSON.stringify(record, null, 2), { encoding: 'utf-8', flag: 'wx' });
    } catch {
      res.status(409).json({ error: 'Admin account is already configured. Please sign in.' });
      return;
    }

    const token = signToken(email);
    res.status(201).json({ token, email });
  });

  // Admin Login
  app.post('/api/admin/login', (req: Request, res: Response) => {
    if (!isAdminConfigured()) {
      res.status(400).json({ error: 'Admin account has not been created yet.' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    if (hasEnvAdmin()) {
      const envEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
      const envPassword = (process.env.ADMIN_PASSWORD || '').trim();
      const okEmail = safeEqualString(email, envEmail);
      const okPass = safeEqualString(password, envPassword);
      if (!okEmail || !okPass) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }
      const token = signToken(envEmail);
      res.json({ token, email: envEmail });
      return;
    }

    const record = readAuthRecord();
    if (!record) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    const computed = hashPassword(password, record.salt);
    const okEmail = safeEqualString(email, record.email.toLowerCase());
    const okPass = safeEqualHex(computed, record.hash);
    if (!okEmail || !okPass) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    const token = signToken(record.email);
    res.json({ token, email: record.email });
  });

  // Admin Logout
  app.post('/api/admin/logout', (req: Request, res: Response) => {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      revokedTokens.add(authHeader.slice(7).trim());
    }
    res.json({ ok: true });
  });

  // Protected Admin Dashboard Overview
  app.get('/api/admin/dashboard', requireAdmin, (_req: AuthenticatedRequest, res: Response) => {
    const store = readStore();
    const products = store.products.slice().sort((a, b) => a.sortOrder - b.sortOrder);
    const categories = new Set(products.map((p) => p.category));
    const recentUploads = products
      .slice()
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 5);
    const recentUpdates = products
      .slice()
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, 5);

    res.json({
      stats: {
        totalProducts: products.length,
        activeProducts: products.filter((p) => p.status === 'Active').length,
        outOfStockProducts: products.filter((p) => p.status === 'Out of Stock' || p.stock === 0).length,
        draftProducts: products.filter((p) => p.status === 'Draft').length,
        totalCategories: categories.size,
        totalOrders: store.orders.length
      },
      integrations: getIntegrationStatus(),
      recentUploads,
      recentUpdates,
      activity: store.activity.slice(0, 12),
      orders: store.orders.slice(0, 20),
      products
    });
  });

  // Admin Create Product
  app.post('/api/admin/products', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const validated = validateProductPayload(body);
    if (validated.error || !validated.data) {
      res.status(400).json({ error: validated.error || 'Invalid product payload.' });
      return;
    }
    const store = readStore();
    const now = new Date().toISOString();
    const slugBase = validated.data.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32);
    const id = (slugBase || 'product') + '-' + crypto.randomBytes(2).toString('hex');
    const maxSort = store.products.reduce((acc, p) => Math.max(acc, p.sortOrder), -1);

    const record: ProductRecord = {
      id,
      ...validated.data,
      createdAt: now,
      updatedAt: now,
      sortOrder: maxSort + 1
    };

    store.products.push(record);
    pushActivity(store, {
      type: 'upload',
      productId: record.id,
      message: `Uploaded new product "${record.name}" (${record.sku})`
    });
    writeStore(store);

    res.status(201).json({ product: record });
  });

  // Admin Update Product
  app.put('/api/admin/products/:id', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id || '');
    const store = readStore();
    const idx = store.products.findIndex((p) => p.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const existing = store.products[idx];
    const validated = validateProductPayload(req.body as Record<string, unknown>, existing);
    if (validated.error || !validated.data) {
      res.status(400).json({ error: validated.error || 'Invalid product payload.' });
      return;
    }

    const updated: ProductRecord = {
      ...existing,
      ...validated.data,
      updatedAt: new Date().toISOString()
    };
    store.products[idx] = updated;
    pushActivity(store, {
      type: 'update',
      productId: updated.id,
      message: `Updated "${updated.name}" (${updated.status}, stock ${updated.stock})`
    });
    writeStore(store);

    res.json({ product: updated });
  });

  // Admin Delete Product
  app.delete('/api/admin/products/:id', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id || '');
    const store = readStore();
    const idx = store.products.findIndex((p) => p.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const [removed] = store.products.splice(idx, 1);
    pushActivity(store, {
      type: 'delete',
      productId: removed.id,
      message: `Removed "${removed.name}" (${removed.sku}) from catalogue`
    });
    writeStore(store);
    res.json({ ok: true, id: removed.id });
  });

  // Admin Image Upload (stores validated original backup image on server)
  app.post('/api/admin/uploads', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const imageData = typeof body.imageData === 'string' ? body.imageData : '';
    if (!imageData) {
      res.status(400).json({ error: 'No image data provided.' });
      return;
    }
    const buffer = parseDataUrlOrBase64(imageData);
    if (!buffer) {
      res.status(400).json({ error: 'Image must be a valid PNG, JPEG, or WebP file under 8 MB.' });
      return;
    }
    const saved = saveImageBuffer(buffer);
    if (!saved) {
      res.status(400).json({ error: 'Unsupported image format. Please upload PNG, JPEG, or WebP.' });
      return;
    }
    res.status(201).json(saved);
  });

  // Real Background Removal Endpoint (remove.bg API)
  app.post('/api/admin/products/remove-bg', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    const apiKey = process.env.REMOVE_BG_API_KEY?.trim();
    if (!apiKey) {
      res.status(503).json({
        code: 'CONFIG_REQUIRED',
        error:
          'Background removal service is not configured yet. Add REMOVE_BG_API_KEY in Settings > Secrets to enable automatic transparent PNG cutouts, then click Retry. Your original uploaded image is safely preserved.'
      });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const imageUrl = typeof body.imageUrl === 'string' ? body.imageUrl.trim() : '';
    const loaded = loadLocalMediaBuffer(imageUrl);
    if (!loaded) {
      res.status(400).json({ error: 'Please upload the original garment image first.' });
      return;
    }

    try {
      const formData = new FormData();
      const blob = new Blob([new Uint8Array(loaded.buffer)], { type: loaded.mime });
      formData.append('image_file', blob, 'garment' + (loaded.mime === 'image/png' ? '.png' : '.jpg'));
      formData.append('size', 'auto');
      formData.append('format', 'png');

      const response = await fetch('https://api.remove.bg/v1.0/removebg', {
        method: 'POST',
        headers: {
          'X-Api-Key': apiKey
        },
        body: formData
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        res.status(502).json({
          error: `Background removal API returned HTTP ${response.status}. ${errText.slice(0, 200)}`
        });
        return;
      }

      const resultBuffer = Buffer.from(await response.arrayBuffer());
      const saved = saveImageBuffer(resultBuffer);
      if (!saved) {
        res.status(502).json({ error: 'Background removal returned an invalid image format.' });
        return;
      }

      res.json({
        status: 'ready',
        packshotUrl: saved.url,
        originalUrl: imageUrl
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Background removal request failed.'
      });
    }
  });

  // Real AI Virtual Try-On Endpoint (fashn.ai API)
  app.post('/api/admin/products/generate-tryon', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    const apiKey = process.env.FASHN_API_KEY?.trim();
    if (!apiKey) {
      res.status(503).json({
        code: 'CONFIG_REQUIRED',
        error:
          'AI virtual try-on service is not configured yet. Add FASHN_API_KEY in Settings > Secrets to generate realistic on-model wear plates for newly uploaded jackets, then click Retry.'
      });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const garmentUrl = typeof body.garmentUrl === 'string' ? body.garmentUrl.trim() : '';
    const loaded = loadLocalMediaBuffer(garmentUrl);
    if (!loaded) {
      res.status(400).json({ error: 'Please upload or process the garment image first.' });
      return;
    }

    try {
      const modelImageUrl = higgsProxy(BASE_MODEL_FILE, 2048);
      const garmentDataUri = `data:${loaded.mime};base64,${loaded.buffer.toString('base64')}`;

      const startRes = await fetch('https://api.fashn.ai/v1/run', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model_image: modelImageUrl,
          garment_image: garmentDataUri,
          category: 'tops'
        })
      });

      if (!startRes.ok) {
        const errText = await startRes.text().catch(() => '');
        res.status(502).json({
          error: `Virtual try-on API returned HTTP ${startRes.status}. ${errText.slice(0, 200)}`
        });
        return;
      }

      const startJson = (await startRes.json()) as { id?: string };
      if (!startJson.id) {
        res.status(502).json({ error: 'Virtual try-on API did not return a job ID.' });
        return;
      }

      const jobId = encodeURIComponent(startJson.id);
      let outputUrl = '';
      for (let attempt = 0; attempt < 40; attempt++) {
        await new Promise((r) => setTimeout(r, 2000));
        const pollRes = await fetch(`https://api.fashn.ai/v1/status/${jobId}`, {
          headers: { Authorization: `Bearer ${apiKey}` }
        });
        if (!pollRes.ok) continue;
        const pollJson = (await pollRes.json()) as {
          status?: string;
          output?: string[] | string;
          error?: { message?: string };
        };
        if (pollJson.status === 'completed') {
          const out = Array.isArray(pollJson.output) ? pollJson.output[0] : pollJson.output;
          if (typeof out === 'string' && out) {
            outputUrl = out;
            break;
          }
        }
        if (pollJson.status === 'failed') {
          res.status(502).json({
            error: pollJson.error?.message || 'AI virtual try-on generation failed.'
          });
          return;
        }
      }

      if (!outputUrl) {
        res.status(504).json({ error: 'Virtual try-on generation timed out. Please retry.' });
        return;
      }

      const parsedOut = new URL(outputUrl);
      const hostname = parsedOut.hostname.toLowerCase();
      if (
        parsedOut.protocol !== 'https:' ||
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname === '0.0.0.0' ||
        hostname === '169.254.169.254' ||
        hostname.startsWith('10.') ||
        hostname.startsWith('192.168.') ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) ||
        hostname.endsWith('.internal')
      ) {
        res.status(502).json({ error: 'Unexpected output image host.' });
        return;
      }

      const imgRes = await fetch(parsedOut.toString());
      if (!imgRes.ok) {
        res.status(502).json({ error: `Failed to fetch generated try-on image (HTTP ${imgRes.status}).` });
        return;
      }
      const imgBuffer = Buffer.from(await imgRes.arrayBuffer());
      const saved = saveImageBuffer(imgBuffer);
      if (!saved) {
        res.status(502).json({ error: 'Generated try-on image format was invalid.' });
        return;
      }

      res.json({
        status: 'ready',
        wearPlateUrl: saved.url
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Virtual try-on generation failed.'
      });
    }
  });

  // Frontend mounting (Vite middleware in dev, dist/ static + SPA fallback in prod)
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(DIST_DIR));
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Style Tower server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Style Tower server:', err);
  process.exit(1);
});
