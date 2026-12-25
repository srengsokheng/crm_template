import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router';
import { Toaster } from 'sonner';
import { queryClient } from './lib/api.ts';
import { router } from './app/router.tsx';
import { applyTheme, getTheme, useIsDark } from './app/theme.ts';
import { setUpInstall } from './lib/install.ts';
import './styles.css';

applyTheme(getTheme());
// "Same as my device" also while the app is open, when a phone goes dark in the evening.
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (getTheme() === 'system') applyTheme('system'); });
setUpInstall();

function Toasts() {
  return <Toaster theme={useIsDark() ? 'dark' : 'light'} position="bottom-right" richColors closeButton toastOptions={{ duration: 4000 }} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toasts />
    </QueryClientProvider>
  </StrictMode>,
);
