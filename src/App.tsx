import { PnlPage } from './pages/PnlPage'
import { SurfacePage } from './pages/SurfacePage'
import { VaultsPage } from './pages/VaultsPage'
import { useRoute } from './router'

export function App() {
  const route = useRoute()
  if (route.page === 'vaults') return <VaultsPage route={route} />
  if (route.page === 'pnl') return <PnlPage route={route} />
  return <SurfacePage route={route} />
}
