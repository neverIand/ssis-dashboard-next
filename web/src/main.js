import './styles.css';
import { startApp } from './app.js';
import { mountOpenExecution } from './open-execution.js';
import { mountHeaderMenu, mountInfoTips, mountSkipLink, mountThemeChoice } from './ui.js';

// Shared start-up for the three page entries (entry-*.js). Each entry names only its own screen, so a page
// loads only the modules that screen imports; the stylesheet and these modules are shared and cached once.
export function start(screens) {
  const root = document.querySelector('[data-dashboard-app]');
  if (!root) return;
  // Presentation controls are independent of settings.
  mountThemeChoice(root);
  mountSkipLink(root);
  mountOpenExecution(root);
  mountHeaderMenu(root);
  startApp(root, { window, mountTips: mountInfoTips, screens });
}
