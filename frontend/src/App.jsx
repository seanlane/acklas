// src/App.js
import React, { Suspense, lazy } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import Layout from './components/Layout';
import { SnapshotProvider } from './SnapshotContext';

const About = lazy(() => import('./pages/About'));
const History = lazy(() => import('./pages/History'));
const Main = lazy(() => import('./pages/Main'));
const Territory = lazy(() => import('./pages/Territory'));
const Faction = lazy(() => import('./pages/Faction'));
const NotFound = lazy(() => import('./pages/NotFound'));

/** One-release compat: old `/user` bookmarks → `/faction`. */
function UserToFactionRedirect() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: '/faction', search }} replace />;
}

function App() {
  return (
    <SnapshotProvider>
      <div className="App" style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column' }}>
        <Suspense fallback={<main style={{ width: '100%', padding: 16 }}>Loading...</main>}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/" element={<Main />} />
              <Route path="/about" element={<About />} />
              <Route path="/history" element={<History />} />
              <Route path="/territory" element={<Territory />} />
              <Route path="/faction" element={<Faction />} />
              <Route path="/user" element={<UserToFactionRedirect />} />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </Suspense>
      </div>
    </SnapshotProvider>
  );
}
export default App;
