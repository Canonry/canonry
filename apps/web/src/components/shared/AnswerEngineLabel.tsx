import { formatModelName, openRouterRouteModel } from '@canonry/canonry-contracts'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'

/** An engine's readable name. `quiet` is for engines listed under a row they belong to. */
export function AnswerEngineLabel({ provider, quiet = false }: { provider: string; quiet?: boolean }) {
  const model = openRouterRouteModel(provider)
  return <>
    <span className={`block ${quiet ? 'text-label-14 text-secondary' : 'text-label-14-strong text-primary'}`}>{model ? formatModelName(model) : providerDisplayName(provider)}</span>
    {model && <> <span className="block text-label-13 text-secondary">via OpenRouter</span></>}
  </>
}
