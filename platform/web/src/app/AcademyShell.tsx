import { useEffect, useState } from 'react';
import { Outlet, useOutletContext, useParams } from 'react-router-dom';
import { SignedOut } from '../pages/SignedOutPage';
import { UnavailablePage } from '../pages/UnavailablePage';
import { useApp } from './AppContext';
import { TopBar, type Crumbs } from './TopBar';

interface ShellContext {
  setCrumbs: (crumbs: Crumbs) => void;
}

export function useCrumbs(crumbs: Crumbs) {
  const { setCrumbs } = useOutletContext<ShellContext>();
  useEffect(() => {
    setCrumbs(crumbs);
    return () => setCrumbs({});
  }, [setCrumbs, crumbs.course, crumbs.lesson]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** /a/:academy/... The slug in the URL is the only source of the active academy. */
export function AcademyShell() {
  const { academy: slug = '' } = useParams();
  const { scope, session } = useApp();
  const [crumbs, setCrumbs] = useState<Crumbs>({});
  // Enter the scope during render, before any child effect can start a request for this academy.
  scope.enter(slug);

  if (session.status === 'loading') return <div className="em-app" aria-busy="true" />;
  if (session.status === 'signed-out') return <SignedOut />;
  const academies = session.status === 'ok' ? session.academies : [];
  const academy = academies.find((a) => a.slug === slug) ?? null;
  if (!academy) {
    return (
      <div className="em-app">
        <TopBar academy={null} academies={academies} crumbs={{}} />
        <UnavailablePage homeHref="/" />
      </div>
    );
  }
  return (
    <div className="em-app">
      <TopBar academy={academy} academies={academies} crumbs={crumbs} />
      <Outlet context={{ setCrumbs } satisfies ShellContext} />
    </div>
  );
}
