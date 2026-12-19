import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  sendPasswordResetEmail,
  sendEmailVerification,
  updateProfile,
  signOut,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  getDocFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import {
  getStorage,
  ref as storageRef,
  uploadBytes,
  getDownloadURL,
} from 'firebase/storage';
import firebaseAppletConfig from '../../firebase-applet-config.json';
import { handleFirestoreError, OperationType } from './errors';

// Loaded from the provisioned firebase-applet-config.json for project style-tower-92390.
// Optional VITE_FIREBASE_* env overrides remain supported for Vercel deployments without
// ever exposing internal project details in the UI.
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || firebaseAppletConfig.apiKey,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || firebaseAppletConfig.authDomain,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || firebaseAppletConfig.projectId,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || firebaseAppletConfig.storageBucket,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || firebaseAppletConfig.messagingSenderId,
  appId: import.meta.env.VITE_FIREBASE_APP_ID || firebaseAppletConfig.appId,
};
const firestoreDatabaseId =
  import.meta.env.VITE_FIREBASE_DATABASE_ID || firebaseAppletConfig.firestoreDatabaseId || '(default)';

const BOOTSTRAPPED_ADMIN_EMAIL = 'najbeenmansuri6@gmail.com';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);
let db: ReturnType<typeof getFirestore>;
try {
  db = initializeFirestore(
    app,
    { experimentalAutoDetectLongPolling: true },
    firestoreDatabaseId
  );
} catch {
  db = getFirestore(app, firestoreDatabaseId);
}
const storage = getStorage(app);
storage.maxUploadRetryTime = 4500;
storage.maxOperationRetryTime = 4500;
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

const mediaCache = new Map<string, string>();
const mediaInFlight = new Map<string, Promise<string>>();

function isStMediaUrl(url: string): boolean {
  return typeof url === 'string' && /^st-media:\/\/[a-zA-Z0-9_-]{4,64}$/.test(url.trim());
}

function getStMediaId(url: string): string {
  return url.trim().replace('st-media://', '');
}

async function compressImageFile(file: File): Promise<{
  blob: Blob;
  dataUrl: string;
  contentType: 'image/webp' | 'image/jpeg' | 'image/png';
}> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const node = new Image();
      node.onload = () => resolve(node);
      node.onerror = () => reject(new Error('Could not decode this image. Please choose a valid photo from your gallery.'));
      node.src = objectUrl;
    });

    const preserveAlpha = file.type === 'image/png' || file.type === 'image/webp';
    const maxAttempts: Array<{ maxDim: number; quality: number; mime: 'image/webp' | 'image/jpeg' }> = [
      { maxDim: 960, quality: 0.82, mime: 'image/webp' },
      { maxDim: 840, quality: 0.74, mime: 'image/webp' },
      { maxDim: 720, quality: 0.66, mime: 'image/webp' },
      { maxDim: 720, quality: 0.74, mime: 'image/jpeg' },
      { maxDim: 600, quality: 0.66, mime: 'image/jpeg' },
    ];

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Image processor unavailable in this browser.');

    let lastDataUrl = '';
    let lastMime: 'image/webp' | 'image/jpeg' | 'image/png' = 'image/jpeg';

    for (const attempt of maxAttempts) {
      const srcW = img.naturalWidth || img.width || 1;
      const srcH = img.naturalHeight || img.height || 1;
      const scale = Math.min(1, attempt.maxDim / Math.max(srcW, srcH));
      canvas.width = Math.max(1, Math.round(srcW * scale));
      canvas.height = Math.max(1, Math.round(srcH * scale));

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (attempt.mime === 'image/jpeg' && !preserveAlpha) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      } else if (attempt.mime === 'image/jpeg') {
        ctx.fillStyle = '#F7F3FC';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      const candidate = canvas.toDataURL(attempt.mime, attempt.quality);
      // Skip if browser does not support WebP encoding and returned PNG
      const match = candidate.match(/^data:(image\/(?:webp|jpeg|png));base64,/);
      const actualMime = (match?.[1] as 'image/webp' | 'image/jpeg' | 'image/png') || attempt.mime;
      lastDataUrl = candidate;
      lastMime = actualMime;
      if (candidate.length <= 460000) break;
    }

    if (lastDataUrl.length > 540000) {
      throw new Error('This photo is too detailed to compress safely. Please choose a smaller photo.');
    }

    const res = await fetch(lastDataUrl);
    const blob = await res.blob();
    return { blob, dataUrl: lastDataUrl, contentType: lastMime };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

// Default Style Tower catalogue used strictly as read-only display fallback when Firestore
// has no documents yet, or for the explicit admin-triggered "Seed Starter Catalogue" button
// (which never overwrites existing documents).
const HIGGS_PREFIX = 'https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/';
const SHEET_FILE = 'hf_20261115_071304_55f839b8-7976-43af-8b07-b439c6be0936.png';
const higgsProxy = (file: string, width: number) =>
  `https://images.higgs.ai/?default=1&output=webp&url=${encodeURIComponent(HIGGS_PREFIX + file)}&w=${width}&q=85`;

export const ASSET_URLS = {
  baseModelUrl: '/plates/base.webp',
  baseModelUrlMobile: '/plates/base.webp',
  sheetUrl: higgsProxy(SHEET_FILE, 2048),
  sheetUrlMobile: higgsProxy(SHEET_FILE, 1024),
};

export const STARTER_CATEGORIES = [
  { id: 'puffer-jackets', name: 'Puffer Jackets', slug: 'puffer-jackets', sortOrder: 1, active: true },
  { id: 'fleece-jackets', name: 'Fleece Jackets', slug: 'fleece-jackets', sortOrder: 2, active: true },
  { id: 'technical-shells', name: 'Technical Shells', slug: 'technical-shells', sortOrder: 3, active: true },
  { id: 'parkas', name: 'Parkas', slug: 'parkas', sortOrder: 4, active: true },
];

export const STARTER_PRODUCTS = [
  {
    id: 'alpine-puffer',
    sku: 'ST-AP-001',
    name: 'Alpine Puffer',
    pillName: 'Alpine Puffer',
    description:
      'High-gloss technical down puffer engineered for crisp alpine insulation with a sculpted funnel collar and featherweight thermal baffles.',
    price: 19999,
    originalPrice: 24999,
    discountPercent: 20,
    category: 'Puffer Jackets',
    colors: [
      { name: 'Ice Grey', hex: '#D6DDE2' },
      { name: 'Obsidian', hex: '#26232C' },
      { name: 'Mist Violet', hex: '#C8BBE0' },
    ],
    sizes: ['S', 'M', 'L', 'XL'],
    stock: 24,
    status: 'Active',
    featured: true,
    isNewArrival: true,
    originalImageUrl: higgsProxy(SHEET_FILE, 2048),
    packshotUrl: higgsProxy(SHEET_FILE, 2048),
    packshotCrop: { x: 134, y: 79, w: 760, h: 863 },
    wearPlateUrl: '/plates/alpine-puffer.webp',
    tryOnStatus: 'Ready',
    bgRemovalStatus: 'Ready',
    sortOrder: 1,
  },
  {
    id: 'ridge-fleece',
    sku: 'ST-RF-002',
    name: 'Ridge Fleece',
    pillName: 'Ridge Fleece',
    description:
      'Plush sage-green brushed fleece zip jacket tailored for transitional layering, soft warmth, and clean architectural proportions.',
    price: 12499,
    originalPrice: 14999,
    discountPercent: 17,
    category: 'Fleece Jackets',
    colors: [
      { name: 'Sage Green', hex: '#748E77' },
      { name: 'Warm Stone', hex: '#B9B4AA' },
      { name: 'Slate Plum', hex: '#635A70' },
    ],
    sizes: ['S', 'M', 'L', 'XL'],
    stock: 18,
    status: 'Active',
    featured: true,
    isNewArrival: true,
    originalImageUrl: higgsProxy(SHEET_FILE, 2048),
    packshotUrl: higgsProxy(SHEET_FILE, 2048),
    packshotCrop: { x: 1138, y: 79, w: 790, h: 863 },
    wearPlateUrl: '/plates/ridge-fleece.webp',
    tryOnStatus: 'Ready',
    bgRemovalStatus: 'Ready',
    sortOrder: 2,
  },
  {
    id: 'drift-shell',
    sku: 'ST-DS-003',
    name: 'Drift Shell',
    pillName: 'Drift Shell',
    description:
      'Seam-taped lightweight technical hooded shell built with storm-sealed chest zips and breathable weatherproof nylon weave.',
    price: 16499,
    originalPrice: 19999,
    discountPercent: 18,
    category: 'Technical Shells',
    colors: [
      { name: 'Cloud Grey', hex: '#CDD2D6' },
      { name: 'Ash Lavender', hex: '#ACA3BE' },
      { name: 'Graphite', hex: '#383B40' },
    ],
    sizes: ['S', 'M', 'L', 'XL'],
    stock: 15,
    status: 'Active',
    featured: true,
    isNewArrival: false,
    originalImageUrl: higgsProxy(SHEET_FILE, 2048),
    packshotUrl: higgsProxy(SHEET_FILE, 2048),
    packshotCrop: { x: 137, y: 1024, w: 748, h: 901 },
    wearPlateUrl: '/plates/drift-shell.webp',
    tryOnStatus: 'Ready',
    bgRemovalStatus: 'Ready',
    sortOrder: 3,
  },
  {
    id: 'harbor-parka',
    sku: 'ST-HP-004',
    name: 'Harbor Parka',
    pillName: 'Harbor Parka',
    description:
      'Deep-navy insulated longline parka combining matte storm-resistant twill, concealed snap placket, and structured winter hood.',
    price: 23999,
    originalPrice: 28999,
    discountPercent: 17,
    category: 'Parkas',
    colors: [
      { name: 'Deep Navy', hex: '#263448' },
      { name: 'Charcoal', hex: '#2E2F36' },
      { name: 'Mulberry', hex: '#4A3658' },
    ],
    sizes: ['S', 'M', 'L', 'XL'],
    stock: 12,
    status: 'Active',
    featured: true,
    isNewArrival: true,
    originalImageUrl: higgsProxy(SHEET_FILE, 2048),
    packshotUrl: higgsProxy(SHEET_FILE, 2048),
    packshotCrop: { x: 1146, y: 1011, w: 776, h: 966 },
    wearPlateUrl: '/plates/harbor-parka.webp',
    tryOnStatus: 'Ready',
    bgRemovalStatus: 'Ready',
    sortOrder: 4,
  },
];

function serializeTimestamp(val: unknown): string {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

function slugifyId(text: string): string {
  const cleaned = String(text || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || `item-${Date.now().toString(36)}`;
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'products', 'alpine-puffer'));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('the client is offline') || msg.includes('PERMISSION_DENIED') || msg.includes('permission-denied')) {
      console.warn('Firestore is not reachable yet — confirm Cloud Firestore is created and firestore.rules are published.');
    }
  }
}

async function checkIsAdmin(user: User | null): Promise<boolean> {
  if (!user || !user.emailVerified) return false;
  if ((user.email || '').trim().toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL) return true;
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists();
  } catch {
    return false;
  }
}

function formatAuthError(error: unknown): string {
  const code = (error as { code?: string })?.code || '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email ID or password. Please check your details and try again.';
    case 'auth/email-already-in-use':
      return 'An account with this email ID already exists. Try signing in instead.';
    case 'auth/weak-password':
      return 'Please choose a stronger password (at least 6 characters).';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/popup-closed-by-user':
      return 'Google sign-in window was closed before completing sign-in.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in popup. Please allow popups and try again.';
    case 'auth/unauthorized-domain':
      return 'This domain is not yet authorized for sign-in in your Style Tower auth settings.';
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not enabled yet. Please try another option.';
    case 'auth/configuration-not-found':
      return 'Sign-in is not enabled yet in the Style Tower authentication settings.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment and try again.';
    case 'auth/user-disabled':
      return 'This account has been disabled.';
    default:
      return error instanceof Error ? error.message : 'Authentication failed. Please try again.';
  }
}

function normalizeProductDoc(id: string, raw: Record<string, unknown>) {
  return {
    id: String(raw.id || id),
    sku: String(raw.sku || ''),
    name: String(raw.name || 'Untitled'),
    pillName: String(raw.pillName || raw.name || 'Untitled'),
    description: String(raw.description || ''),
    price: Number(raw.price) || 0,
    originalPrice: Number(raw.originalPrice) || Number(raw.price) || 0,
    discountPercent: Number(raw.discountPercent) || 0,
    category: String(raw.category || 'Puffer Jackets'),
    colors: Array.isArray(raw.colors) ? raw.colors : [],
    sizes: Array.isArray(raw.sizes) ? raw.sizes : ['S', 'M', 'L', 'XL'],
    stock: Number(raw.stock) || 0,
    status: String(raw.status || 'Active'),
    featured: Boolean(raw.featured),
    isNewArrival: Boolean(raw.isNewArrival),
    originalImageUrl: String(raw.originalImageUrl || ''),
    packshotUrl: String(raw.packshotUrl || raw.originalImageUrl || ''),
    packshotCrop: raw.packshotCrop || null,
    wearPlateUrl: String(raw.wearPlateUrl || ''),
    tryOnStatus: String(raw.tryOnStatus || 'Not Set'),
    bgRemovalStatus: String(raw.bgRemovalStatus || 'Not Set'),
    sortOrder: Number(raw.sortOrder) || 0,
    createdAt: serializeTimestamp(raw.createdAt),
    updatedAt: serializeTimestamp(raw.updatedAt),
  };
}

function normalizeOrderDoc(id: string, raw: Record<string, unknown>) {
  return {
    id: String(raw.id || id),
    userId: String(raw.userId || ''),
    customerName: String(raw.customerName || ''),
    email: String(raw.email || ''),
    phone: String(raw.phone || ''),
    address: String(raw.address || ''),
    city: String(raw.city || ''),
    pincode: String(raw.pincode || ''),
    items: Array.isArray(raw.items) ? raw.items : [],
    subtotal: Number(raw.subtotal) || 0,
    total: Number(raw.total) || 0,
    paymentMethod: String(raw.paymentMethod || 'Cash on Delivery'),
    status: String(raw.status || 'Placed'),
    createdAt: serializeTimestamp(raw.createdAt),
    updatedAt: serializeTimestamp(raw.updatedAt),
  };
}

async function ensureCustomerProfile(user: User, extra?: { name?: string; phone?: string }) {
  const ref = doc(db, 'customers', user.uid);
  try {
    const snap = await getDoc(ref);
    const displayName = (extra?.name || user.displayName || user.email?.split('@')[0] || 'Customer')
      .trim()
      .slice(0, 120);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        name: displayName,
        email: (user.email || '').trim().slice(0, 160),
        phone: (extra?.phone || user.phoneNumber || '').trim().slice(0, 24),
        photoUrl: (user.photoURL || '').slice(0, 1024),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (extra?.name || extra?.phone) {
      await updateDoc(ref, {
        name: displayName,
        phone: (extra?.phone ?? String(snap.data().phone || '')).trim().slice(0, 24),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    console.warn('Customer profile sync skipped:', err);
  }
}

export const StyleTowerFB = {
  assets: ASSET_URLS,
  starterProducts: STARTER_PRODUCTS,
  starterCategories: STARTER_CATEGORIES,
  formatAuthError,

  getCurrentUser: () => auth.currentUser,
  checkIsAdmin: () => checkIsAdmin(auth.currentUser),

  onAuthChange(cb: (state: { user: User | null; isAdmin: boolean }) => void) {
    return onAuthStateChanged(auth, async (user) => {
      const isAdmin = await checkIsAdmin(user);
      cb({ user: user || null, isAdmin });
    });
  },

  async signInEmail(email: string, password: string) {
    const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
    await ensureCustomerProfile(cred.user);
    const isAdmin = await checkIsAdmin(cred.user);
    return { user: cred.user, isAdmin };
  },

  async signUpEmail(name: string, email: string, password: string, phone: string) {
    const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
    if (name.trim()) {
      await updateProfile(cred.user, { displayName: name.trim().slice(0, 120) });
    }
    await ensureCustomerProfile(cred.user, { name, phone });
    let verificationSent = false;
    try {
      await sendEmailVerification(cred.user);
      verificationSent = true;
    } catch {
      verificationSent = false;
    }
    const isAdmin = await checkIsAdmin(cred.user);
    return { user: cred.user, isAdmin, verificationSent };
  },

  async signInGoogle() {
    const cred = await signInWithPopup(auth, googleProvider);
    await ensureCustomerProfile(cred.user);
    const isAdmin = await checkIsAdmin(cred.user);
    return { user: cred.user, isAdmin };
  },

  async resetPassword(email: string) {
    await sendPasswordResetEmail(auth, email.trim());
  },

  async resendVerification() {
    if (!auth.currentUser) throw new Error('Not signed in');
    await sendEmailVerification(auth.currentUser);
  },

  async reloadUser() {
    if (!auth.currentUser) return null;
    await auth.currentUser.reload();
    const isAdmin = await checkIsAdmin(auth.currentUser);
    return { user: auth.currentUser, isAdmin };
  },

  async signOut() {
    await signOut(auth);
  },

  // Public Catalogue Reads (bounded with limit; never writes automatically!)
  async fetchProducts() {
    try {
      const snap = await getDocs(query(collection(db, 'products'), limit(100)));
      const products = snap.docs
        .map((d) => normalizeProductDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
      return {
        products,
        fromFirestore: products.length > 0,
        baseModelUrl: ASSET_URLS.baseModelUrl,
        baseModelUrlMobile: ASSET_URLS.baseModelUrlMobile,
        sheetUrl: ASSET_URLS.sheetUrl,
        sheetUrlMobile: ASSET_URLS.sheetUrlMobile,
      };
    } catch (err) {
      handleFirestoreError(auth, err, OperationType.LIST, 'products');
    }
  },

  async fetchCategories() {
    try {
      const snap = await getDocs(query(collection(db, 'categories'), limit(50)));
      return snap.docs
        .map((d) => {
          const r = d.data() as Record<string, unknown>;
          return {
            id: String(r.id || d.id),
            name: String(r.name || ''),
            slug: String(r.slug || d.id),
            sortOrder: Number(r.sortOrder) || 0,
            active: r.active !== false,
            createdAt: serializeTimestamp(r.createdAt),
            updatedAt: serializeTimestamp(r.updatedAt),
          };
        })
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    } catch (err) {
      handleFirestoreError(auth, err, OperationType.LIST, 'categories');
    }
  },

  // Private Persistent Cart Sync (cart/{uid})
  async fetchCart() {
    const uid = auth.currentUser?.uid;
    if (!uid) return null;
    try {
      const snap = await getDoc(doc(db, 'cart', uid));
      if (!snap.exists()) return [];
      const items = snap.data().items;
      return Array.isArray(items) ? items : [];
    } catch (err) {
      handleFirestoreError(auth, err, OperationType.GET, `cart/${uid}`);
    }
  },

  async saveCart(items: unknown[]) {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    const bounded = Array.isArray(items) ? items.slice(0, 30) : [];
    try {
      await setDoc(doc(db, 'cart', uid), {
        userId: uid,
        items: bounded,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      console.warn('Cart sync skipped:', err);
    }
  },

  // Orders
  async fetchMyOrders() {
    const uid = auth.currentUser?.uid;
    if (!uid) return [];
    try {
      const snap = await getDocs(
        query(collection(db, 'orders'), where('userId', '==', uid), limit(50))
      );
      return snap.docs
        .map((d) => normalizeOrderDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch (err) {
      handleFirestoreError(auth, err, OperationType.LIST, 'orders');
    }
  },

  async placeOrder(payload: {
    customerName: string;
    email: string;
    phone: string;
    address: string;
    city: string;
    pincode: string;
    items: Array<{ id: string; name: string; size?: string; color?: string; qty: number; price: number }>;
    paymentMethod?: string;
  }) {
    const user = auth.currentUser;
    if (!user) throw new Error('Please sign in to place your order.');
    if (!user.emailVerified) {
      throw new Error('Please verify your email address from your account page before placing an order.');
    }

    const orderId = `ST-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const cleanItems = payload.items.slice(0, 30).map((it) => ({
      productId: String(it.id || '').slice(0, 128),
      name: String(it.name || 'Item').slice(0, 120),
      size: String(it.size || 'M').slice(0, 20),
      color: String(it.color || 'Default').slice(0, 40),
      qty: Math.max(1, Math.min(20, Math.round(Number(it.qty) || 1))),
      price: Math.max(0, Math.round(Number(it.price) || 0)),
    }));
    const subtotal = cleanItems.reduce((sum, it) => sum + it.price * it.qty, 0);
    if (subtotal <= 0) throw new Error('Your shopping bag is empty.');

    const docData = {
      id: orderId,
      userId: user.uid,
      customerName: payload.customerName.trim().slice(0, 120),
      email: payload.email.trim().slice(0, 160),
      phone: payload.phone.trim().slice(0, 24),
      address: payload.address.trim().slice(0, 300),
      city: payload.city.trim().slice(0, 80),
      pincode: payload.pincode.trim().slice(0, 12),
      items: cleanItems,
      subtotal,
      total: subtotal,
      paymentMethod: (payload.paymentMethod || 'Cash on Delivery').slice(0, 40),
      status: 'Placed',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'orders', orderId), docData);
      return {
        ...docData,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    } catch (err) {
      handleFirestoreError(auth, err, OperationType.CREATE, `orders/${orderId}`);
    }
  },

  // Resolve st-media:// gallery images (with memory cache)
  getCachedMediaUrl(url: string): string {
    if (!url) return '';
    if (!isStMediaUrl(url)) return url;
    return mediaCache.get(getStMediaId(url)) || '';
  },

  async resolveMediaUrl(url: string): Promise<string> {
    if (!url) return '';
    if (!isStMediaUrl(url)) return url;
    const id = getStMediaId(url);
    const cached = mediaCache.get(id);
    if (cached) return cached;
    const pending = mediaInFlight.get(id);
    if (pending) return pending;

    const task = getDoc(doc(db, 'productMedia', id))
      .then((snap) => {
        if (!snap.exists()) return '';
        const dataUrl = String(snap.data().dataUrl || '');
        if (/^data:image\/(webp|jpeg|png);base64,/.test(dataUrl)) {
          mediaCache.set(id, dataUrl);
          return dataUrl;
        }
        return '';
      })
      .catch(() => '')
      .finally(() => {
        mediaInFlight.delete(id);
      });

    mediaInFlight.set(id, task);
    return task;
  },

  async deleteMediaRef(url: string) {
    if (!isStMediaUrl(url)) return;
    const id = getStMediaId(url);
    mediaCache.delete(id);
    try {
      await deleteDoc(doc(db, 'productMedia', id));
    } catch {
      // Best-effort cleanup
    }
  },

  // Admin: Gallery Image Upload — compresses on-device, tries Firebase Storage first,
  // and seamlessly falls back to Firestore /productMedia/{id} when Storage isn't enabled yet.
  async uploadProductImage(productId: string, file: File): Promise<{ url: string; provider: 'storage' | 'cloud-db'; previewUrl: string }> {
    if (!file) throw new Error('No image selected.');
    if (!file.type || !file.type.startsWith('image/')) {
      throw new Error('Please choose an image file from your gallery (JPG, PNG, or WebP).');
    }
    if (file.size > 25 * 1024 * 1024) {
      throw new Error('Please select an image smaller than 25 MB.');
    }

    const compressed = await compressImageFile(file);
    const safeProdId = slugifyId(productId || 'product');
    const ext = compressed.contentType === 'image/png' ? 'png' : compressed.contentType === 'image/webp' ? 'webp' : 'jpg';
    const mediaId = `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

    // 1. Try Firebase Storage first with a short timeout
    try {
      const targetRef = storageRef(storage, `products/${safeProdId}/${mediaId}.${ext}`);
      const downloadUrl = await Promise.race<string>([
        uploadBytes(targetRef, compressed.blob, { contentType: compressed.contentType }).then(() =>
          getDownloadURL(targetRef)
        ),
        new Promise<string>((_, reject) =>
          window.setTimeout(() => reject(new Error('storage-timeout')), 4500)
        ),
      ]);
      return { url: downloadUrl, provider: 'storage', previewUrl: downloadUrl };
    } catch {
      // 2. Fallback: store compressed image cleanly in /productMedia/{mediaId}
      try {
        await setDoc(doc(db, 'productMedia', mediaId), {
          id: mediaId,
          productId: safeProdId,
          contentType: compressed.contentType,
          dataUrl: compressed.dataUrl,
          createdAt: serverTimestamp(),
        });
        mediaCache.set(mediaId, compressed.dataUrl);
        return { url: `st-media://${mediaId}`, provider: 'cloud-db', previewUrl: compressed.dataUrl };
      } catch (err) {
        handleFirestoreError(auth, err, OperationType.CREATE, `productMedia/${mediaId}`);
      }
    }
  },

  // Admin Dashboard Data Loader
  async fetchAdminDashboard() {
    const [prodRes, categories, orderSnap, custSnap] = await Promise.all([
      this.fetchProducts(),
      this.fetchCategories(),
      getDocs(query(collection(db, 'orders'), limit(100))).catch((err) => {
        handleFirestoreError(auth, err, OperationType.LIST, 'orders');
      }),
      getDocs(query(collection(db, 'customers'), limit(100))).catch((err) => {
        handleFirestoreError(auth, err, OperationType.LIST, 'customers');
      }),
    ]);

    const products = prodRes.products;
    const orders = orderSnap.docs
      .map((d) => normalizeOrderDoc(d.id, d.data() as Record<string, unknown>))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const customers = custSnap.docs.map((d) => {
      const r = d.data() as Record<string, unknown>;
      return {
        uid: String(r.uid || d.id),
        name: String(r.name || ''),
        email: String(r.email || ''),
        phone: String(r.phone || ''),
        createdAt: serializeTimestamp(r.createdAt),
      };
    });

    const catSet = new Set<string>(categories.map((c) => c.name));
    products.forEach((p) => catSet.add(p.category));

    const recentUploads = products.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);
    const recentUpdates = products.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);

    return {
      stats: {
        totalProducts: products.length,
        activeProducts: products.filter((p) => p.status === 'Active').length,
        outOfStockProducts: products.filter((p) => p.status === 'Out of Stock' || p.stock <= 0).length,
        totalCategories: catSet.size,
        totalOrders: orders.length,
        totalCustomers: customers.length,
      },
      products,
      categories,
      orders,
      customers,
      recentUploads,
      recentUpdates,
    };
  },

  // Admin: Product CRUD
  async saveProduct(input: Record<string, unknown>, existingId?: string) {
    const id = existingId ? slugifyId(existingId) : slugifyId(String(input.id || input.name || 'product'));
    const price = Math.max(0, Math.round(Number(input.price) || 0));
    const originalPrice = Math.max(price, Math.round(Number(input.originalPrice) || price));
    const discountPercent =
      originalPrice > 0 ? Math.max(0, Math.min(100, Math.round(((originalPrice - price) / originalPrice) * 100))) : 0;

    const basePayload = {
      id,
      sku: String(input.sku || `ST-${id.slice(0, 6).toUpperCase()}`).trim().slice(0, 64),
      name: String(input.name || '').trim().slice(0, 120),
      pillName: String(input.pillName || input.name || '').trim().slice(0, 60),
      description: String(input.description || '').trim().slice(0, 2000),
      price,
      originalPrice,
      discountPercent,
      category: String(input.category || 'Puffer Jackets').trim().slice(0, 80),
      colors: Array.isArray(input.colors) ? input.colors.slice(0, 20) : [],
      sizes: Array.isArray(input.sizes) && input.sizes.length ? input.sizes.slice(0, 20) : ['S', 'M', 'L', 'XL'],
      stock: Math.max(0, Math.min(1000000, Math.round(Number(input.stock) || 0))),
      status: ['Active', 'Draft', 'Out of Stock'].includes(String(input.status))
        ? String(input.status)
        : 'Active',
      featured: Boolean(input.featured),
      isNewArrival: Boolean(input.isNewArrival),
      originalImageUrl: String(input.originalImageUrl || '').trim().slice(0, 1024),
      packshotUrl: String(input.packshotUrl || input.originalImageUrl || '').trim().slice(0, 1024),
      packshotCrop: input.packshotCrop || null,
      wearPlateUrl: String(input.wearPlateUrl || '').trim().slice(0, 1024),
      tryOnStatus: String(input.wearPlateUrl ? 'Ready' : input.tryOnStatus || 'Not Set'),
      bgRemovalStatus: String(input.packshotUrl ? 'Ready' : input.bgRemovalStatus || 'Not Set'),
      sortOrder: Math.max(0, Math.round(Number(input.sortOrder) || 10)),
      updatedAt: serverTimestamp(),
    };

    try {
      const ref = doc(db, 'products', id);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        const updateFields = { ...basePayload };
        delete (updateFields as { id?: string }).id;
        await updateDoc(ref, updateFields);
      } else {
        await setDoc(ref, { ...basePayload, createdAt: serverTimestamp() });
      }
      return id;
    } catch (err) {
      handleFirestoreError(auth, err, OperationType.WRITE, `products/${id}`);
    }
  },

  async patchProductFields(
    productId: string,
    patch: { status?: string; stock?: number; featured?: boolean; isNewArrival?: boolean }
  ) {
    const update: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (patch.status && ['Active', 'Draft', 'Out of Stock'].includes(patch.status)) {
      update.status = patch.status;
    }
    if (typeof patch.stock === 'number' && Number.isFinite(patch.stock)) {
      update.stock = Math.max(0, Math.min(1000000, Math.round(patch.stock)));
    }
    if (typeof patch.featured === 'boolean') {
      update.featured = patch.featured;
    }
    if (typeof patch.isNewArrival === 'boolean') {
      update.isNewArrival = patch.isNewArrival;
    }
    try {
      await updateDoc(doc(db, 'products', productId), update);
    } catch (err) {
      handleFirestoreError(auth, err, OperationType.UPDATE, `products/${productId}`);
    }
  },

  async deleteProduct(productId: string) {
    try {
      await deleteDoc(doc(db, 'products', productId));
    } catch (err) {
      handleFirestoreError(auth, err, OperationType.DELETE, `products/${productId}`);
    }
  },

  // Admin: Categories CRUD
  async saveCategory(name: string, sortOrder: number, existingId?: string) {
    const cleanName = name.trim().slice(0, 80);
    const id = existingId ? slugifyId(existingId) : slugifyId(cleanName);
    const slug = slugifyId(cleanName);
    try {
      const ref = doc(db, 'categories', id);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await updateDoc(ref, {
          name: cleanName,
          slug,
          sortOrder: Math.max(0, Math.round(Number(sortOrder) || 0)),
          active: true,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          id,
          name: cleanName,
          slug,
          sortOrder: Math.max(0, Math.round(Number(sortOrder) || 0)),
          active: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      return id;
    } catch (err) {
      handleFirestoreError(auth, err, OperationType.WRITE, `categories/${id}`);
    }
  },

  async deleteCategory(categoryId: string) {
    try {
      await deleteDoc(doc(db, 'categories', categoryId));
    } catch (err) {
      handleFirestoreError(auth, err, OperationType.DELETE, `categories/${categoryId}`);
    }
  },

  // Admin: Order Status Update
  async updateOrderStatus(orderId: string, status: string) {
    const allowed = ['Placed', 'Confirmed', 'Shipped', 'Delivered', 'Cancelled'];
    if (!allowed.includes(status)) throw new Error('Invalid order status.');
    try {
      await updateDoc(doc(db, 'orders', orderId), {
        status,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(auth, err, OperationType.UPDATE, `orders/${orderId}`);
    }
  },

  // Non-destructive Starter Seed — skips any existing document so live data is NEVER overwritten
  async seedStarterCatalogue() {
    let addedCategories = 0;
    let addedProducts = 0;
    for (const c of STARTER_CATEGORIES) {
      const ref = doc(db, 'categories', c.id);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          ...c,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        addedCategories++;
      }
    }
    for (const p of STARTER_PRODUCTS) {
      const ref = doc(db, 'products', p.id);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          ...p,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        addedProducts++;
      }
    }
    return { addedCategories, addedProducts };
  },
};

declare global {
  interface Window {
    StyleTowerFB?: typeof StyleTowerFB;
  }
}

window.StyleTowerFB = StyleTowerFB;
window.dispatchEvent(new CustomEvent('styletower-fb-ready'));

if (typeof window !== 'undefined') {
  testConnection();
}
