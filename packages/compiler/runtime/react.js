// The React runtime every frame carries unless given another.
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { createRoot } from 'react-dom/client';
import * as jsx from 'react/jsx-runtime';

const interop = (m) => ({ ...m, default: m.default ?? m, __esModule: true });
const rt = window.__patchwork;
rt.modules.react = interop(React);
rt.modules['react/jsx-runtime'] = interop(jsx);
rt.modules['react-dom'] = interop(ReactDOM);
rt.createRoot = createRoot;
