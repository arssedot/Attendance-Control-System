import { createRoot } from 'react-dom/client'
import App from './App'
import { StudentCheckIn } from './StudentCheckIn'
import { PreferencesProvider } from './Preferences'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <PreferencesProvider>{location.pathname === '/check-in' ? <StudentCheckIn /> : <App />}</PreferencesProvider>,
)
