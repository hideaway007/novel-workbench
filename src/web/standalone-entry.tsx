import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installStandaloneBackend } from './standalone/standalone-backend';
import { App } from './App';
import './index.css';
import './workspace.css';

installStandaloneBackend();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
