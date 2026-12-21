import type { ReactElement } from 'react';
import { lazy, Suspense } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { getStaffRole, isStaffUser } from '../services/operations';
import Icon from '../components/icons/Icon';
import '../styles/domain-commerce.css';
import '../styles/command.css';
import '../styles/operations.css';

const Dashboard = lazy(() => import('./OperationsDashboardPage'));
const Orders = lazy(() => import('../components/operations/sections/OrdersSection'));
const Payments = lazy(() => import('../components/operations/sections/PaymentsSection'));
const B2B = lazy(() => import('../components/operations/sections/B2BSection'));
const Shipping = lazy(() => import('../components/operations/sections/ShippingSection'));
const Catalog = lazy(() => import('../components/operations/sections/CatalogSection'));
const Inventory = lazy(() => import('../components/operations/sections/InventorySection'));
const Media = lazy(() => import('../components/operations/sections/MediaSection'));
const Security = lazy(() => import('../components/operations/sections/SecuritySection'));
const Users = lazy(() => import('../components/operations/sections/UsersSection'));
const Settings = lazy(() => import('../components/operations/sections/SettingsSection'));

const links = [
  'dashboard',
  'orders',
  'payments',
  'b2b',
  'shipping',
  'catalog',
  'inventory',
  'media',
  'security',
  'users',
  'settings',
];

/* Icons identify modules; bare indices did not. Fall back to grid. */
const MODULE_ICONS = {
  dashboard: 'grid',
  orders: 'orders',
  payments: 'bag',
  b2b: 'teams',
  shipping: 'store',
  catalog: 'shop',
  inventory: 'work',
  media: 'grid',
  security: 'alert',
  users: 'user',
  settings: 'help',
};
export default function OperationsPage(): ReactElement | null {
  const auth = useAuth();
  const { pick, lang } = useLanguage();
  if (auth.loading) return null;
  if (!auth.user) return <Navigate to="/account?returnTo=/operations/dashboard" replace />;
  if (!isStaffUser(auth.user)) return <Navigate to="/account" replace />;
  const workspace = String(import.meta.env.VITE_SHABABUNA_OPERATIONS_ORIGIN || '').trim();
  if (/^https:\/\/[a-z0-9.-]+\/?$/i.test(workspace)) {
    return (
      <section className="gw-command-frame">
        <h1>{pick({ en: 'Shababuna operations', ar: 'عمليات شبابنا' })}</h1>
        <p>
          {pick({
            en: 'Open the staff workspace to manage online orders, stock and customer requests.',
            ar: 'افتح مساحة الموظفين لإدارة الطلبات والمخزون وطلبات العملاء.',
          })}
        </p>
        <a
          className="btn-primary"
          href={new URL('/' + lang + '/app/shababuna', workspace).href}
          rel="noreferrer"
        >
          {pick({ en: 'Open staff workspace', ar: 'فتح مساحة الموظفين' })}
        </a>
      </section>
    );
  }
  const role = getStaffRole(auth.user);
  const roleLabel = {
    customer: { en: 'Customer', ar: 'عميل' },
    sales: { en: 'Sales', ar: 'مبيعات' },
    operations: { en: 'Operations', ar: 'العمليات' },
    admin: { en: 'Admin', ar: 'مشرف' },
    super_admin: { en: 'Super Admin', ar: 'مشرف عام' },
  }[role] || { en: role || 'Staff', ar: 'موظف' };
  const moduleLabels: Record<string, { en: string; ar: string }> = {
    dashboard: { en: 'Dashboard', ar: 'لوحة التحكم' },
    orders: { en: 'Orders', ar: 'الطلبات' },
    payments: { en: 'Payments', ar: 'المدفوعات' },
    b2b: { en: 'B2B', ar: 'المؤسسات' },
    shipping: { en: 'Shipping', ar: 'الشحن' },
    catalog: { en: 'Catalog', ar: 'الكتالوج' },
    inventory: { en: 'Inventory', ar: 'المخزون' },
    media: { en: 'Media', ar: 'الوسائط' },
    security: { en: 'Security', ar: 'الأمان' },
    users: { en: 'Users', ar: 'المستخدمون' },
    settings: { en: 'Settings', ar: 'الإعدادات' },
  };

  return (
    <div className="gw-command" data-staff-role={role}>
      {/* A COMMAND CENTRE, not a page with a nav strip. A fixed module rail
          carrying a numbered index and the operator's own role, beside a frame
          that renders exactly one module. Each module already loads from its
          own lazy chunk and its own route, so nothing else is fetched. */}
      <div className="gw-command-rail">
        <p className="gw-spec gw-command-brand">{pick({ en: 'Operations', ar: 'العمليات' })}</p>
        <p
          className="gw-command-role"
          title={pick({ en: 'Signed-in staff role', ar: 'دور الموظف' })}
        >
          <span className="gw-command-role-dot" aria-hidden="true" />
          {pick(roleLabel)}
        </p>
        <nav
          className="gw-command-modules"
          aria-label={pick({ en: 'Operations modules', ar: 'أقسام العمليات' })}
        >
          {links.map((name) => (
            <NavLink key={name} to={`/operations/${name}`} className="gw-command-module">
              <Icon name={(MODULE_ICONS as Record<string, string>)[name] || 'grid'} />
              <span>{pick(moduleLabels[name] || { en: name, ar: name })}</span>
            </NavLink>
          ))}
        </nav>
      </div>

      <div className="gw-command-frame" key={JSON.stringify([auth.user.id, role])}>
        <Suspense
          fallback={
            <p className="gw-command-loading" role="status">
              {pick({ en: 'Loading operations module…', ar: 'جاري تحميل قسم العمليات…' })}
            </p>
          }
        >
          <Routes>
            <Route index element={<Navigate to="dashboard" replace />} />
            <Route path="dashboard" element={<Dashboard />} />
            <Route path="orders" element={<Orders />} />
            <Route path="payments" element={<Payments />} />
            <Route path="b2b" element={<B2B />} />
            <Route path="shipping" element={<Shipping />} />
            <Route path="catalog" element={<Catalog />} />
            <Route path="inventory" element={<Inventory />} />
            <Route path="media" element={<Media />} />
            <Route path="security" element={<Security />} />
            <Route path="users" element={<Users />} />
            <Route path="settings" element={<Settings />} />
            <Route path="*" element={<Navigate to="dashboard" replace />} />
          </Routes>
        </Suspense>
      </div>
    </div>
  );
}
