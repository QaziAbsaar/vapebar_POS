import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { ReportWindow } from './ReportWindow'
import '@fontsource-variable/unbounded'
import './index.css'

const container = document.getElementById('root')
if (!container) {
  throw new Error('Root element missing from index.html')
}

/**
 * One renderer bundle serves two windows.
 *
 * The main window loads this file plainly; the report window is opened by the main
 * process with `#report` appended, and gets the standalone report page instead. A
 * second HTML entry would have meant a second bundle and a second copy of every
 * shared module; a hash costs nothing and keeps the two in step.
 */
const isReportWindow = window.location.hash === '#report'

ReactDOM.createRoot(container).render(
  <React.StrictMode>{isReportWindow ? <ReportWindow /> : <App />}</React.StrictMode>
)
