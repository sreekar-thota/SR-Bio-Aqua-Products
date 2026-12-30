async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    },
    ...options
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    // non-JSON response
  }
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export const adminApi = {
  authStatus: () => apiFetch('/api/admin/auth/status'),
  me: () => apiFetch('/api/admin/auth/me'),
  login: (username, password) =>
    apiFetch('/api/admin/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    }),
  logout: () => apiFetch('/api/admin/auth/logout', { method: 'POST' }),

  getSettings: () => apiFetch('/api/admin/settings'),
  saveSettings: (settings) =>
    apiFetch('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(settings)
    }),

  listCustomers: (q = '') =>
    apiFetch(`/api/admin/customers${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  createCustomer: (customer) =>
    apiFetch('/api/admin/customers', {
      method: 'POST',
      body: JSON.stringify(customer)
    }),
  updateCustomer: (id, customer) =>
    apiFetch(`/api/admin/customers/${id}`, {
      method: 'PUT',
      body: JSON.stringify(customer)
    }),
  deleteCustomer: (id) =>
    apiFetch(`/api/admin/customers/${id}`, { method: 'DELETE' }),

  listInvoices: ({ q = '', date = '', status = '' } = {}) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (date) params.set('date', date);
    if (status) params.set('status', status);
    const qs = params.toString();
    return apiFetch(`/api/admin/invoices${qs ? `?${qs}` : ''}`);
  },
  getInvoice: (id) => apiFetch(`/api/admin/invoices/${id}`),
  createInvoice: (payload) =>
    apiFetch('/api/admin/invoices', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  updateInvoice: (id, payload) =>
    apiFetch(`/api/admin/invoices/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  recordPayment: (id, receivedAmount, meta = {}) =>
    apiFetch(`/api/admin/invoices/${id}/payment`, {
      method: 'POST',
      body: JSON.stringify({ receivedAmount, ...meta })
    }),
  listPayments: () => apiFetch('/api/admin/payments'),

  listProducts: () => apiFetch('/api/admin/products'),
  createProduct: (product) =>
    apiFetch('/api/admin/products', {
      method: 'POST',
      body: JSON.stringify(product)
    }),
  updateProduct: (id, product) =>
    apiFetch(`/api/admin/products/${id}`, {
      method: 'PUT',
      body: JSON.stringify(product)
    }),
  deleteProduct: (id) =>
    apiFetch(`/api/admin/products/${id}`, { method: 'DELETE' }),

  listStock: () => apiFetch('/api/admin/stock'),
  addStock: (payload) =>
    apiFetch('/api/admin/stock/add', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  adjustStock: (payload) =>
    apiFetch('/api/admin/stock/adjust', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  undoLastAddStock: (payload) =>
    apiFetch('/api/admin/stock/undo-add', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  updateStockThreshold: (productId, lowStockThreshold) =>
    apiFetch(`/api/admin/stock/${productId}/threshold`, {
      method: 'PUT',
      body: JSON.stringify({ lowStockThreshold })
    }),
  listStockMovements: ({ productId = '', type = '', invoiceRef = '', from = '', to = '', limit = 20, offset = 0 } = {}) => {
    const params = new URLSearchParams();
    if (productId) params.set('productId', productId);
    if (type) params.set('type', type);
    if (invoiceRef) params.set('invoiceRef', invoiceRef);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    params.set('limit', String(limit));
    params.set('offset', String(offset));
    return apiFetch(`/api/admin/stock/movements?${params.toString()}`);
  },
  deleteStockMovement: (id, payload) =>
    apiFetch(`/api/admin/stock/movements/${id}`, {
      method: 'DELETE',
      body: JSON.stringify(payload)
    }),
  previewResetTestData: (movementIds = null) => {
    const params = new URLSearchParams();
    if (Array.isArray(movementIds)) {
      params.set('movementIds', movementIds.join(','));
    }
    const qs = params.toString();
    return apiFetch(`/api/admin/stock/reset-test-data/preview${qs ? `?${qs}` : ''}`);
  },
  resetTestData: (payload) =>
    apiFetch('/api/admin/stock/reset-test-data', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  getInvoiceReturnable: (id) =>
    apiFetch(`/api/admin/invoices/${id}/returnable`),
  recordGoodsReturn: (id, payload) =>
    apiFetch(`/api/admin/invoices/${id}/returns`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  cancelInvoice: (id, payload) =>
    apiFetch(`/api/admin/invoices/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify(typeof payload === 'string' ? { reason: payload } : payload)
    }),
  deleteInvoice: (id, payload) =>
    apiFetch(`/api/admin/invoices/${id}`, {
      method: 'DELETE',
      body: JSON.stringify(payload)
    }),

  createShareToken: (id, expiresInDays = 7) =>
    apiFetch(`/api/admin/invoices/${id}/share-token`, {
      method: 'POST',
      body: JSON.stringify({ expiresInDays })
    }),
  revokeShareToken: (token) =>
    apiFetch(`/api/admin/share-tokens/${token}/revoke`, { method: 'POST' }),

  getSharedInvoice: (token) => apiFetch(`/api/invoices/shared/${token}`),
  getAuditLog: () => apiFetch('/api/admin/audit')
};
