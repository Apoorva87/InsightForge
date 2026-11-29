import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AcademyScope } from './api/client';
import { App } from './app/App';
import { AppProvider } from './app/AppContext';
import { factoryFromLocation } from './player/createPlayer';
import { applyAppearance, storedAppearance } from './lib/appearance';
import './styles/tokens.css';
import './styles/app.css';

applyAppearance(storedAppearance());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AppProvider scope={new AcademyScope()} playerFactory={factoryFromLocation()}>
        <App />
      </AppProvider>
    </BrowserRouter>
  </StrictMode>,
);
