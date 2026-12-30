import React, { useEffect, useState, useCallback } from 'react';
import { adminApi } from './adminApi';
import AdminLoginPage from './AdminLoginPage';
import AdminShell from './AdminShell';
import DashboardPage from './DashboardPage';
import InvoicesPage from './InvoicesPage';
import InvoiceEditorPage from './InvoiceEditorPage';
import CustomersPage from './CustomersPage';
import ProductsPage from './ProductsPage';
import StockManagementPage from './StockManagementPage';
import PaymentsPage from './PaymentsPage';
import SalesReportsPage from './SalesReportsPage';
import SettingsPage from './SettingsPage';
import SharedInvoicePage from './SharedInvoicePage';
import './admin.css';

export default function AdminApp() {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [authState, setAuthState] = useState({
    checked: false,
    authenticated: false,
    username: '',
    displayName: '',
    storage: null
  });

  // Prevent search engines from indexing any admin or shared invoice page
  useEffect(() => {
    let meta = document.querySelector('meta[name="robots"]');
    const created = !meta;
    const prevContent = meta ? meta.getAttribute('content') : null;
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'robots');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', 'noindex, nofollow, noarchive');
    return () => {
      if (created && meta.parentNode) {
        meta.parentNode.removeChild(meta);
      } else if (meta && prevContent !== null) {
        meta.setAttribute('content', prevContent);
      }
    };
  }, []);

  const navigate = useCallback((to, { replace = false } = {}) => {
    if (replace) {
      window.history.replaceState({}, '', to);
    } else if (window.location.pathname !== to) {
      window.history.pushState({}, '', to);
    }
    setPathname(to);
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Check if viewing a private tokenized share link (no admin session required)
  const sharedMatch = pathname.match(/^\/invoice\/shared\/([A-Za-z0-9_-]+)\/?$/);

  useEffect(() => {
    if (sharedMatch) return;
    adminApi
      .me()
      .then((res) => {
        setAuthState({
          checked: true,
          authenticated: true,
          username: res.username,
          displayName: res.displayName || res.username,
          storage: res.storage || null
        });
      })
      .catch(() => {
        setAuthState({ checked: true, authenticated: false, username: '', displayName: '', storage: null });
      });
  }, [Boolean(sharedMatch)]);

  if (sharedMatch) {
    return <SharedInvoicePage token={sharedMatch[1]} />;
  }

  if (!authState.checked) {
    return (
      <div className="admin-login-screen">
        <p style={{ color: '#ffffff', fontSize: '0.95rem' }}>Checking session...</p>
      </div>
    );
  }

  const handleLoginSuccess = (loginRes) => {
    const fallbackUser = typeof loginRes === 'string' ? loginRes : loginRes?.username || '';
    const fallbackDisplay = typeof loginRes === 'object' ? loginRes?.displayName || fallbackUser : fallbackUser;
    adminApi.me().then((res) => {
      setAuthState({
        checked: true,
        authenticated: true,
        username: res.username || fallbackUser,
        displayName: res.displayName || fallbackDisplay || res.username,
        storage: res.storage || null
      });
      navigate('/admin/dashboard', { replace: true });
    });
  };

  const handleLogout = async () => {
    await adminApi.logout().catch(() => {});
    setAuthState({ checked: true, authenticated: false, username: '', displayName: '', storage: null });
    navigate('/admin/login', { replace: true });
  };

  if (!authState.authenticated) {
    if (pathname !== '/admin/login') {
      window.history.replaceState({}, '', '/admin/login');
    }
    return <AdminLoginPage onLoginSuccess={handleLoginSuccess} />;
  }

  const effectivePath =
    pathname === '/admin' || pathname === '/admin/' || pathname === '/admin/login'
      ? '/admin/dashboard'
      : pathname;
  if (effectivePath !== pathname) {
    window.history.replaceState({}, '', effectivePath);
  }

  let title = 'Dashboard';
  let content = <DashboardPage onNavigate={navigate} />;

  const invDetailMatch = effectivePath.match(/^\/admin\/invoices\/([A-Za-z0-9-]+)\/?$/);
  if (effectivePath === '/admin/invoices') {
    title = 'Invoice History';
    content = <InvoicesPage onNavigate={navigate} />;
  } else if (effectivePath === '/admin/invoices/new') {
    title = 'Create New Invoice';
    content = <InvoiceEditorPage onNavigate={navigate} />;
  } else if (invDetailMatch) {
    title = 'Invoice Details';
    content = <InvoiceEditorPage invoiceId={invDetailMatch[1]} onNavigate={navigate} />;
  } else if (effectivePath === '/admin/customers') {
    title = 'Customer Management';
    content = <CustomersPage />;
  } else if (effectivePath === '/admin/products') {
    title = 'Products & Pricing';
    content = <ProductsPage />;
  } else if (effectivePath === '/admin/stock') {
    title = 'Stock Management';
    content = (
      <StockManagementPage
        onNavigate={navigate}
        onAuthExpired={() => {
          setAuthState({ checked: true, authenticated: false, username: '', displayName: '', storage: null });
          navigate('/admin/login', { replace: true });
        }}
      />
    );
  } else if (effectivePath === '/admin/payments') {
    title = 'Payment Records';
    content = <PaymentsPage onNavigate={navigate} />;
  } else if (effectivePath === '/admin/reports') {
    title = 'Sales Reports';
    content = <SalesReportsPage />;
  } else if (effectivePath === '/admin/settings') {
    title = 'Company & Invoice Settings';
    content = <SettingsPage />;
  }

  return (
    <AdminShell
      currentPath={effectivePath}
      title={title}
      username={authState.username}
      displayName={authState.displayName}
      storageInfo={authState.storage}
      onNavigate={navigate}
      onLogout={handleLogout}
    >
      {content}
    </AdminShell>
  );
}
