import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'motion/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './app/App';
import { EASE } from './lib/motion';
import './styles/index.css';

// Live screens poll every 1 to 2 s and pause while the tab is hidden (docs/UI.md 7).
const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchIntervalInBackground: false, retry: 1, staleTime: 500 } },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {/* reducedMotion="user": with prefers-reduced-motion, show final states with no movement. */}
      <MotionConfig reducedMotion="user" transition={{ ease: EASE }}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </MotionConfig>
    </QueryClientProvider>
  </StrictMode>,
);
