import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { startStorageKeep } from './storage/persistentStorage';
import { audioEngine } from './audio/audioEngine';
import { installAudioWake } from './audio/audioWake';
import { silentMode } from './audio/silentMode';
import { startSendDelaySync } from './fx/sendDelaySync';
import { startSidechainSync } from './fx/sidechainSync';
import './styles/tokens.css';
import './index.css'; // Optional if you have global styles, or you can omit if using Tailwind via CDN/postcss
import './styles/song-and-mixer.css';
import './styles/phrase-viewport.css';

// S3: ask the browser to keep stored samples and projects.
startStorageKeep(navigator.storage, window);
// S3: resume audio after the app returns from the background, or on the next touch.
audioEngine.onContextCreated((context) => { installAudioWake(context, { doc: document, win: window }); });
// Stage 5: play on the iPad's Silent setting (PLAY) or mix with other apps (MIX), saved per device.
silentMode.install({
  nav: navigator,
  storage: (() => { try { return window.localStorage; } catch { return null; } })(),
  win: window,
  makeClip: () => document.createElement('audio'),
});
// T3: the shared delay and each pad's DEL send follow the project.
startSendDelaySync();
// T5: the sidechain follows the project.
startSidechainSync();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
