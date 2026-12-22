import React, { createContext, useContext, useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import Header from './Header';
import DocumentMeta from './DocumentMeta';
import PlateHost, { PlateProvider } from './PlateHost';
import ClaimReceipt from './ClaimReceipt';
import ClaimErrorPlate from './ClaimErrorPlate';
import FirstVisitOverlay from './FirstVisitOverlay';

const PageBarContext = createContext(null);

/**
 * Register page-bar content under the shared header. No-op outside Layout.
 * @param {import('react').ReactNode} node
 */
export function usePageBar(node) {
  const setPageBar = useContext(PageBarContext);
  useEffect(() => {
    if (typeof setPageBar !== 'function') return undefined;
    setPageBar(node);
    return () => setPageBar(null);
  }, [setPageBar, node]);
}

export default function Layout() {
  const [pageBar, setPageBar] = useState(null);

  return (
    <PlateProvider>
      <PageBarContext.Provider value={setPageBar}>
        <DocumentMeta />
        <div className="hdr" style={{ height: 'var(--hdr)', minHeight: 'var(--hdr)' }}>
          <Header />
        </div>
        {pageBar != null ? <div className="pagebar">{pageBar}</div> : null}
        <Outlet />
        <PlateHost />
        <ClaimReceipt />
        <ClaimErrorPlate />
        <FirstVisitOverlay />
      </PageBarContext.Provider>
    </PlateProvider>
  );
}
