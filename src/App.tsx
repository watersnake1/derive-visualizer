import { FlowPage } from './pages/FlowPage'
import { PnlPage } from './pages/PnlPage'
import { ScannerPage } from './pages/ScannerPage'
import { StrategyPage } from './pages/StrategyPage'
import { SurfacePage } from './pages/SurfacePage'
import { VaultsPage } from './pages/VaultsPage'
import { useRoute } from './router'

export function App() {
  const route = useRoute()
  switch (route.page) {
    case 'vaults':
      return <VaultsPage route={route} />
    case 'pnl':
      return <PnlPage route={{ ...route, page: 'pnl' }} />
    case 'scanner':
      return <ScannerPage route={{ ...route, page: 'scanner' }} />
    case 'flow':
      return <FlowPage route={{ ...route, page: 'flow' }} />
    case 'strategy':
      return <StrategyPage route={route} />
    default:
      return <SurfacePage route={route} />
  }
}
