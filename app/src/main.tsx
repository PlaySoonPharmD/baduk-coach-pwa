import { render } from 'preact';
import './styles/theme.css';
import { App } from './App';

render(<App />, document.getElementById('app')!);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Non-fatal if SW registration is blocked in private mode
    });
  });
}
