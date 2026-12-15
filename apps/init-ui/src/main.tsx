import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Before the application, and it has to be: `styles.css` declares the order of the cascade layers,
// and a layer's rank is fixed by where it is first named. Components import stylesheets of their own
// (the config editor, the diagram) that open the shared `stacktape-ui` layer; if one of those came
// first in the bundle, that layer would rank below Tailwind's reset and every shared control would
// lose its padding and corners.
import './styles.css';
import { App } from './App';
import { reportCrash, watchForCrashes } from './crash-report';

const root = document.getElementById('root');
if (root === null) {
  throw new Error('The wizard has nowhere to mount.');
}

watchForCrashes();

createRoot(root, {
  // A step that could not be drawn (`StepBoundary` says so), and a failure outside the steps, which empties the page.
  onCaughtError: (error) => reportCrash(error, { stopped: true }),
  onUncaughtError: (error) => reportCrash(error, { stopped: true })
}).render(
  <StrictMode>
    <App />
  </StrictMode>
);
