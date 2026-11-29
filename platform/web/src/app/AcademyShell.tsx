import { Outlet, useParams } from 'react-router-dom';
import { SignedOut } from '../pages/SignedOutPage';
import { UnavailablePage } from '../pages/UnavailablePage';
import { useApp } from './AppContext';
import { TopBar } from './TopBar';

/** /a/:academy/... The slug in the URL is the only source of the active academy. */
export function AcademyShell() {
  const { academy: slug = '' } = useParams();
  const { scope, session } = useApp();
  // Enter the scope during render, before any child effect can start a request for this academy.
  scope.enter(slug);

  if (session.status === 'loading') return <div className="em-app" aria-busy="true" />;
  if (session.status === 'signed-out') return <SignedOut />;
  const academies = session.status === 'ok' ? session.academies : [];
  const academy = academies.find((a) => a.slug === slug) ?? null;
  if (!academy) {
    return (
      <div className="em-app">
        <TopBar academy={null} academies={academies} />
        <UnavailablePage homeHref="/" />
      </div>
    );
  }
  return (
    <div className="em-app">
      <TopBar academy={academy} academies={academies} />
      <Outlet />
    </div>
  );
}
