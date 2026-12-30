import React from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

function App() {
  return (
    <main className="shell">
      <header><div className="brand-mark">MW</div><div><h1>Microworld Computers</h1><p>Offline billing · Android</p></div></header>
      <section className="notice">
        <h2>Android app foundation</h2>
        <p>This Android project is separate from the existing Windows/web application.</p>
        <p>Offline billing screens, GST calculations, local invoice PDFs and device-to-device sync are being implemented here. No server connection is required for the final offline billing workflow.</p>
        <p className="status">Local database layer: being added next</p>
      </section>
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);
