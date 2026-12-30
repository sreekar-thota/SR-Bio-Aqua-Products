import React, { useState } from 'react';
import {
  LayoutDashboard,
  FileText,
  FilePlus2,
  Users,
  Package,
  Boxes,
  IndianRupee,
  BarChart3,
  Settings,
  LogOut,
  Menu,
  X,
  AlertTriangle
} from 'lucide-react';
import { INVOICE_ASSET_URLS } from '../invoice/invoiceAssets';

const NAV_ITEMS = [
  { path: '/admin/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { path: '/admin/invoices/new', label: 'Create New Invoice', icon: FilePlus2 },
  { path: '/admin/invoices', label: 'Invoice History', icon: FileText },
  { path: '/admin/customers', label: 'Customer Management', icon: Users },
  { path: '/admin/products', label: 'Products & Pricing', icon: Package },
  { path: '/admin/stock', label: 'Stock Management', icon: Boxes },
  { path: '/admin/payments', label: 'Payment Records', icon: IndianRupee },
  { path: '/admin/reports', label: 'Sales Reports', icon: BarChart3 },
  { path: '/admin/settings', label: 'Settings', icon: Settings }
];

export default function AdminShell({ currentPath, title, username, displayName, storageInfo, onNavigate, onLogout, children }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const greetingName = displayName || username || 'Admin';

  const handleNav = (path) => {
    setSidebarOpen(false);
    onNavigate(path);
  };

  const isActive = (path) => {
    if (path === '/admin/invoices' && currentPath.startsWith('/admin/invoices/') && currentPath !== '/admin/invoices/new') {
      return true;
    }
    return currentPath === path;
  };

  return (
    <div className="admin-shell">
      <div
        className={`admin-sidebar-backdrop ${sidebarOpen ? 'is-open' : ''}`}
        onClick={() => setSidebarOpen(false)}
      />

      <aside className={`admin-shell-sidebar ${sidebarOpen ? 'is-open' : ''}`} aria-label="Admin navigation">
        <div className="admin-brand">
          <img
            src={INVOICE_ASSET_URLS.logoUrl}
            alt="SR Bio Aqua Products"
            className="admin-brand-logo"
          />
          <div>
            <div className="admin-brand-name">SR Bio Aqua</div>
            <div className="admin-brand-sub">Invoice Manager</div>
          </div>
          <button
            type="button"
            className="admin-mobile-menu-btn"
            style={{ marginLeft: 'auto', display: sidebarOpen ? 'inline-flex' : undefined }}
            onClick={() => setSidebarOpen(false)}
            aria-label="Close sidebar"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="admin-nav">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.path}
                type="button"
                className={`admin-nav-btn ${isActive(item.path) ? 'is-active' : ''}`}
                onClick={() => handleNav(item.path)}
              >
                <Icon size={17} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="admin-sidebar-footer">
          <div className="admin-user-pill">Signed in as <strong>{greetingName}</strong></div>
          <button type="button" className="admin-nav-btn" onClick={onLogout}>
            <LogOut size={17} />
            <span>Log Out</span>
          </button>
        </div>
      </aside>

      <div className="admin-shell-main">
        <header className="admin-shell-topbar">
          <div className="admin-topbar-left">
            <button
              type="button"
              className="admin-mobile-menu-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open menu"
            >
              <Menu size={18} />
            </button>
            <h1 className="admin-topbar-title">{title}</h1>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
            <span className="admin-no-print" style={{ fontSize: '0.85rem', fontWeight: 600, color: '#17391c' }}>
              Welcome, {greetingName}
            </span>
            <button
              type="button"
              className="admin-btn admin-btn-green admin-btn-sm admin-no-print"
              onClick={() => handleNav('/admin/invoices/new')}
            >
              <FilePlus2 size={15} />
              <span>New Invoice</span>
            </button>
          </div>
        </header>

        <main className="admin-shell-content">
          {storageInfo?.adapter === 'local-file-json' && (
            <div className="admin-banner admin-banner-warning admin-no-print">
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>
                <strong>Storage Notice:</strong> Running on local server file storage (<code>server/data/store.json</code>). For serverless deployments like Vercel, attach an approved persistent database before production use.
              </span>
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
