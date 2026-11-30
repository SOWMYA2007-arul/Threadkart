import { createBrowserRouter, type RouteObject } from 'react-router';
import { Gauge, Package, Boxes, ClipboardList, LineChart, Radar, ShieldCheck, Store, TrendingUp, Users, ScrollText, LayoutGrid, Lightbulb } from 'lucide-react';
import { DashboardLayout, PublicLayout } from '../components/layout/Layouts';
import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { PageLoader } from '../components/ui/Spinner';
import { GuestOnly, RequireAuth } from '../features/auth/guards';
import { LoginPage } from '../features/auth/pages/LoginPage';
import { ForgotPasswordPage, ResetPasswordPage, VerifyEmailPage } from '../features/auth/pages/RecoveryPages';
import { RegisterPage, SellerRegisterPage } from '../features/auth/pages/RegisterPages';
import { HomePage } from '../features/home/HomePage';
import { CataloguePage } from '../features/catalogue/pages/CataloguePage';
import { ProductPage } from '../features/catalogue/pages/ProductPage';
import { CollectionPage, ComparePage, DiscoverPage, MetreCalculatorPage } from '../features/catalogue/pages/DiscoveryPages';
import { ComingSoonPage, NotFoundPage, RouteErrorPage } from '../pages/StatusPages';
import { CartPage, CheckoutPage, WishlistPage } from '../features/commerce/pages/CartPages';
import { InvoicePage, OrderDetailPage, OrdersPage } from '../features/commerce/pages/OrderPages';

// Role-specific areas are code-split: customers never download dashboard code.
const AccountPage = lazy(() => import('../features/account/AccountPage').then((m) => ({ default: m.AccountPage })));
const page = (name: string, load: () => Promise<Record<string, unknown>>) => lazy(() => load().then((m) => ({ default: m[name] as ComponentType })));
const SellerHomePage = page('SellerHomePage', () => import('../features/seller/SellerHomePage'));
const SellerProductsPage = page('SellerProductsPage', () => import('../features/seller/ProductsPages'));
const ProductEditorPage = page('ProductEditorPage', () => import('../features/seller/ProductsPages'));
const InventoryPage = page('InventoryPage', () => import('../features/seller/InventoryPage'));
const SellerOrdersPage = page('SellerOrdersPage', () => import('../features/seller/SellerOrderPages'));
const SellerOrderDetailPage = page('SellerOrderDetailPage', () => import('../features/seller/SellerOrderPages'));
const SellerAnalyticsPage = page('SellerAnalyticsPage', () => import('../features/seller/SellerAnalyticsPage'));
const SellerForecastsPage = page('SellerForecastsPage', () => import('../features/forecasting/SellerForecastsPage'));
const SellerForecastDetailPage = page('SellerForecastDetailPage', () => import('../features/forecasting/SellerForecastsPage'));
const AdminForecastingPage = page('AdminForecastingPage', () => import('../features/forecasting/AdminForecastingPage'));
const SellerInsightsPage = page('SellerInsightsPage', () => import('../features/forecasting/InsightsPage'));
const AdminInsightsPage = page('AdminInsightsPage', () => import('../features/forecasting/InsightsPage'));
const AdminHomePage = page('AdminHomePage', () => import('../features/admin/AdminHomePage'));
const AdminSellersPage = page('AdminSellersPage', () => import('../features/admin/PeoplePages'));
const AdminSellerDetailPage = page('AdminSellerDetailPage', () => import('../features/admin/PeoplePages'));
const AdminUsersPage = page('AdminUsersPage', () => import('../features/admin/PeoplePages'));
const AdminCataloguePage = page('AdminCataloguePage', () => import('../features/admin/CataloguePages'));
const AdminProductReviewPage = page('AdminProductReviewPage', () => import('../features/admin/CataloguePages'));
const AdminOrdersPage = page('AdminOrdersPage', () => import('../features/admin/OrdersAuditPages'));
const AdminOrderDetailPage = page('AdminOrderDetailPage', () => import('../features/admin/OrdersAuditPages'));
const AssistantPage = page('AssistantPage', () => import('../features/assistant/AssistantPage'));
const ImageSearchPage = page('ImageSearchPage', () => import('../features/image-search/ImageSearchPage'));
const AdminAuditPage = page('AdminAuditPage', () => import('../features/admin/OrdersAuditPages'));
const AdminDemandPage = page('AdminDemandPage', () => import('../features/admin/DemandPage'));
const lazyPage = (node: ReactNode) => <Suspense fallback={<PageLoader />}>{node}</Suspense>;

const sellerNav = [
  { to: '/seller', label: 'Overview', Icon: Gauge, end: true },
  { to: '/seller/products', label: 'Products', Icon: Package },
  { to: '/seller/inventory', label: 'Inventory', Icon: Boxes },
  { to: '/seller/orders', label: 'Orders', Icon: ClipboardList },
  { to: '/seller/analytics', label: 'Sales analytics', Icon: LineChart },
  { to: '/seller/insights', label: 'Insights', Icon: Lightbulb },
  { to: '/seller/forecasts', label: 'Demand forecasts', Icon: TrendingUp },
];

const adminNav = [
  { to: '/admin', label: 'Overview', Icon: Gauge, end: true },
  { to: '/admin/sellers', label: 'Sellers', Icon: ShieldCheck },
  { to: '/admin/users', label: 'Users', Icon: Users },
  { to: '/admin/catalogue', label: 'Catalogue', Icon: LayoutGrid },
  { to: '/admin/orders', label: 'Orders & disputes', Icon: Store },
  { to: '/admin/demand', label: 'Demand intelligence', Icon: Radar },
  { to: '/admin/insights', label: 'Market insights', Icon: Lightbulb },
  { to: '/admin/forecasting', label: 'Forecasting', Icon: TrendingUp },
  { to: '/admin/audit', label: 'Audit log', Icon: ScrollText },
];

const soon = (title: string, phase: number, text?: string) => <ComingSoonPage title={title} phase={phase}>{text}</ComingSoonPage>;

const routes: RouteObject[] = [
  // Full-screen auth pages
  { path: '/login', element: <GuestOnly><LoginPage /></GuestOnly> },
  { path: '/register', element: <GuestOnly><RegisterPage /></GuestOnly> },
  { path: '/sell', element: <GuestOnly><SellerRegisterPage /></GuestOnly> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: <ResetPasswordPage /> },
  { path: '/verify-email', element: <VerifyEmailPage /> },

  // Printable invoice: no site chrome
  { path: '/account/orders/:id/invoice/:sellerOrderId', element: <RequireAuth roles={['CUSTOMER']}><InvoicePage /></RequireAuth> },

  // Dashboards
  {
    path: '/seller',
    element: <RequireAuth roles={['SELLER']}><DashboardLayout area="Seller" nav={sellerNav} /></RequireAuth>,
    children: [
      { index: true, element: lazyPage(<SellerHomePage />) },
      { path: 'products', element: lazyPage(<SellerProductsPage />) },
      { path: 'products/:id', element: lazyPage(<ProductEditorPage />) },
      { path: 'inventory', element: lazyPage(<InventoryPage />) },
      { path: 'orders', element: lazyPage(<SellerOrdersPage />) },
      { path: 'orders/:id', element: lazyPage(<SellerOrderDetailPage />) },
      { path: 'analytics', element: lazyPage(<SellerAnalyticsPage />) },
      { path: 'insights', element: lazyPage(<SellerInsightsPage />) },
      { path: 'forecasts', element: lazyPage(<SellerForecastsPage />) },
      { path: 'forecasts/:productId', element: lazyPage(<SellerForecastDetailPage />) },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  {
    path: '/admin',
    element: <RequireAuth roles={['ADMIN']}><DashboardLayout area="Admin" nav={adminNav} /></RequireAuth>,
    children: [
      { index: true, element: lazyPage(<AdminHomePage />) },
      { path: 'sellers', element: lazyPage(<AdminSellersPage />) },
      { path: 'sellers/:id', element: lazyPage(<AdminSellerDetailPage />) },
      { path: 'users', element: lazyPage(<AdminUsersPage />) },
      { path: 'catalogue', element: lazyPage(<AdminCataloguePage />) },
      { path: 'catalogue/products/:id', element: lazyPage(<AdminProductReviewPage />) },
      { path: 'orders', element: lazyPage(<AdminOrdersPage />) },
      { path: 'orders/:id', element: lazyPage(<AdminOrderDetailPage />) },
      { path: 'audit', element: lazyPage(<AdminAuditPage />) },
      { path: 'demand', element: lazyPage(<AdminDemandPage />) },
      { path: 'insights', element: lazyPage(<AdminInsightsPage />) },
      { path: 'forecasting', element: lazyPage(<AdminForecastingPage />) },
      { path: '*', element: <NotFoundPage /> },
    ],
  },

  // Storefront
  {
    element: <PublicLayout />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/account', element: <RequireAuth>{lazyPage(<AccountPage />)}</RequireAuth> },
      { path: '/search', element: <CataloguePage /> },
      { path: '/c/:slug', element: <CataloguePage /> },
      { path: '/p/:id/:slug?', element: <ProductPage /> },
      { path: '/collections', element: <DiscoverPage /> },
      { path: '/collections/:slug', element: <CollectionPage /> },
      { path: '/compare', element: <ComparePage /> },
      { path: '/tools/metre-calculator', element: <MetreCalculatorPage /> },
      { path: '/cart', element: <RequireAuth roles={['CUSTOMER']}><CartPage /></RequireAuth> },
      { path: '/checkout', element: <RequireAuth roles={['CUSTOMER']}><CheckoutPage /></RequireAuth> },
      { path: '/wishlist', element: <RequireAuth roles={['CUSTOMER']}><WishlistPage /></RequireAuth> },
      { path: '/account/orders', element: <RequireAuth roles={['CUSTOMER']}><OrdersPage /></RequireAuth> },
      { path: '/account/orders/:id', element: <RequireAuth roles={['CUSTOMER']}><OrderDetailPage /></RequireAuth> },
      { path: '/image-search', element: lazyPage(<ImageSearchPage />) },
      { path: '/assistant', element: lazyPage(<AssistantPage />) },
      { path: '/help/*', element: soon('Help centre', 10) },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];

// Every top-level route gets a friendly error page instead of React Router's developer screen.
export const router = createBrowserRouter(routes.map((r) => ({ errorElement: <RouteErrorPage />, ...r })));
