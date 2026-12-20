import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { RookDemoProvider } from './state/RookDemoContext';
import { WalletProvider, type FreighterModuleLoader } from './state/WalletContext';

const OverviewPage = lazy(() =>
  import('./pages/OverviewPage').then((m) => ({ default: m.OverviewPage })),
);
const MyAgentPage = lazy(() =>
  import('./pages/MyAgentPage').then((m) => ({ default: m.MyAgentPage })),
);
const AttackLabPage = lazy(() =>
  import('./pages/AttackLabPage').then((m) => ({ default: m.AttackLabPage })),
);
const ActivityPage = lazy(() =>
  import('./pages/ActivityPage').then((m) => ({ default: m.ActivityPage })),
);
const SecurityReportPage = lazy(() =>
  import('./pages/SecurityReportPage').then((m) => ({ default: m.SecurityReportPage })),
);

function RouteLoadingFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-lg bg-surface-container-low border border-outline-variant p-gutter-xl flex items-center gap-gutter-sm font-mono text-label-sm text-on-surface-variant"
    >
      <span className="inline-block w-2 h-2 rounded-full bg-primary animate-pulse" aria-hidden="true" />
      <span>Loading ROOK view...</span>
    </div>
  );
}

export function AppRoutes({
  freighterLoader,
}: {
  freighterLoader?: FreighterModuleLoader;
} = {}) {
  return (
    <WalletProvider freighterLoader={freighterLoader}>
      <RookDemoProvider>
        <AppShell>
          <Suspense fallback={<RouteLoadingFallback />}>
            <Routes>
              <Route path="/" element={<OverviewPage />} />
              <Route path="/agent" element={<MyAgentPage />} />
              <Route path="/attack-lab" element={<AttackLabPage />} />
              <Route path="/activity" element={<ActivityPage />} />
              <Route path="/security-report" element={<SecurityReportPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </AppShell>
      </RookDemoProvider>
    </WalletProvider>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
