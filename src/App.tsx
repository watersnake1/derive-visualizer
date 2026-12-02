import { SurfacePage } from './pages/SurfacePage'
import { VaultsPage } from './pages/VaultsPage'
import { useRoute } from './router'

export function App() {
  const route = useRoute()
  return route.page === 'vaults' ? <VaultsPage route={route} /> : <SurfacePage route={route} />
}
