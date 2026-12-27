import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './look/theme'
import App from './App.tsx'
import { watchPage } from './telemetry'

watchPage()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
