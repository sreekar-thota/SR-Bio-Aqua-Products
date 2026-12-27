import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import './style.css';

const AdminApp = lazy(() => import('./admin/AdminApp'));
const path = window.location.pathname;
const isAdminOrSharedRoute = path.startsWith('/admin') || path.startsWith('/invoice/shared/');

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {isAdminOrSharedRoute ? (
      <Suspense fallback={<div style={{ padding: '2rem', textAlign: 'center', fontFamily: 'sans-serif' }}>Loading...</div>}>
        <AdminApp />
      </Suspense>
    ) : (
      <App />
    )}
  </React.StrictMode>
);
