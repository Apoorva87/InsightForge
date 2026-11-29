import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { devSignIn } from '../api/client';
import { useApp } from '../app/AppContext';

const IDENTITIES = [
  ['sam', 'North learner'],
  ['dana', 'North educator, West learner'],
  ['pat', 'West publisher'],
  ['owner', 'Admin in both academies'],
] as const;

/** Dev builds only: the loopback fixture sign-in (DEV_AUTH on builder's server, or the mock). */
export function DevSignIn() {
  const { fetchImpl, refreshSession } = useApp();
  const navigate = useNavigate();
  const [failed, setFailed] = useState(false);
  return (
    <main className="em-page em-unavailable">
      <h1 className="em-page-title">Fixture sign-in</h1>
      <p>Development only. Choose a fixture identity.</p>
      <ul className="em-signin-list">
        {IDENTITIES.map(([identity, description]) => (
          <li key={identity}>
            <button type="button" className="em-button em-button-quiet" onClick={async () => {
              try {
                await devSignIn(identity, fetchImpl);
                refreshSession();
                navigate('/');
              } catch {
                setFailed(true);
              }
            }}>
              Sign in as {identity}
            </button>
            <span className="em-signin-note">{description}</span>
          </li>
        ))}
      </ul>
      {failed && <p role="alert">Sign-in failed. Dev sign-in works only on loopback with DEV_AUTH=1.</p>}
    </main>
  );
}
