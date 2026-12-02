/* =========================================================
   CanteenTech PWA Prototype — Nexora Innovations
   Storage: IndexedDB (Offline-First) + Append-Only Delta Queue
   ========================================================= */

const DB_NAME = 'CanteenTechDB';
const DB_VERSION = 1;
let db;
let html5QrCode = null;
let pendingUnknownCode = '';
let activePayCustomerId = null;

const state = {
  products: [],
  sales: [],
  customers: [],
  syncQueue: [],
  cart: [],
  activeCategory: 'All',
  staffRole: localStorage.getItem('ct_staff_role') || null
};

const SEED_PRODUCTS = [
  { id: 'P1', name: 'Pork Adobo w/ Rice', category: 'Meals / Ulam', type: 'Batch', cost: 38, price: 60, stock: 35, minStock: 10, barcode: '' },
  { id: 'P2', name: 'Chicken Sisig w/ Rice', category: 'Meals / Ulam', type: 'Batch', cost: 42, price: 65, stock: 25, minStock: 8, barcode: '' },
  { id: 'P3', name: 'Rush Combo (Rice+Ulam+Water)', category: 'Combos', type: 'Batch', cost: 48, price: 75, stock: 20, minStock: 5, barcode: '' },
  { id: 'P4', name: 'Pancit Guisado', category: 'Meals / Ulam', type: 'Batch', cost: 18, price: 30, stock: 8, minStock: 10, barcode: '' },
  { id: 'P5', name: 'Turon (2 pcs)', category: 'Snacks', type: 'Batch', cost: 12, price: 25, stock: 30, minStock: 10, barcode: '' },
  { id: 'P6', name: 'Bottled Water 500ml', category: 'Drinks', type: 'Packaged', cost: 10, price: 20, stock: 48, minStock: 12, barcode: '48001' },
  { id: 'P7', name: 'Iced Tea 350ml', category: 'Drinks', type: 'Packaged', cost: 16, price: 25, stock: 24, minStock: 10, barcode: '48002' },
  { id: 'P8', name: 'SkyFlakes Crackers', category: 'Snacks', type: 'Packaged', cost: 7, price: 12, stock: 6, minStock: 10, barcode: '48003' }
];

const SEED_CUSTOMERS = [
  { id: 'C1', name: 'Engr. R. Santos (Faculty)', ref: 'CET-Faculty', balance: 120, cap: 500 },
  { id: 'C2', name: 'A. Dela Cruz', ref: 'BCPET-3101', balance: 65, cap: 200 }
];

const STAFF_PINS = {
  '1234': 'Cashier (Counter 1)',
  '0000': 'Canteen Manager'
};

// ---------- IndexedDB Helpers ----------
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const database = e.target.result;
      if (!database.objectStoreNames.contains('products')) database.createObjectStore('products', { keyPath: 'id' });
      if (!database.objectStoreNames.contains('sales')) database.createObjectStore('sales', { keyPath: 'id' });
      if (!database.objectStoreNames.contains('customers')) database.createObjectStore('customers', { keyPath: 'id' });
      if (!database.objectStoreNames.contains('syncQueue')) database.createObjectStore('syncQueue', { keyPath: 'queueId', autoIncrement: true });
    };
    req.onsuccess = (e) => { db = e.target.result; resolve(db); };
    req.onerror = (e) => reject(e.target.error);
  });
}

function dbGetAll(store) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbPut(store, item) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).put(item);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbDelete(store, key) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

function dbClear(store) {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// ---------- Utilities ----------
const peso = (n) => `₱${Number(n || 0).toFixed(2)}`;

function showToast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.borderLeftColor = isError ? 'var(--accent)' : 'var(--green)';
  el.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), 2600);
}

// ---------- Initialization ----------
async function init() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  await openDB();

  const existingProducts = await dbGetAll('products');
  if (existingProducts.length === 0) {
    for (const p of SEED_PRODUCTS) await dbPut('products', p);
    for (const c of SEED_CUSTOMERS) await dbPut('customers', c);
  }

  await refreshState();
  bindEvents();
  updateNetworkUI();

  if (state.staffRole) {
    document.getElementById('loginOverlay').classList.remove('show');
    document.getElementById('staffBadge').textContent = state.staffRole;
  }
}

async function refreshState() {
  state.products = await dbGetAll('products');
  state.sales = (await dbGetAll('sales')).sort((a, b) => b.timestamp - a.timestamp);
  state.customers = await dbGetAll('customers');
  state.syncQueue = await dbGetAll('syncQueue');
  renderAll();
}

function renderAll() {
  renderCategories();
  renderProductGrid();
  renderCart();
  renderInventoryTable();
  renderCreditTable();
  renderCreditDropdown();
  renderReports();
  updateBadges();
}

function updateBadges() {
  const lowCount = state.products.filter((p) => p.stock <= p.minStock).length;
  document.getElementById('lowStockCount').textContent = lowCount;
  document.getElementById('syncBadge').textContent = state.syncQueue.length;
}

// ---------- Network & Cloud Sync Simulation ----------
function updateNetworkUI() {
  const online = navigator.onLine;
  const el = document.getElementById('netStatus');
  el.innerHTML = online
    ? '<span class="dot dot-online"></span> Online'
    : '<span class="dot dot-offline"></span> Offline (Local IndexedDB)';
  if (online && state.syncQueue.length > 0) {
    syncCloud(true);
  }
}

async function syncCloud(auto = false) {
  if (!navigator.onLine) {
    showToast('Offline — sales stay safely queued in IndexedDB.', true);
    return;
  }
  if (state.syncQueue.length === 0) {
    if (!auto) showToast('Everything is already synced with cloud.');
    return;
  }
  // Prototype Cloud Sync Simulation:
  // For Finals/Production, replace this block with Firebase Firestore addDoc() batch writes.
  for (const sale of state.sales) {
    if (!sale.synced) {
      sale.synced = true;
      await dbPut('sales', sale);
    }
  }
  const syncedCount = state.syncQueue.length;
  await dbClear('syncQueue');
  await refreshState();
  showToast(`Synced ${syncedCount} queued record(s) to cloud!`);
}

// ---------- POS Cashier ----------
function renderCategories() {
  const cats = ['All', ...new Set(state.products.map((p) => p.category))];
  const container = document.getElementById('categoryFilters');
  container.innerHTML = cats.map((c) => `
    <button class="cat-chip ${state.activeCategory === c ? 'active' : ''}" data-cat="${c}">${c}</button>
  `).join('');
  container.querySelectorAll('.cat-chip').forEach((btn) => {
    btn.onclick = () => {
      state.activeCategory = btn.dataset.cat;
      renderCategories();
      renderProductGrid();
    };
  });
}

function renderProductGrid() {
  const q = document.getElementById('posSearch').value.trim().toLowerCase();
  const filtered = state.products.filter((p) => {
    const matchCat = state.activeCategory === 'All' || p.category === state.activeCategory;
    const matchQ = !q || p.name.toLowerCase().includes(q) || (p.barcode && p.barcode.includes(q));
    return matchCat && matchQ;
  });

  const grid = document.getElementById('productGrid');
  grid.innerHTML = filtered.map((p) => {
    const isOut = p.stock <= 0;
    const isLow = p.stock > 0 && p.stock <= p.minStock;
    return `
      <button class="prod-card ${isOut ? 'out' : ''}" data-id="${p.id}" ${isOut ? 'disabled' : ''}>
        <div class="prod-name">${p.name}</div>
        <div class="prod-price">${peso(p.price)}</div>
        <div class="prod-meta">
          <span class="badge ${isLow ? 'badge-low' : 'badge-ok'}">
            ${isOut ? 'OUT' : `${p.stock} left`}
          </span>
          ${p.type === 'Batch' ? '<span class="badge badge-batch">Batch</span>' : `<span>${p.barcode || 'Quick'}</span>`}
        </div>
      </button>
    `;
  }).join('') || '<p style="color:var(--muted);">No matching items found.</p>';

  grid.querySelectorAll('.prod-card').forEach((card) => {
    card.onclick = () => addToCart(card.dataset.id);
  });
}

function addToCart(productId) {
  const prod = state.products.find((p) => p.id === productId);
  if (!prod || prod.stock <= 0) return showToast('Item out of stock!', true);

  const existing = state.cart.find((c) => c.productId === productId);
  if (existing) {
    if (existing.qty >= prod.stock) return showToast('Reached available stock limit!', true);
    existing.qty += 1;
  } else {
    state.cart.push({ productId: prod.id, name: prod.name, price: prod.price, cost: prod.cost, qty: 1, isMisc: false });
  }
  renderCart();
}

function handleBarcodeLookup(code) {
  const clean = code.trim();
  if (!clean) return;
  const prod = state.products.find((p) => p.barcode === clean);
  if (prod) {
    addToCart(prod.id);
    showToast(`Scanned: ${prod.name}`);
  } else {
    pendingUnknownCode = clean;
    document.getElementById('unknownCodeText').textContent = clean;
    document.getElementById('miscPrice').value = '';
    document.getElementById('unknownBarcodeModal').classList.add('show');
  }
}

function getCartTotal() {
  return state.cart.reduce((sum, item) => sum + item.price * item.qty, 0);
}

function renderCart() {
  const list = document.getElementById('cartItems');
  if (state.cart.length === 0) {
    list.innerHTML = '<p style="color:var(--muted); font-size:0.86rem; padding:12px 0;">Tap items or scan barcode to start an order.</p>';
  } else {
    list.innerHTML = state.cart.map((item, idx) => `
      <div class="cart-row">
        <div>
          <div style="font-weight:600; font-size:0.88rem;">${item.name}</div>
          <small style="color:var(--muted);">${peso(item.price)} each</small>
        </div>
        <div class="qty-ctrl">
          <button onclick="changeQty(${idx}, -1)">-</button>
          <span>${item.qty}</span>
          <button onclick="changeQty(${idx}, 1)">+</button>
        </div>
      </div>
    `).join('');
  }
  document.getElementById('cartSubtotal').textContent = peso(getCartTotal());
  updateChangeAndCreditWarning();
}

window.changeQty = function(idx, delta) {
  const item = state.cart[idx];
  if (!item) return;
  if (delta > 0 && !item.isMisc) {
    const prod = state.products.find((p) => p.id === item.productId);
    if (prod && item.qty >= prod.stock) return showToast('No more stock available.', true);
  }
  item.qty += delta;
  if (item.qty <= 0) state.cart.splice(idx, 1);
  renderCart();
};

function updateChangeAndCreditWarning() {
  const total = getCartTotal();
  const tendered = parseFloat(document.getElementById('cashReceived').value) || 0;
  const change = Math.max(0, tendered - total);
  document.getElementById('changeDisplay').textContent = peso(change);

  const method = document.getElementById('paymentMethod').value;
  const warn = document.getElementById('creditCapWarn');
  if (method === 'Credit') {
    const cid = document.getElementById('creditCustomerSelect').value;
    const cust = state.customers.find((c) => c.id === cid);
    if (cust && (cust.balance + total > cust.cap)) {
      warn.style.display = 'block';
      warn.textContent = `Warning: New balance (${peso(cust.balance + total)}) exceeds credit cap (${peso(cust.cap)}).`;
    } else {
      warn.style.display = 'none';
    }
  }
}

async function completeSale() {
  if (state.cart.length === 0) return showToast('Cart is empty.', true);
  const total = getCartTotal();
  const totalCost = state.cart.reduce((s, i) => s + (i.cost * i.qty), 0);
  const method = document.getElementById('paymentMethod').value;

  let amountPaid = total, change = 0, customerId = null, customerName = '', reference = '';

  if (method === 'Cash') {
    amountPaid = parseFloat(document.getElementById('cashReceived').value);
    if (isNaN(amountPaid) || amountPaid < total) {
      return showToast('Cash tendered is less than total!', true);
    }
    change = amountPaid - total;
  } else if (method === 'GCash') {
    reference = document.getElementById('gcashRef').value.trim();
    if (!reference) return showToast('Enter GCash reference digits.', true);
  } else if (method === 'Credit') {
    customerId = document.getElementById('creditCustomerSelect').value;
    const cust = state.customers.find((c) => c.id === customerId);
    if (!cust) return showToast('Select a valid credit account.', true);
    customerName = cust.name;
    cust.balance += total;
    await dbPut('customers', cust);
  }

  // Deduct Inventory Stock
  const stockDeltas = [];
  for (const item of state.cart) {
    if (!item.isMisc) {
      const prod = state.products.find((p) => p.id === item.productId);
      if (prod) {
        prod.stock = Math.max(0, prod.stock - item.qty);
        await dbPut('products', prod);
        stockDeltas.push({ productId: prod.id, delta: -item.qty });
      }
    }
  }

  // Save Time-Stamped Sale Locally First (IndexedDB)
  const sale = {
    id: 'TX-' + Date.now(),
    timestamp: Date.now(),
    items: JSON.parse(JSON.stringify(state.cart)),
    total,
    totalCost,
    profit: total - totalCost,
    paymentMethod: method,
    reference,
    customerId,
    customerName,
    amountPaid,
    change,
    synced: false
  };
  await dbPut('sales', sale);

  // Append Delta Event to Sync Queue (prevents multi-device overwrite conflicts)
  await dbPut('syncQueue', {
    type: 'SALE_DELTA',
    saleId: sale.id,
    stockDeltas,
    timestamp: sale.timestamp
  });

  // Reset POS inputs
  state.cart = [];
  document.getElementById('cashReceived').value = '';
  document.getElementById('gcashRef').value = '';
  await refreshState();
  showToast(navigator.onLine ? 'Sale recorded locally & ready to sync!' : 'Saved offline to IndexedDB!');
}

// ---------- Inventory CRUD ----------
function renderInventoryTable() {
  const tbody = document.getElementById('inventoryTableBody');
  tbody.innerHTML = state.products.map((p) => {
    const isLow = p.stock <= p.minStock;
    const margin = p.price - p.cost;
    return `
      <tr>
        <td><strong>${p.name}</strong><br><small style="color:var(--muted);">${p.category} ${p.barcode ? '• ' + p.barcode : ''}</small></td>
        <td><span class="badge ${p.type === 'Batch' ? 'badge-batch' : 'badge-ok'}">${p.type}</span></td>
        <td>${peso(p.cost)}</td>
        <td>${peso(p.price)}</td>
        <td style="color:var(--green);">${peso(margin)}</td>
        <td><span class="badge ${isLow ? 'badge-low' : 'badge-ok'}">${p.stock}</span></td>
        <td style="white-space:nowrap;">
          <button class="btn btn-sm" onclick="editProduct('${p.id}')">Edit</button>
          <button class="btn btn-sm" onclick="restockQuick('${p.id}', 10)">+10</button>
          <button class="btn btn-sm" style="color:var(--accent);" onclick="deleteProduct('${p.id}')">Del</button>
        </td>
      </tr>
    `;
  }).join('');
}

window.editProduct = function(id) {
  const p = state.products.find((x) => x.id === id);
  if (!p) return;
  document.getElementById('invId').value = p.id;
  document.getElementById('invName').value = p.name;
  document.getElementById('invCategory').value = p.category;
  document.getElementById('invType').value = p.type;
  document.getElementById('invCost').value = p.cost;
  document.getElementById('invPrice').value = p.price;
  document.getElementById('invStock').value = p.stock;
  document.getElementById('invMinStock').value = p.minStock;
  document.getElementById('invBarcode').value = p.barcode || '';
};

window.restockQuick = async function(id, qty) {
  const p = state.products.find((x) => x.id === id);
  if (!p) return;
  p.stock += qty;
  await dbPut('products', p);
  await dbPut('syncQueue', { type: 'RESTOCK_DELTA', productId: id, delta: qty, timestamp: Date.now() });
  await refreshState();
  showToast(`Added +${qty} to ${p.name}`);
};

window.deleteProduct = async function(id) {
  if (!confirm('Remove this product from inventory?')) return;
  await dbDelete('products', id);
  await refreshState();
  showToast('Product removed.');
};

// ---------- Customer Credit Ledger ----------
function renderCreditDropdown() {
  const sel = document.getElementById('creditCustomerSelect');
  sel.innerHTML = state.customers.map((c) =>
    `<option value="${c.id}">${c.name} (Bal: ${peso(c.balance)} / Cap: ${peso(c.cap)})</option>`
  ).join('');
}

function renderCreditTable() {
  const tbody = document.getElementById('creditTableBody');
  tbody.innerHTML = state.customers.map((c) => `
    <tr>
      <td><strong>${c.name}</strong></td>
      <td>${c.ref}</td>
      <td style="color:${c.balance > 0 ? 'var(--amber)' : 'var(--green)'}; font-weight:700;">${peso(c.balance)}</td>
      <td>${peso(c.cap)}</td>
      <td>
        <button class="btn btn-sm btn-green" onclick="openPayModal('${c.id}')" ${c.balance <= 0 ? 'disabled' : ''}>
          Record Payment
        </button>
      </td>
    </tr>
  `).join('');
}

window.openPayModal = function(cid) {
  const c = state.customers.find((x) => x.id === cid);
  if (!c) return;
  activePayCustomerId = cid;
  document.getElementById('payCustName').textContent = c.name;
  document.getElementById('payCurrentBal').textContent = peso(c.balance);
  document.getElementById('payAmount').value = c.balance;
  document.getElementById('payModal').classList.add('show');
};

// ---------- Reports & Export ----------
function renderReports() {
  let rev = 0, cost = 0, profit = 0, cash = 0, gcash = 0, credit = 0;
  for (const s of state.sales) {
    rev += s.total;
    cost += s.totalCost;
    profit += s.profit;
    if (s.paymentMethod === 'Cash') cash += s.total;
    if (s.paymentMethod === 'GCash') gcash += s.total;
    if (s.paymentMethod === 'Credit') credit += s.total;
  }
  document.getElementById('repRevenue').textContent = peso(rev);
  document.getElementById('repCost').textContent = peso(cost);
  document.getElementById('repProfit').textContent = peso(profit);
  document.getElementById('repTxCount').textContent = state.sales.length;
  document.getElementById('repCash').textContent = peso(cash);
  document.getElementById('repGcash').textContent = peso(gcash);
  document.getElementById('repCredit').textContent = peso(credit);

  const tbody = document.getElementById('salesTableBody');
  tbody.innerHTML = state.sales.map((s) => `
    <tr>
      <td>${new Date(s.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
      <td>${s.items.map((i) => `${i.qty}x ${i.name}`).join(', ')}</td>
      <td>${s.paymentMethod}${s.customerName ? ` (${s.customerName})` : ''}${s.reference ? ` #${s.reference}` : ''}</td>
      <td><strong>${peso(s.total)}</strong></td>
      <td style="color:var(--green);">${peso(s.profit)}</td>
      <td><span class="badge ${s.synced ? 'badge-ok' : 'badge-low'}">${s.synced ? 'Synced' : 'Local Only'}</span></td>
    </tr>
  `).join('') || '<tr><td colspan="6" style="color:var(--muted);">No sales recorded yet.</td></tr>';
}

function downloadFile(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
}

// ---------- Camera Scanner ----------
function startCameraScanner() {
  if (typeof Html5Qrcode === 'undefined') {
    return showToast('Camera library unavailable offline — use the barcode input field.', true);
  }
  document.getElementById('scannerModal').classList.add('show');
  html5QrCode = new Html5Qrcode('qrReader');
  html5QrCode.start(
    { facingMode: 'environment' },
    { fps: 10, qrbox: { width: 220, height: 140 } },
    (decodedText) => {
      stopCameraScanner();
      handleBarcodeLookup(decodedText);
    },
    () => {}
  ).catch(() => {
    stopCameraScanner();
    showToast('Camera permission denied or no camera detected.', true);
  });
}

function stopCameraScanner() {
  document.getElementById('scannerModal').classList.remove('show');
  if (html5QrCode) {
    html5QrCode.stop().catch(() => {});
    html5QrCode = null;
  }
}

// ---------- Event Listeners ----------
function bindEvents() {
  // Online / Offline detection
  window.addEventListener('online', updateNetworkUI);
  window.addEventListener('offline', updateNetworkUI);

  // Offline PIN Auth
  const tryLogin = () => {
    const pin = document.getElementById('pinInput').value.trim();
    if (STAFF_PINS[pin]) {
      state.staffRole = STAFF_PINS[pin];
      localStorage.setItem('ct_staff_role', state.staffRole);
      document.getElementById('staffBadge').textContent = state.staffRole;
      document.getElementById('loginOverlay').classList.remove('show');
      document.getElementById('pinInput').value = '';
      document.getElementById('loginError').textContent = '';
    } else {
      document.getElementById('loginError').textContent = 'Invalid PIN. Try 1234 or 0000.';
    }
  };
  document.getElementById('loginBtn').onclick = tryLogin;
  document.getElementById('pinInput').onkeydown = (e) => { if (e.key === 'Enter') tryLogin(); };
  document.getElementById('logoutBtn').onclick = () => {
    localStorage.removeItem('ct_staff_role');
    state.staffRole = null;
    document.getElementById('loginOverlay').classList.add('show');
  };

  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    };
  });

  document.getElementById('lowStockBtn').onclick = () => {
    document.querySelector('.tab-btn[data-tab="inventory"]').click();
    showToast('Highlighted amber badges show low-stock items.');
  };
  document.getElementById('syncBtn').onclick = () => syncCloud(false);

  // POS Controls
  document.getElementById('posSearch').oninput = renderProductGrid;
  document.getElementById('barcodeInput').onkeydown = (e) => {
    if (e.key === 'Enter') {
      handleBarcodeLookup(e.target.value);
      e.target.value = '';
    }
  };
  document.getElementById('scanTriggerBtn').onclick = startCameraScanner;
  document.getElementById('closeScannerBtn').onclick = stopCameraScanner;
  document.getElementById('clearCartBtn').onclick = () => { state.cart = []; renderCart(); };
  document.getElementById('checkoutBtn').onclick = completeSale;

  document.getElementById('paymentMethod').onchange = (e) => {
    const val = e.target.value;
    document.getElementById('cashSection').style.display = val === 'Cash' ? 'block' : 'none';
    document.getElementById('gcashSection').style.display = val === 'GCash' ? 'block' : 'none';
    document.getElementById('creditSection').style.display = val === 'Credit' ? 'block' : 'none';
    updateChangeAndCreditWarning();
  };
  document.getElementById('cashReceived').oninput = updateChangeAndCreditWarning;
  document.getElementById('creditCustomerSelect').onchange = updateChangeAndCreditWarning;
  document.querySelectorAll('.cash-preset').forEach((btn) => {
    btn.onclick = () => {
      const val = btn.dataset.amt === 'exact' ? getCartTotal() : Number(btn.dataset.amt);
      document.getElementById('cashReceived').value = val;
      updateChangeAndCreditWarning();
    };
  });

  // Unregistered Barcode Modal
  document.getElementById('closeUnknownBtn').onclick = () => document.getElementById('unknownBarcodeModal').classList.remove('show');
  document.getElementById('addMiscBtn').onclick = () => {
    const name = document.getElementById('miscName').value.trim() || 'Misc Item';
    const price = parseFloat(document.getElementById('miscPrice').value);
    if (!price || price <= 0) return showToast('Enter a valid selling price.', true);
    state.cart.push({ productId: 'MISC-' + pendingUnknownCode, name: `${name} (${pendingUnknownCode})`, price, cost: 0, qty: 1, isMisc: true });
    document.getElementById('unknownBarcodeModal').classList.remove('show');
    renderCart();
    showToast('Added as Quick Misc Item — encode barcode after break time!');
  };
  document.getElementById('goRegisterBtn').onclick = () => {
    document.getElementById('unknownBarcodeModal').classList.remove('show');
    document.querySelector('.tab-btn[data-tab="inventory"]').click();
    document.getElementById('invBarcode').value = pendingUnknownCode;
    document.getElementById('invName').focus();
  };

  // Inventory Form
  document.getElementById('invForm').onsubmit = async (e) => {
    e.preventDefault();
    const id = document.getElementById('invId').value || ('P' + Date.now());
    const item = {
      id,
      name: document.getElementById('invName').value.trim(),
      category: document.getElementById('invCategory').value,
      type: document.getElementById('invType').value,
      cost: parseFloat(document.getElementById('invCost').value) || 0,
      price: parseFloat(document.getElementById('invPrice').value) || 0,
      stock: parseInt(document.getElementById('invStock').value, 10) || 0,
      minStock: parseInt(document.getElementById('invMinStock').value, 10) || 5,
      barcode: document.getElementById('invBarcode').value.trim()
    };
    await dbPut('products', item);
    e.target.reset();
    document.getElementById('invId').value = '';
    await refreshState();
    showToast(`Saved ${item.name}`);
  };
  document.getElementById('invResetBtn').onclick = () => {
    document.getElementById('invForm').reset();
    document.getElementById('invId').value = '';
  };

  // Customer Credit Form & Payment Modal
  document.getElementById('custForm').onsubmit = async (e) => {
    e.preventDefault();
    const cust = {
      id: 'C' + Date.now(),
      name: document.getElementById('custName').value.trim(),
      ref: document.getElementById('custIdCode').value.trim(),
      balance: 0,
      cap: parseFloat(document.getElementById('custCap').value) || 200
    };
    await dbPut('customers', cust);
    e.target.reset();
    await refreshState();
    showToast(`Registered ${cust.name}`);
  };
  document.getElementById('closePayBtn').onclick = () => document.getElementById('payModal').classList.remove('show');
  document.getElementById('confirmPayBtn').onclick = async () => {
    const cust = state.customers.find((c) => c.id === activePayCustomerId);
    const amt = parseFloat(document.getElementById('payAmount').value);
    if (!cust || !amt || amt <= 0) return showToast('Enter a valid amount.', true);
    cust.balance = Math.max(0, cust.balance - amt);
    await dbPut('customers', cust);
    await dbPut('syncQueue', { type: 'CREDIT_PAYMENT', customerId: cust.id, amount: amt, timestamp: Date.now() });
    document.getElementById('payModal').classList.remove('show');
    await refreshState();
    showToast(`Recorded ${peso(amt)} payment for ${cust.name}`);
  };

  // Export CSV & JSON Backup
  document.getElementById('exportCsvBtn').onclick = () => {
    const rows = ['SaleID,DateTime,Items,Payment,Total,Cost,Profit,Synced'];
    for (const s of state.sales) {
      const items = s.items.map((i) => `${i.qty}x ${i.name}`).join('; ');
      rows.push(`${s.id},"${new Date(s.timestamp).toLocaleString()}","${items}",${s.paymentMethod},${s.total},${s.totalCost},${s.profit},${s.synced}`);
    }
    downloadFile(rows.join('\n'), `canteentech-sales-${Date.now()}.csv`, 'text/csv');
  };
  document.getElementById('exportJsonBtn').onclick = () => {
    const backup = { exportedAt: new Date().toISOString(), products: state.products, sales: state.sales, customers: state.customers };
    downloadFile(JSON.stringify(backup, null, 2), `canteentech-backup-${Date.now()}.json`, 'application/json');
  };
}

init();